import childProcess from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { removeDirSync } from "@cloudflare/workers-utils";
import { Log, LogLevel, Miniflare } from "miniflare";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	test,
	vi,
} from "vitest";
import { CorePaths } from "../../../src/workers/core/constants";
import {
	disposeWithRetry,
	singleModuleManifest,
	useDispose,
	useServer,
	useTmp,
	waitForWorkersInRegistry,
} from "../../test-shared";
import {
	BROWSER_RENDERING_RETRY,
	CHROME_INSTALL_TIMEOUT,
	retryBrowserStartup,
} from "../../test-shared/browser";
import type { MiniflareOptions } from "miniflare";

const RECORDING_URL = `http://localhost${CorePaths.EXPLORER}/api/browser-rendering/recording`;
const FIXTURE_TEXT = "Local Browser Run recording fixture";

const BROWSER_SESSION_SCRIPT = `
export default {
	async fetch(request, env) {
		const { searchParams } = new URL(request.url);
		const acquire = new URL("https://localhost/v1/devtools/browser");
		for (const value of searchParams.getAll("recording")) {
			acquire.searchParams.append("recording", value);
		}
		const acquireResp = await env.MYBROWSER.fetch(acquire, { method: "POST" });
		if (!acquireResp.ok) {
			return new Response(await acquireResp.text(), {
				status: acquireResp.status,
			});
		}
		const { sessionId } = await acquireResp.json();
		const { webSocket: ws } = await env.MYBROWSER.fetch(
			\`https://localhost/v1/devtools/browser/\${sessionId}\`,
			{ headers: { Upgrade: "websocket" } }
		);
		ws.accept();
		const closed = new Promise((resolve) => ws.addEventListener("close", resolve));

		let lastId = 0;
		const pending = new Map();
		const eventListeners = new Set();
		ws.addEventListener("message", (m) => {
			const message = JSON.parse(m.data);
			const call = pending.get(message.id);
			if (call) {
				pending.delete(message.id);
				if (message.error) call.reject(new Error(message.error.message));
				else call.resolve(message.result);
			} else {
				for (const listener of eventListeners) listener(message);
			}
		});
		function send(method, params = {}, cdpSessionId) {
			const id = ++lastId;
			ws.send(JSON.stringify({ id, method, params, sessionId: cdpSessionId }));
			return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
		}
		function waitForEvent(method, cdpSessionId) {
			return new Promise((resolve) => {
				const listener = (message) => {
					if (message.method === method && message.sessionId === cdpSessionId) {
						eventListeners.delete(listener);
						resolve(message.params);
					}
				};
				eventListeners.add(listener);
			});
		}

		const domContentLoaded = searchParams.get("waitUntil") === "domcontentloaded";
		const targetIds = [];
		let page;
		for (const url of searchParams.getAll("url")) {
			const { targetId } = await send("Target.createTarget", { url: "about:blank" });
			({ sessionId: page } = await send("Target.attachToTarget", { targetId, flatten: true }));
			await send("Page.enable", {}, page);
			const loaded = waitForEvent(
				domContentLoaded ? "Page.domContentEventFired" : "Page.loadEventFired",
				page
			);
			await send("Page.navigate", { url }, page);
			await loaded;
			for (;;) {
				const { result } = await send(
					"Runtime.evaluate",
					{
						expression:
							'location.href !== "about:blank" && document.readyState ' +
							(domContentLoaded ? '!== "loading"' : '=== "complete"'),
					},
					page
				);
				if (result.value) break;
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			targetIds.push(targetId);
		}

		if (searchParams.get("closeFirst") === "true") {
			const detached = waitForEvent("Target.detachedFromTarget");
			await send("Target.closeTarget", { targetId: targetIds[0] });
			await detached;
		}

		const expression = searchParams.get("evaluate");
		if (expression !== null) {
			await send("Runtime.evaluate", { expression }, page);
		}

		if (searchParams.get("close") === "false") {
			await new Promise((resolve) => setTimeout(resolve, 1000));
			return Response.json({ sessionId, targetIds });
		}
		ws.send(JSON.stringify({ id: ++lastId, method: "Browser.close" }));
		await closed;
		return Response.json({ sessionId, targetIds });
	}
};
`;

const BROWSER_MINIFLARE_OPTIONS = {
	inspectorPort: 0,
	unsafeLocalExplorer: true,
	workers: [
		{
			config: {
				name: "worker",
				compatibilityDate: "2024-11-20",
				manifest: singleModuleManifest(BROWSER_SESSION_SCRIPT),
				env: { MYBROWSER: { type: "browser" as const } },
			},
		},
	],
} satisfies MiniflareOptions;

function createBrowserMiniflare(
	options: Pick<MiniflareOptions, "resourcePersistencePath"> = {}
): Miniflare {
	return new Miniflare({
		...BROWSER_MINIFLARE_OPTIONS,
		...options,
		log: new Log(LogLevel.WARN),
	});
}

async function runSession(
	mf: Miniflare,
	urls: string[],
	recording?: string
): Promise<{ sessionId: string; targetIds: string[] }> {
	const params = new URLSearchParams(
		urls.map((url): [string, string] => ["url", url])
	);
	if (recording !== undefined) {
		params.set("recording", recording);
	}
	const res = await mf.dispatchFetch(`https://localhost/?${params}`);
	const text = await res.text();
	if (!res.ok) {
		throw new Error(`Worker responded with ${res.status}: ${text}`);
	}
	return JSON.parse(text);
}

async function setup(
	options?: Pick<MiniflareOptions, "resourcePersistencePath">
): Promise<{ mf: Miniflare; fixtureUrl: string }> {
	const server = await useServer((req, res) => {
		res.setHeader("Content-Type", "text/html");
		res.end(
			`<script>function sendEvents() {}</script>` +
				`<h1>${FIXTURE_TEXT} ${req.url}</h1><input value="secret">`
		);
	});
	const mf = createBrowserMiniflare(options);
	useDispose(mf);
	return { mf, fixtureUrl: server.http.href };
}

async function waitForRecording(
	mf: Miniflare,
	sessionId: string
): Promise<Response> {
	for (let attempt = 0; attempt < 50; attempt++) {
		const res = await mf.dispatchFetch(`${RECORDING_URL}/${sessionId}`);
		if (res.status !== 404) {
			return res;
		}
		await res.arrayBuffer();
		await setTimeout(100);
	}
	return mf.dispatchFetch(`${RECORDING_URL}/${sessionId}`);
}

async function fetchRecordingAfterRestart(
	mf: Miniflare,
	resourcePersistencePath: string,
	sessionId: string
): Promise<Response> {
	await mf.dispose();
	const restarted = createBrowserMiniflare({ resourcePersistencePath });
	useDispose(restarted);
	return restarted.dispatchFetch(`${RECORDING_URL}/${sessionId}`);
}

async function writeRecordingFile(
	resourcePersistencePath: string,
	sessionId: string,
	contents: string
): Promise<void> {
	const recordings = path.join(
		resourcePersistencePath,
		"browser-rendering",
		"recordings"
	);
	await mkdir(recordings, { recursive: true });
	await writeFile(path.join(recordings, `${sessionId}.json`), contents);
}

const NOT_FOUND_BODY = {
	success: false,
	errors: [{ code: 1001, message: "Recording not found" }],
};

describe(
	"browser session recording",
	{ concurrent: false, timeout: 20_000 },
	() => {
		beforeAll(async () => {
			await retryBrowserStartup(async () => {
				const mf = createBrowserMiniflare();
				try {
					await runSession(mf, ["data:text/html,warmup"]);
				} finally {
					await mf.dispose();
				}
			});
		}, CHROME_INSTALL_TIMEOUT);

		beforeEach(() => {
			vi.spyOn(process.stdout, "write").mockImplementation(() => true);
		});
		afterEach(() => {
			vi.restoreAllMocks();
		});

		test(
			"records a session launched with recording=true",
			BROWSER_RENDERING_RETRY,
			async ({ expect }) => {
				const { mf, fixtureUrl } = await setup();
				const urls = [`${fixtureUrl}one`, `${fixtureUrl}two`];
				const { sessionId, targetIds } = await runSession(mf, urls, "true");

				const res = await waitForRecording(mf, sessionId);
				const body = (await res.json()) as {
					success: boolean;
					result: {
						sessionId: string;
						duration: number;
						events: Record<string, { type: number; data: unknown }[]>;
					};
				};
				expect(res.status, JSON.stringify(body)).toBe(200);
				expect(Object.keys(body).sort()).toEqual(["result", "success"]);
				expect(body.success).toBe(true);
				expect(body.result.sessionId).toBe(sessionId);
				expect(body.result.duration).toBeGreaterThan(0);
				expect(Object.keys(body.result.events).sort()).toEqual(
					[...targetIds].sort()
				);

				for (const [index, targetId] of targetIds.entries()) {
					const events = body.result.events[targetId];
					expect(events).toContainEqual(
						expect.objectContaining({
							type: 4,
							data: expect.objectContaining({ href: urls[index] }),
						})
					);
					const fullSnapshots = events.filter((event) => event.type === 2);
					expect(JSON.stringify(fullSnapshots)).toContain(
						`${FIXTURE_TEXT} /${index === 0 ? "one" : "two"}`
					);
					expect(JSON.stringify(events)).not.toContain("secret");
				}
			}
		);

		test(
			"records console output",
			BROWSER_RENDERING_RETRY,
			async ({ expect }) => {
				const server = await useServer((_req, res) => {
					res.setHeader("Content-Type", "text/html");
					res.end(
						"<script>" +
							'console.log("Before load");' +
							'addEventListener("load", () => {' +
							'console.log("Hello", 42);' +
							'console.warn("careful");' +
							'console.error({ code: 1, user: "ada" });' +
							'console.info("done");' +
							"});" +
							"</script>"
					);
				});
				const mf = createBrowserMiniflare();
				useDispose(mf);
				const { sessionId, targetIds } = await runSession(
					mf,
					[server.http.href],
					"true"
				);

				const res = await waitForRecording(mf, sessionId);
				const body = (await res.json()) as {
					result: {
						events: Record<
							string,
							{
								type: number;
								data: {
									plugin?: string;
									payload?: { level: string; payload: string[] };
								};
							}[]
						>;
					};
				};
				expect(res.status, JSON.stringify(body)).toBe(200);
				const logs = body.result.events[targetIds[0]]
					.filter(
						(event) =>
							event.type === 6 && event.data.plugin === "rrweb/console@1"
					)
					.map(({ data }) => ({
						level: data.payload?.level,
						payload: data.payload?.payload,
					}));
				expect(logs).toEqual([
					{ level: "log", payload: ['"Hello"', "42"] },
					{
						level: "warn",
						payload: ['"careful"'],
					},
					{
						level: "error",
						payload: ['{"code":1,"user":"ada"}'],
					},
					{
						level: "info",
						payload: ['"done"'],
					},
				]);
			}
		);

		test(
			"records the events a page produced right before the browser closes",
			BROWSER_RENDERING_RETRY,
			async ({ expect }) => {
				const mf = createBrowserMiniflare();
				useDispose(mf);
				const params = new URLSearchParams({
					url: "data:text/html,<p>busy</p>",
					recording: "true",
					evaluate:
						'setTimeout(() => { console.log("last"); const end = Date.now() + 300; while (Date.now() < end); }), true',
				});
				const sessionRes = await mf.dispatchFetch(
					`https://localhost/?${params}`
				);
				const session = (await sessionRes.json()) as {
					sessionId: string;
					targetIds: string[];
				};
				expect(sessionRes.status).toBe(200);

				const res = await waitForRecording(mf, session.sessionId);
				const body = (await res.json()) as {
					result: { events: Record<string, unknown[]> };
				};
				expect(res.status, JSON.stringify(body)).toBe(200);
				expect(JSON.stringify(body.result.events)).toContain('\\"last\\"');
			}
		);

		test(
			"records a snapshot of a page closed before it finished loading",
			BROWSER_RENDERING_RETRY,
			async ({ expect }) => {
				const server = await useServer((req, res) => {
					if (req.url === "/never-loads.png") {
						return;
					}
					res.setHeader("Content-Type", "text/html");
					res.end(
						`<h1>${FIXTURE_TEXT} ${req.url}</h1><img src="/never-loads.png">`
					);
				});
				const mf = createBrowserMiniflare();
				useDispose(mf);
				const params = new URLSearchParams({
					url: `${server.http.href}loading`,
					recording: "true",
					waitUntil: "domcontentloaded",
				});
				const sessionRes = await mf.dispatchFetch(
					`https://localhost/?${params}`
				);
				const session = (await sessionRes.json()) as {
					sessionId: string;
					targetIds: string[];
				};
				expect(sessionRes.status).toBe(200);

				const res = await waitForRecording(mf, session.sessionId);
				const body = (await res.json()) as {
					result: { events: Record<string, { type: number }[]> };
				};
				expect(res.status, JSON.stringify(body)).toBe(200);
				const events = body.result.events[session.targetIds[0]];
				expect(events.map(({ type }) => type)).not.toContain(1);
				expect(
					JSON.stringify(events.filter(({ type }) => type === 2))
				).toContain(`${FIXTURE_TEXT} /loading`);
			}
		);

		test(
			"keeps the events of a page closed before the browser",
			BROWSER_RENDERING_RETRY,
			async ({ expect }) => {
				const { mf, fixtureUrl } = await setup();
				const params = new URLSearchParams([
					["url", `${fixtureUrl}closed`],
					["url", `${fixtureUrl}open`],
					["recording", "true"],
					["closeFirst", "true"],
				]);
				const sessionRes = await mf.dispatchFetch(
					`https://localhost/?${params}`
				);
				const session = (await sessionRes.json()) as {
					sessionId: string;
					targetIds: string[];
				};
				expect(sessionRes.status).toBe(200);

				const res = await waitForRecording(mf, session.sessionId);
				const body = (await res.json()) as {
					result: { events: Record<string, unknown[]> };
				};
				expect(res.status, JSON.stringify(body)).toBe(200);
				const [closedTarget, openTarget] = session.targetIds;
				expect(JSON.stringify(body.result.events[closedTarget])).toContain(
					`${FIXTURE_TEXT} /closed`
				);
				expect(JSON.stringify(body.result.events[openTarget])).toContain(
					`${FIXTURE_TEXT} /open`
				);
			}
		);

		test(
			"parses recording like production's boolean query parameters",
			BROWSER_RENDERING_RETRY,
			async ({ expect }) => {
				const { mf, fixtureUrl } = await setup();
				const { sessionId } = await runSession(mf, [fixtureUrl], " TRUE ");

				const res = await waitForRecording(mf, sessionId);
				expect(res.status).toBe(200);
				expect(await res.json()).toMatchObject({
					success: true,
					result: { sessionId },
				});
			}
		);

		test("rejects invalid recording values like production", async ({
			expect,
		}) => {
			const mf = createBrowserMiniflare();
			useDispose(mf);
			for (const [query, received] of [
				["recording=yes", "string"],
				["recording=", "null"],
				["recording=true&recording=false", "array"],
			]) {
				const res = await mf.dispatchFetch(`https://localhost/?${query}`);
				expect(res.status, query).toBe(400);
				expect(await res.json(), query).toEqual({
					success: false,
					errors: [
						{
							code: 7001,
							message: `Invalid input: expected boolean, received ${received}`,
							path: ["query", "recording"],
						},
					],
					result: {},
				});
			}
		});

		test(
			"keeps recordings across restarts when persisted",
			BROWSER_RENDERING_RETRY,
			async ({ expect }) => {
				const resourcePersistencePath = await useTmp();
				const { mf, fixtureUrl } = await setup({ resourcePersistencePath });
				const { sessionId, targetIds } = await runSession(
					mf,
					[fixtureUrl],
					"true"
				);
				await mf.dispose();

				const restarted = createBrowserMiniflare({ resourcePersistencePath });
				useDispose(restarted);
				const res = await restarted.dispatchFetch(
					`${RECORDING_URL}/${sessionId}`
				);
				expect(res.status).toBe(200);
				const body = (await res.json()) as {
					result: { sessionId: string; events: Record<string, unknown[]> };
				};
				expect(body.result.sessionId).toBe(sessionId);
				expect(Object.keys(body.result.events)).toEqual(targetIds);
			}
		);

		test.skipIf(process.platform === "win32")(
			"saves a session still open when the process is terminated",
			BROWSER_RENDERING_RETRY,
			async ({ expect }) => {
				const resourcePersistencePath = await useTmp();
				const server = await useServer((_req, res) => {
					res.setHeader("Content-Type", "text/html");
					res.end(
						"<script>" +
							'addEventListener("load", () => console.log("loaded"));' +
							"</script>"
					);
				});
				const params = new URLSearchParams({
					url: server.http.href,
					recording: "true",
					close: "false",
				});
				const child = childProcess.spawn(
					process.execPath,
					[
						"--no-warnings",
						"-e",
						`
						const { Miniflare } = require(${JSON.stringify(require.resolve("miniflare"))});
						const mf = new Miniflare(${JSON.stringify({
							...BROWSER_MINIFLARE_OPTIONS,
							resourcePersistencePath,
						})});
						(async () => {
							const res = await mf.dispatchFetch(${JSON.stringify(`https://localhost/?${params}`)});
							process.send({ status: res.status, body: await res.text() });
						})();
						`,
					],
					{ stdio: ["ignore", "ignore", "inherit", "ipc"] }
				);
				const closed = once(child, "close");
				const [{ status, body }] = (await once(child, "message")) as [
					{ status: number; body: string },
				];
				if (status !== 200) {
					child.kill("SIGKILL");
					throw new Error(`Worker responded with ${status}: ${body}`);
				}
				const { sessionId, targetIds } = JSON.parse(body) as {
					sessionId: string;
					targetIds: string[];
				};
				child.kill("SIGTERM");
				await closed;

				const mf = createBrowserMiniflare({ resourcePersistencePath });
				useDispose(mf);
				const res = await mf.dispatchFetch(`${RECORDING_URL}/${sessionId}`);
				expect(res.status).toBe(200);
				const recording = (await res.json()) as {
					result: { events: Record<string, unknown[]> };
				};
				expect(Object.keys(recording.result.events)).toEqual(targetIds);
				expect(JSON.stringify(recording.result.events)).toContain(
					'\\"loaded\\"'
				);
			}
		);

		test(
			"does not record a session launched without recording=true",
			BROWSER_RENDERING_RETRY,
			async ({ expect }) => {
				const resourcePersistencePath = await useTmp();
				const { mf, fixtureUrl } = await setup({ resourcePersistencePath });
				const { sessionId } = await runSession(mf, [fixtureUrl]);

				const res = await fetchRecordingAfterRestart(
					mf,
					resourcePersistencePath,
					sessionId
				);
				expect(res.status).toBe(404);
				expect(await res.json()).toEqual(NOT_FOUND_BODY);
			}
		);

		test(
			"reports a recorded session in which no page loaded as not found",
			BROWSER_RENDERING_RETRY,
			async ({ expect }) => {
				const resourcePersistencePath = await useTmp();
				const { mf } = await setup({ resourcePersistencePath });
				const { sessionId } = await runSession(mf, [], "true");

				const res = await fetchRecordingAfterRestart(
					mf,
					resourcePersistencePath,
					sessionId
				);
				expect(res.status).toBe(404);
				expect(await res.json()).toEqual(NOT_FOUND_BODY);
			}
		);

		test("reports a recording that cannot be read like production", async ({
			expect,
		}) => {
			const resourcePersistencePath = await useTmp();
			const mf = createBrowserMiniflare({ resourcePersistencePath });
			useDispose(mf);
			for (const contents of ["{", "{}", '{"startTime":1,"endTime":2}']) {
				const sessionId = crypto.randomUUID();
				await writeRecordingFile(resourcePersistencePath, sessionId, contents);

				const res = await mf.dispatchFetch(`${RECORDING_URL}/${sessionId}`);
				expect(res.status, contents).toBe(500);
				expect(await res.json(), contents).toMatchObject({
					success: false,
					errors: [
						{
							code: 2000,
							message: expect.stringMatching(/^Failed to get recording: /),
						},
					],
				});
			}
		});

		test("matches session IDs case-sensitively like production", async ({
			expect,
		}) => {
			const resourcePersistencePath = await useTmp();
			const sessionId = crypto.randomUUID();
			await writeRecordingFile(
				resourcePersistencePath,
				sessionId,
				JSON.stringify({ sessionId, startTime: 1, endTime: 2, events: {} })
			);
			const mf = createBrowserMiniflare({ resourcePersistencePath });
			useDispose(mf);

			const found = await mf.dispatchFetch(`${RECORDING_URL}/${sessionId}`);
			expect(await found.json()).toEqual({
				success: true,
				result: { sessionId, duration: 1, events: {} },
			});
			const res = await mf.dispatchFetch(
				`${RECORDING_URL}/${sessionId.toUpperCase()}`
			);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual(NOT_FOUND_BODY);
		});

		test("returns 404 for an unknown session", async ({ expect }) => {
			const mf = createBrowserMiniflare();
			useDispose(mf);
			const res = await mf.dispatchFetch(`${RECORDING_URL}/unknown-session`);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual(NOT_FOUND_BODY);
		});
	}
);

describe("browser session recordings of dev registry peers", () => {
	let registryPath: string;
	let peerPersistencePath: string;
	let instance: Miniflare;
	const peers: Miniflare[] = [];

	function createRegisteredMiniflare(
		name: string,
		options: Pick<
			MiniflareOptions,
			"resourcePersistencePath" | "unsafeLocalExplorer"
		>,
		script = `export default { fetch() { return new Response("${name}"); } }`
	): Miniflare {
		return new Miniflare({
			...options,
			inspectorPort: 0,
			unsafeDevRegistryPath: registryPath,
			workers: [
				{
					dev: { unsafeRegisterWorker: true },
					config: {
						name,
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(script),
					},
				},
			],
		});
	}

	beforeAll(async () => {
		registryPath = mkdtempSync(path.join(tmpdir(), "mf-registry-recording-"));
		peerPersistencePath = await useTmp();
		instance = createRegisteredMiniflare("worker", {
			unsafeLocalExplorer: true,
			resourcePersistencePath: await useTmp(),
		});
		peers.push(
			createRegisteredMiniflare("peer", {
				unsafeLocalExplorer: true,
				resourcePersistencePath: peerPersistencePath,
			}),
			createRegisteredMiniflare(
				"explorer-disabled-peer",
				{ unsafeLocalExplorer: false },
				`export default {
					fetch() {
						return Response.json({ success: true, result: { sessionId: "other" } });
					}
				}`
			)
		);
		await Promise.all([instance, ...peers].map((mf) => mf.ready));
		await waitForWorkersInRegistry(registryPath, [
			"worker",
			"peer",
			"explorer-disabled-peer",
		]);
	});

	afterAll(async () => {
		await Promise.all([instance, ...peers].map((mf) => disposeWithRetry(mf)));
		removeDirSync(registryPath);
	});

	test("returns a peer's recording", async ({ expect }) => {
		const sessionId = crypto.randomUUID();
		const events = { target: [{ type: 4, timestamp: 2 }] };
		await writeRecordingFile(
			peerPersistencePath,
			sessionId,
			JSON.stringify({ sessionId, startTime: 1, endTime: 3, events })
		);

		const res = await instance.dispatchFetch(`${RECORDING_URL}/${sessionId}`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			success: true,
			result: { sessionId, duration: 2, events },
		});
	});

	test("reports a peer's recording that cannot be read like production", async ({
		expect,
	}) => {
		const sessionId = crypto.randomUUID();
		await writeRecordingFile(peerPersistencePath, sessionId, "{");

		const res = await instance.dispatchFetch(`${RECORDING_URL}/${sessionId}`);
		expect(res.status).toBe(500);
		expect(await res.json()).toMatchObject({
			success: false,
			errors: [
				{
					code: 2000,
					message: expect.stringMatching(/^Failed to get recording: /),
				},
			],
		});
	});

	test("ignores responses that aren't the requested recording", async ({
		expect,
	}) => {
		const res = await instance.dispatchFetch(
			`${RECORDING_URL}/${crypto.randomUUID()}`
		);
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual(NOT_FOUND_BODY);
	});
});
