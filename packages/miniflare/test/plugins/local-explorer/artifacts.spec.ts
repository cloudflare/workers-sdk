import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { Miniflare, Response as MiniflareResponse } from "miniflare";
import { describe, test, vi } from "vitest";
import { canonicaliseArtifactsRoot } from "../../../src/plugins/artifacts/storage";
import { CorePaths } from "../../../src/workers/core/constants";
import {
	zArtifactsNamespacesGetResponse,
	zArtifactsNamespacesListResponse,
	zArtifactsRepoTokensListResponse,
	zArtifactsReposCreateResponse,
	zArtifactsReposDeleteResponse,
	zArtifactsReposForkResponse,
	zArtifactsReposGetResponse,
	zArtifactsReposListResponse,
	zArtifactsTokensCreateResponse,
	zArtifactsTokensRevokeResponse,
} from "../../../src/workers/local-explorer/generated/zod.gen";
import { callNamespaceCandidates } from "../../../src/workers/local-explorer/resources/artifacts-routing";
import {
	disposeWithRetry,
	singleModuleManifest,
	useDispose,
	useTmp,
} from "../../test-shared";
import { createUnboundStorageExplorer, expectValidResponse } from "./helpers";
import type { ArtifactsEventMessage } from "../../../src/workers/artifacts/events";

const exec = promisify(execFile);
const API = `http://localhost${CorePaths.EXPLORER}/api/artifacts/namespaces`;

const DEV_SCRIPT = `
export default {
	async fetch(request, env) {
		const { method, name } = await request.json();
		if (method === "list") return Response.json(await env.ARTIFACTS.list());
		if (method === "create") return Response.json(await env.ARTIFACTS.create(name));
		const repo = await env.ARTIFACTS.get(name);
		return Response.json(await repo.info());
	}
};
`;

/** Starts Miniflare the way `cf --local` does: shared storage, no bindings. */
async function startCfLocal(
	resourcePersistencePath: string,
	unsafeDevRegistryPath?: string
): Promise<Miniflare> {
	const mf = new Miniflare({
		inspectorPort: 0,
		cf: false,
		unsafeLocalExplorer: true,
		unsafeEnableSharedStorage: true,
		resourcePersistencePath,
		isolatedResourcePersistencePath: await useTmp(),
		unsafeDevRegistryPath: unsafeDevRegistryPath ?? (await useTmp()),
		workers: [
			{
				config: {
					name: "cf-local",
					compatibilityDate: "2026-08-15",
					manifest: singleModuleManifest(
						`export default { fetch() { return new Response(null, { status: 404 }); } }`
					),
				},
			},
		],
	});
	await mf.ready;
	return mf;
}

/** Starts Miniflare the way `wrangler dev` does, with an Artifacts binding. */
async function startDev(
	resourcePersistencePath: string,
	namespace = "default",
	unsafeDevRegistryPath?: string
): Promise<Miniflare> {
	const mf = new Miniflare({
		inspectorPort: 0,
		cf: false,
		unsafeLocalExplorer: true,
		resourcePersistencePath,
		unsafeDevRegistryPath: unsafeDevRegistryPath ?? (await useTmp()),
		workers: [
			{
				config: {
					name: "app",
					compatibilityDate: "2026-09-03",
					env: {
						ARTIFACTS: {
							type: "artifacts",
							namespace,
							dev: { remote: false },
						},
					},
					manifest: singleModuleManifest(DEV_SCRIPT),
				},
			},
		],
	});
	await mf.ready;
	return mf;
}

async function callBinding<T>(
	mf: Miniflare,
	method: "list" | "create" | "info",
	name?: string
): Promise<T> {
	const response = await mf.dispatchFetch("http://localhost", {
		method: "POST",
		body: JSON.stringify({ method, name }),
	});
	return (await response.json()) as T;
}

function api(
	mf: Miniflare,
	pathname: string,
	method = "GET",
	body?: unknown
): Promise<Response> {
	return mf.dispatchFetch(`${API}${pathname}`, {
		method,
		...(body === undefined
			? {}
			: {
					body: JSON.stringify(body),
					headers: { "Content-Type": "application/json" },
				}),
	});
}

async function errorOf(
	response: Response
): Promise<{ status: number; code: number; pointer?: string }> {
	const body = (await response.json()) as {
		success: boolean;
		errors: { code: number; source?: { pointer: string } }[];
	};
	return {
		status: response.status,
		code: body.errors[0]?.code,
		...(body.errors[0]?.source
			? { pointer: body.errors[0].source.pointer }
			: {}),
	};
}

describe("Artifacts API with `cf --local` options", () => {
	test("manages repositories in `default` from an empty state directory", async ({
		expect,
	}) => {
		const mf = await startCfLocal(await useTmp());
		useDispose(mf);

		const created = await expectValidResponse(
			await api(mf, "/default/repos", "POST", {
				name: "demo",
				description: "Demo",
			}),
			zArtifactsReposCreateResponse,
			expect,
			201
		);
		expect(created.result).toMatchObject({
			name: "demo",
			description: "Demo",
			default_branch: "main",
			remote: expect.stringMatching(
				/^http:\/\/127\.0\.0\.1:\d+\/git\/default\/demo\.git$/
			),
			token: expect.stringMatching(/^art_v2_/),
		});
		expect(
			await errorOf(await api(mf, "/default/repos", "POST", { name: "demo" }))
		).toEqual({
			status: 409,
			code: 10201,
		});

		const repo = await expectValidResponse(
			await api(mf, "/default/repos/demo"),
			zArtifactsReposGetResponse,
			expect
		);
		expect(repo.result).toMatchObject({
			id: created.result.id,
			name: "demo",
			read_only: false,
			source: null,
			last_push_at: null,
			remote: created.result.remote,
		});

		const fork = await expectValidResponse(
			await api(mf, "/default/repos/demo/fork", "POST", {
				name: "demo-fork",
				read_only: true,
			}),
			zArtifactsReposForkResponse,
			expect,
			201
		);
		expect(fork.result).toMatchObject({ name: "demo-fork", objects: 0 });
		expect(
			(
				await expectValidResponse(
					await api(mf, "/default/repos/demo-fork"),
					zArtifactsReposGetResponse,
					expect
				)
			).result
		).toMatchObject({ read_only: true, source: "artifacts:default/demo" });

		const list = await expectValidResponse(
			await api(mf, "/default/repos?sort=name&direction=asc"),
			zArtifactsReposListResponse,
			expect
		);
		expect(list.result.map(({ name }) => name)).toEqual(["demo", "demo-fork"]);
		expect("status" in list.result[0]).toBe(false);
		expect(list.result_info).toMatchObject({ count: 2, total_count: 2 });
		const page = await expectValidResponse(
			await api(mf, "/default/repos?limit=1&sort=name&direction=asc"),
			zArtifactsReposListResponse,
			expect
		);
		expect(page.result.map(({ name }) => name)).toEqual(["demo"]);
		const cursor = (page.result_info as { cursor: string }).cursor;
		const next = await expectValidResponse(
			await api(
				mf,
				`/default/repos?limit=1&sort=name&direction=asc&cursor=${encodeURIComponent(cursor)}`
			),
			zArtifactsReposListResponse,
			expect
		);
		expect(next.result.map(({ name }) => name)).toEqual(["demo-fork"]);
		const search = await expectValidResponse(
			await api(mf, "/default/repos?search=FORK"),
			zArtifactsReposListResponse,
			expect
		);
		expect(search.result.map(({ name }) => name)).toEqual(["demo-fork"]);

		const namespaces = await expectValidResponse(
			await api(mf, ""),
			zArtifactsNamespacesListResponse,
			expect
		);
		expect(namespaces.result).toEqual([
			expect.objectContaining({
				namespace: "default",
				jurisdiction: "unrestricted",
				repo_count: 2,
			}),
		]);
		const namespace = await expectValidResponse(
			await api(mf, "/default"),
			zArtifactsNamespacesGetResponse,
			expect
		);
		expect(namespace.result.repo_count).toBe(2);
		expect(await errorOf(await api(mf, "/elsewhere"))).toEqual({
			status: 404,
			code: 10200,
		});
		expect(
			await errorOf(await api(mf, "/elsewhere/repos", "POST", { name: "demo" }))
		).toEqual({ status: 404, code: 10200 });

		const deleted = await expectValidResponse(
			await api(mf, "/default/repos/demo-fork", "DELETE"),
			zArtifactsReposDeleteResponse,
			expect,
			202
		);
		expect(deleted.result).toEqual({ id: fork.result.id });
		expect(
			await errorOf(await api(mf, "/default/repos/demo-fork", "DELETE"))
		).toEqual({
			status: 404,
			code: 10200,
		});
		expect(await errorOf(await api(mf, "/default/repos/demo-fork"))).toEqual({
			status: 404,
			code: 10200,
		});
	});

	test("creates, lists, and revokes repository tokens", async ({ expect }) => {
		const mf = await startCfLocal(await useTmp());
		useDispose(mf);
		await (
			await api(mf, "/default/repos", "POST", { name: "demo" })
		).body?.cancel();

		const token = await expectValidResponse(
			await api(mf, "/default/tokens", "POST", {
				repo: "demo",
				scope: "read",
				ttl: 3600,
			}),
			zArtifactsTokensCreateResponse,
			expect,
			201
		);
		expect(token.result).toMatchObject({
			scope: "read",
			plaintext: expect.stringMatching(/^art_v2_/),
		});

		const active = await expectValidResponse(
			await api(mf, "/default/repos/demo/tokens"),
			zArtifactsRepoTokensListResponse,
			expect
		);
		// The token issued with the repository, then the new one, newest first.
		expect(active.result.map(({ scope }) => scope)).toEqual(["read", "write"]);
		expect(active.result[0]).toMatchObject({
			id: token.result.id,
			state: "active",
		});
		expect(active.result_info).toMatchObject({
			page: 1,
			per_page: 30,
			total_count: 2,
		});

		const revoked = await expectValidResponse(
			await api(mf, `/default/tokens/${token.result.id}`, "DELETE"),
			zArtifactsTokensRevokeResponse,
			expect
		);
		expect(revoked.result).toEqual({ id: token.result.id });
		expect(
			await errorOf(
				await api(mf, `/default/tokens/${token.result.id}`, "DELETE")
			)
		).toEqual({ status: 404, code: 10200 });

		const history = await expectValidResponse(
			await api(mf, "/default/repos/demo/tokens?state=revoked"),
			zArtifactsRepoTokensListResponse,
			expect
		);
		expect(history.result).toEqual([
			expect.objectContaining({ id: token.result.id, state: "revoked" }),
		]);
		expect(
			await errorOf(
				await api(mf, "/default/tokens", "POST", { repo: "demo", ttl: 1 })
			)
		).toEqual({ status: 400, code: 10103, pointer: "/ttl" });
		expect(
			await errorOf(
				await api(mf, "/default/tokens", "POST", { repo: "missing" })
			)
		).toEqual({ status: 404, code: 10200 });
	});

	test("rejects invalid bodies with the deployed error codes", async ({
		expect,
	}) => {
		const mf = await startCfLocal(await useTmp());
		useDispose(mf);
		expect(
			await errorOf(await api(mf, "/default/repos", "POST", { name: "-bad" }))
		).toEqual({ status: 400, code: 10101, pointer: "/name" });
		expect(
			await errorOf(
				await api(mf, "/default/repos", "POST", {
					name: "ok",
					default_branch: "..",
				})
			)
		).toEqual({ status: 400, code: 10100, pointer: "/default_branch" });
		expect(
			await errorOf(
				await api(mf, "/default/repos/ok/import", "POST", { url: "not a url" })
			)
		).toEqual({ status: 400, code: 10104, pointer: "/url" });
		const malformed = await mf.dispatchFetch(`${API}/default/repos`, {
			method: "POST",
			body: "{",
			headers: { "Content-Type": "application/json" },
		});
		expect(await errorOf(malformed)).toEqual({ status: 400, code: 10100 });
	});

	test("rejects invalid query parameters with Artifacts error envelopes", async ({
		expect,
	}) => {
		const mf = await startCfLocal(await useTmp());
		useDispose(mf);
		await (
			await api(mf, "/default/repos", "POST", { name: "demo" })
		).body?.cancel();

		for (const [pathname, pointer] of [
			["/default/repos?limit=0", "/limit"],
			["/default/repos?sort=bogus", "/sort"],
			["/default/repos/demo/tokens?state=bogus", "/state"],
			["/default/repos/demo/tokens?page=0", "/page"],
		] as const) {
			const response = await api(mf, pathname);
			expect(response.status).toBe(400);
			const body = (await response.json()) as {
				success: boolean;
				errors: {
					code: number;
					documentation_url?: string;
					source?: { pointer: string };
				}[];
			};
			expect(body.success).toBe(false);
			expect(body.errors[0]).toMatchObject({
				code: 10100,
				documentation_url:
					"https://developers.cloudflare.com/artifacts/api/errors#10100",
				source: { pointer },
			});
		}
	});

	test("namespace updated_at does not move backward after deleting the newest repo", async ({
		expect,
	}) => {
		const mf = await startCfLocal(await useTmp());
		useDispose(mf);

		const created = await expectValidResponse(
			await api(mf, "/default/repos", "POST", { name: "only-repo" }),
			zArtifactsReposCreateResponse,
			expect,
			201
		);
		expect(created.result.name).toBe("only-repo");

		const beforeDelete = await expectValidResponse(
			await api(mf, "/default"),
			zArtifactsNamespacesGetResponse,
			expect
		);
		// Ensure clock ticks past the repo creation millisecond.
		await new Promise((resolve) => setTimeout(resolve, 10));

		const deleted = await expectValidResponse(
			await api(mf, "/default/repos/only-repo", "DELETE"),
			zArtifactsReposDeleteResponse,
			expect,
			202
		);
		expect(deleted.result.id).toBe(created.result.id);

		const afterDelete = await expectValidResponse(
			await api(mf, "/default"),
			zArtifactsNamespacesGetResponse,
			expect
		);
		expect(afterDelete.result.repo_count).toBe(0);
		expect(
			afterDelete.result.updated_at >= beforeDelete.result.updated_at
		).toBe(true);
	});

	test("reports missing Git without failing other local resources", async ({
		expect,
	}) => {
		const emptyPath = await useTmp();
		const previousPath = process.env.PATH;
		process.env.PATH = emptyPath;
		let mf: Miniflare;
		try {
			mf = await startCfLocal(await useTmp());
		} finally {
			process.env.PATH = previousPath;
		}
		useDispose(mf);
		expect(await errorOf(await api(mf, ""))).toEqual({
			status: 503,
			code: 10401,
		});
		expect(await errorOf(await api(mf, "/default/repos"))).toEqual({
			status: 503,
			code: 10401,
		});
		const kv = await mf.dispatchFetch(
			`http://localhost${CorePaths.EXPLORER}/api/storage/kv/namespaces`
		);
		expect(kv.status).toBe(200);
		await kv.body?.cancel();
	});
});

describe("Artifacts state shared with a dev session", () => {
	test("a repository created by `cf --local` appears in a later dev session", async ({
		expect,
	}) => {
		const persist = await useTmp();
		const cf = await startCfLocal(persist);
		const created = (await (
			await api(cf, "/default/repos", "POST", { name: "demo" })
		).json()) as { result: { id: string; remote: string } };
		await disposeWithRetry(cf);

		const dev = await startDev(persist);
		useDispose(dev);
		const list = await callBinding<{ repos: { id: string; name: string }[] }>(
			dev,
			"list"
		);
		expect(list.repos).toEqual([
			expect.objectContaining({ id: created.result.id, name: "demo" }),
		]);
		// The recorded Git port is reused, so the returned remote stays valid.
		const info = await callBinding<{ remote: string }>(dev, "info", "demo");
		expect(info.remote).toBe(created.result.remote);
	});

	test("a dev session's namespace is found by a later `cf --local`", async ({
		expect,
	}) => {
		const persist = await useTmp();
		const dev = await startDev(persist, "examples");
		await callBinding(dev, "create", "from-dev");
		await disposeWithRetry(dev);

		const cf = await startCfLocal(persist);
		useDispose(cf);
		const namespaces = await expectValidResponse(
			await api(cf, ""),
			zArtifactsNamespacesListResponse,
			expect
		);
		expect(namespaces.result.map(({ namespace }) => namespace)).toEqual([
			"default",
			"examples",
		]);
		const repos = await expectValidResponse(
			await api(cf, "/examples/repos"),
			zArtifactsReposListResponse,
			expect
		);
		expect(repos.result.map(({ name }) => name)).toEqual(["from-dev"]);
	});

	test("`cf --local` writes are visible to, and cloneable from, a running dev session", async ({
		expect,
	}) => {
		const persist = await useTmp();
		const registry = await useTmp();
		const dev = await startDev(persist, "default", registry);
		useDispose(dev);
		// Load the namespace in the dev session before `cf` writes to it.
		await callBinding(dev, "create", "first");
		const devRemote = (
			await callBinding<{ remote: string }>(dev, "info", "first")
		).remote;

		const cf = await startCfLocal(persist, registry);
		const created = (await (
			await api(cf, "/default/repos", "POST", { name: "second" })
		).json()) as { result: { remote: string; token: string } };
		await disposeWithRetry(cf);

		const list = await callBinding<{ repos: { name: string }[] }>(dev, "list");
		expect(list.repos.map(({ name }) => name).sort()).toEqual([
			"first",
			"second",
		]);
		// `cf` forwards to the running dev session, so `remote` names its live Git listener.
		expect(new URL(created.result.remote).origin).toBe(
			new URL(devRemote).origin
		);
		const checkout = path.join(await useTmp(), "second");
		await exec("git", [
			"-c",
			`http.extraHeader=Authorization: Bearer ${created.result.token}`,
			"clone",
			"--quiet",
			created.result.remote,
			checkout,
		]);
	});

	test("concurrent creates from a dev session and `cf --local` preserve every 201 repo", async ({
		expect,
	}) => {
		const persist = await useTmp();
		const registry = await useTmp();
		const dev = await startDev(persist, "default", registry);
		useDispose(dev);
		const cf = await startCfLocal(persist, registry);
		useDispose(cf);

		const devNames = Array.from({ length: 10 }, (_, i) => `dev-repo-${i}`);
		const cfNames = Array.from({ length: 10 }, (_, i) => `cf-repo-${i}`);
		const createStatus = async (mf: Miniflare, name: string) => {
			const response = await api(mf, "/default/repos", "POST", { name });
			await response.body?.cancel();
			return response.status;
		};
		const statuses = await Promise.all([
			...devNames.map((name) => createStatus(dev, name)),
			...cfNames.map((name) => createStatus(cf, name)),
		]);
		expect(statuses).toEqual(Array(20).fill(201));

		const expectedNames = [...devNames, ...cfNames].sort();
		const devList = await expectValidResponse(
			await api(dev, "/default/repos?limit=50"),
			zArtifactsReposListResponse,
			expect
		);
		const cfList = await expectValidResponse(
			await api(cf, "/default/repos?limit=50"),
			zArtifactsReposListResponse,
			expect
		);
		expect(devList.result.map(({ name }) => name).sort()).toEqual(
			expectedNames
		);
		expect(cfList.result.map(({ name }) => name).sort()).toEqual(expectedNames);
	});

	test("explorer mutations publish to a running dev session's subscriptions, including forwarded `cf --local` calls", async ({
		expect,
	}) => {
		const persist = await useTmp();
		const registry = await useTmp();
		const delivered: ArtifactsEventMessage[] = [];
		const EVENTS_SCRIPT = `
import { WorkflowEntrypoint } from "cloudflare:workers";
export class OnRepoEvent extends WorkflowEntrypoint {
	async run(event, step) {
		await step.do("report", () =>
			this.env.REPORTER.fetch("http://reporter", {
				method: "POST",
				body: JSON.stringify(event.payload),
			}).then(() => "reported")
		);
	}
}
export default {
	fetch() {
		return new Response("ok");
	}
};
`;
		const dev = new Miniflare({
			inspectorPort: 0,
			cf: false,
			unsafeLocalExplorer: true,
			resourcePersistencePath: persist,
			unsafeDevRegistryPath: registry,
			workers: [
				{
					config: {
						name: "events-app",
						compatibilityDate: "2026-09-03",
						manifest: singleModuleManifest(EVENTS_SCRIPT),
						exports: {
							OnRepoEvent: {
								type: "workflow",
								name: "on-repo-event",
								events: [
									{
										type: "cf.artifacts.repo.created",
										filter: { namespace: "examples" },
									},
								],
							},
						},
						env: {
							ARTIFACTS: {
								type: "artifacts",
								namespace: "examples",
								dev: { remote: false },
							},
							REPORTER: {
								type: "fetcher",
								handler: async (request) => {
									delivered.push(
										(await request.json()) as ArtifactsEventMessage
									);
									return new MiniflareResponse();
								},
							},
						},
					},
				},
			],
		});
		await dev.ready;
		useDispose(dev);

		// 1. Direct write through dev server's own explorer publishes to its subscription.
		const directRes = await api(dev, "/examples/repos", "POST", {
			name: "from-dev-explorer",
		});
		expect(directRes.status).toBe(201);
		await directRes.body?.cancel();

		// 2. Forwarded write from `cf --local` reaches the dev server and also publishes.
		const cf = await startCfLocal(persist, registry);
		const forwardedRes = await api(cf, "/examples/repos", "POST", {
			name: "from-cf-forwarded",
		});
		expect(forwardedRes.status).toBe(201);
		await forwardedRes.body?.cancel();
		await disposeWithRetry(cf);

		await vi.waitFor(
			() => {
				expect(delivered.map((event) => event.source.repoName).sort()).toEqual([
					"from-cf-forwarded",
					"from-dev-explorer",
				]);
			},
			{ timeout: 10_000, interval: 50 }
		);

		// 3. Standalone `cf --local` (after dev stops) opens storage directly and publishes nothing.
		await disposeWithRetry(dev);
		const standalone = await startCfLocal(persist, registry);
		useDispose(standalone);
		const standaloneRes = await api(standalone, "/examples/repos", "POST", {
			name: "from-cf-standalone",
		});
		expect(standaloneRes.status).toBe(201);
		await standaloneRes.body?.cancel();
		expect(delivered).toHaveLength(2);
	});

	test("a dev session's explorer manages its bound namespace only, even with other persisted namespaces on disk", async ({
		expect,
	}) => {
		const persist = await useTmp();
		// Seed a persisted `default` namespace before starting ordinary dev sessions.
		const seed = await startCfLocal(persist);
		await (
			await api(seed, "/default/repos", "POST", { name: "persisted" })
		).body?.cancel();
		await disposeWithRetry(seed);

		const dev = await startDev(persist, "examples");
		useDispose(dev);
		await (
			await api(dev, "/examples/repos", "POST", { name: "ui" })
		).body?.cancel();
		const list = await callBinding<{ repos: { name: string }[] }>(dev, "list");
		expect(list.repos.map(({ name }) => name)).toEqual(["ui"]);
		const namespaces = await expectValidResponse(
			await api(dev, ""),
			zArtifactsNamespacesListResponse,
			expect
		);
		expect(namespaces.result.map(({ namespace }) => namespace)).toEqual([
			"examples",
		]);
		expect(await errorOf(await api(dev, "/default"))).toEqual({
			status: 404,
			code: 10200,
		});

		// An ordinary dev session without any Artifacts binding starts no namespaces.
		const unboundDev = new Miniflare({
			inspectorPort: 0,
			cf: false,
			unsafeLocalExplorer: true,
			resourcePersistencePath: persist,
			unsafeDevRegistryPath: await useTmp(),
			workers: [
				{
					config: {
						name: "no-artifacts",
						compatibilityDate: "2026-09-03",
						manifest: singleModuleManifest(
							`export default { fetch() { return new Response("ok"); } }`
						),
					},
				},
			],
		});
		await unboundDev.ready;
		useDispose(unboundDev);
		const unboundNamespaces = await expectValidResponse(
			await api(unboundDev, ""),
			zArtifactsNamespacesListResponse,
			expect
		);
		expect(unboundNamespaces.result).toEqual([]);
		expect(await errorOf(await api(unboundDev, "/default"))).toEqual({
			status: 404,
			code: 10200,
		});
	});

	test("a stale dev-registry entry for a dead peer does not block `cf --local`", async ({
		expect,
	}) => {
		const persist = await useTmp();
		const registry = await useTmp();

		// Obtain a loopback port that is guaranteed closed.
		const closedPort = await new Promise<number>((resolve, reject) => {
			const server = createServer();
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				const address = server.address();
				const port = typeof address === "object" && address ? address.port : 0;
				server.close((error) => (error ? reject(error) : resolve(port)));
			});
		});

		const canonicalRoot = await canonicaliseArtifactsRoot(
			path.join(persist, "artifacts")
		);
		// Simulate a crashed `wrangler dev` whose heartbeat file is still within
		// the 90s stale window.
		await writeFile(
			path.join(registry, "crashed-dev"),
			JSON.stringify({
				protocol: "http",
				host: "127.0.0.1",
				port: closedPort,
				debugPortAddress: `127.0.0.1:${closedPort}`,
				instanceId: "dead-instance-id",
				artifactsNamespaces: {
					root: canonicalRoot,
					namespaces: {
						default: "artifacts:local-ns:dead",
						"dead-only": "artifacts:local-ns:dead-only",
					},
				},
			})
		);

		const cf = await startCfLocal(persist, registry);
		useDispose(cf);

		// Startup probed the dead debug port, so `default` opened locally and
		// works seamlessly, while `dead-only` (only advertised by the dead peer)
		// is skipped in list and returns a clean 503 Artifacts envelope directly.
		const namespaces = await expectValidResponse(
			await api(cf, ""),
			zArtifactsNamespacesListResponse,
			expect
		);
		expect(namespaces.result.map(({ namespace }) => namespace)).toEqual([
			"default",
		]);

		const created = await expectValidResponse(
			await api(cf, "/default/repos", "POST", { name: "after-crash" }),
			zArtifactsReposCreateResponse,
			expect,
			201
		);
		expect(created.result.name).toBe("after-crash");

		expect(await errorOf(await api(cf, "/dead-only"))).toEqual({
			status: 503,
			code: 10401,
		});
	});

	test("a restarted dev session blocked by a stale registry entry still prevents `cf --local` from opening a second writer", async ({
		expect,
	}) => {
		const persist = await useTmp();
		const registry = await useTmp();

		// Obtain a loopback port that is guaranteed closed.
		const closedPort = await new Promise<number>((resolve, reject) => {
			const server = createServer();
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				const address = server.address();
				const port = typeof address === "object" && address ? address.port : 0;
				server.close((error) => (error ? reject(error) : resolve(port)));
			});
		});

		const canonicalRoot = await canonicaliseArtifactsRoot(
			path.join(persist, "artifacts")
		);
		// A crashed `restarted-dev` worker left a fresh registry file pointing at
		// its dead port, which defers the replacement worker's registration.
		await writeFile(
			path.join(registry, "restarted-dev"),
			JSON.stringify({
				protocol: "http",
				host: "127.0.0.1",
				port: closedPort,
				debugPortAddress: `127.0.0.1:${closedPort}`,
				instanceId: "crashed-dev-instance",
				artifactsNamespaces: {
					root: canonicalRoot,
					namespaces: { default: "artifacts:local-ns:stale" },
				},
			})
		);

		// Start the replacement worker with the same worker name bound to `default`.
		// Its dev-registry entry is deferred, but it acquires exclusive on-disk
		// ownership of `default` before opening storage.
		const restartedDev = new Miniflare({
			inspectorPort: 0,
			cf: false,
			unsafeLocalExplorer: true,
			resourcePersistencePath: persist,
			unsafeDevRegistryPath: registry,
			workers: [
				{
					config: {
						name: "restarted-dev",
						compatibilityDate: "2026-09-03",
						manifest: singleModuleManifest(DEV_SCRIPT),
						env: {
							ARTIFACTS: {
								type: "artifacts",
								namespace: "default",
							},
						},
					},
				},
			],
		});
		await restartedDev.ready;
		useDispose(restartedDev);

		// `cf --local` sees the live on-disk owner even though no reachable peer is
		// registered, so it refuses to open a second writer and returns 503 instead.
		const cf = await startCfLocal(persist, registry);
		useDispose(cf);

		expect(
			await errorOf(
				await api(cf, "/default/repos", "POST", { name: "from-cf" })
			)
		).toEqual({
			status: 503,
			code: 10401,
		});
		expect(await errorOf(await api(cf, ""))).toEqual({
			status: 503,
			code: 10401,
		});

		// Meanwhile, the restarted dev server's binding keeps exclusive ownership
		// and its writes are never overwritten by a second writer.
		const created = await callBinding<{ name: string }>(
			restartedDev,
			"create",
			"demo"
		);
		expect(created.name).toBe("demo");
		const list = await callBinding<{ repos: { name: string }[] }>(
			restartedDev,
			"list"
		);
		expect(list.repos.map(({ name }) => name)).toEqual(["demo"]);
	});

	test("peer write failure after probe does not replay the mutation onto local fallback", async ({
		expect,
	}) => {
		const peerSummary = vi.fn(async () => ({
			ok: true as const,
			value: {
				namespace: "default",
				repoCount: 0,
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		}));
		const peerCreate = vi.fn(async (_name: string) => {
			throw new Error("connection reset after commit");
		});
		const localCreate = vi.fn(async (_name: string) => ({
			ok: true as const,
			value: { id: "local-id" },
		}));

		const peerService = {
			summary: peerSummary,
			create: peerCreate,
		};
		const localService = {
			summary: vi.fn(async () => ({ ok: true as const, value: {} })),
			create: localCreate,
		};

		const lostReply = await callNamespaceCandidates(
			[
				{ service: peerService, isPeer: true },
				{ service: localService, isPeer: false },
			],
			"write",
			(service) => service.create("demo")
		);
		expect(lostReply).toEqual({ ok: false, reason: "write-failed" });
		expect(peerSummary).toHaveBeenCalledTimes(1);
		expect(peerCreate).toHaveBeenCalledTimes(1);
		expect(localCreate).not.toHaveBeenCalled();

		// When the peer is unreachable at probe time, the write safely falls back
		// to local storage without ever calling the dead peer's mutation.
		const deadSummary = vi.fn(async () => {
			throw new Error("ECONNREFUSED");
		});
		const deadCreate = vi.fn(async (_name: string) => {
			throw new Error("should not be called");
		});
		const deadPeer = {
			summary: deadSummary,
			create: deadCreate,
		};

		const fallbackResult = await callNamespaceCandidates(
			[
				{ service: deadPeer, isPeer: true },
				{ service: localService, isPeer: false },
			],
			"write",
			(service) => service.create("demo")
		);
		expect(fallbackResult).toEqual({
			ok: true,
			outcome: { ok: true, value: { id: "local-id" } },
		});
		expect(deadSummary).toHaveBeenCalledTimes(1);
		expect(deadCreate).not.toHaveBeenCalled();
		expect(localCreate).toHaveBeenCalledTimes(1);
	});

	test("shared storage without `unsafeLocalExplorer` starts no unbound Artifacts namespaces", async ({
		expect,
	}) => {
		const persist = await useTmp();
		const isolated = await useTmp();
		const mf = new Miniflare({
			inspectorPort: 0,
			cf: false,
			unsafeLocalExplorer: false,
			unsafeEnableSharedStorage: true,
			resourcePersistencePath: persist,
			isolatedResourcePersistencePath: isolated,
			unsafeDevRegistryPath: await useTmp(),
			workers: [
				{
					config: {
						name: "shared-no-explorer",
						compatibilityDate: "2026-09-03",
						manifest: singleModuleManifest(
							`export default { fetch() { return new Response("ok"); } }`
						),
					},
				},
			],
		});
		await mf.ready;
		useDispose(mf);
		expect(existsSync(path.join(persist, "artifacts"))).toBe(false);
	});

	test("an explorer without Artifacts state starts no namespaces", async ({
		expect,
	}) => {
		const mf = createUnboundStorageExplorer();
		useDispose(mf);
		const namespaces = await expectValidResponse(
			await api(mf, ""),
			zArtifactsNamespacesListResponse,
			expect
		);
		expect(namespaces.result).toEqual([]);
	});
});
