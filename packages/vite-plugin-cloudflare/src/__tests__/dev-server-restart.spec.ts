import assert from "node:assert";
import { once } from "node:events";
import * as fs from "node:fs/promises";
import { cloudflare } from "@cloudflare/vite-plugin";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { Miniflare } from "miniflare";
import { createServer } from "vite";
import { afterEach, describe, test, vi } from "vitest";
import { WebSocket } from "ws";

describe("requests during a dev server restart", () => {
	runInTempDir();
	afterEach(() => vi.restoreAllMocks());

	/**
	 * Starts a dev server, then restarts it. The request made by `send` reaches the old
	 * server just before the restart updates the runtime. Vite drops open connections
	 * when it closes the old server, so a plugin delays that until the request settles.
	 */
	async function sendDuringRestart<T>(
		send: (url: string) => Promise<T>,
		{ failUpdate = false } = {}
	): Promise<T> {
		await fs.writeFile(
			"cloudflare.config.ts",
			`export default {
				worker: {
					name: "restart",
					entrypoint: "./index.js",
					compatibilityDate: "2026-04-01",
					assets: { runWorkerFirst: true },
				},
			};`
		);
		await fs.writeFile(
			"index.js",
			`export default {
				fetch(request) {
					if (request.headers.get("Upgrade") !== "websocket") return new Response("ok");
					const [client, server] = Object.values(new WebSocketPair());
					server.accept();
					return new Response(null, { status: 101, webSocket: client });
				},
				scheduled() {},
			};`
		);

		let pending: Promise<T> | undefined;
		const server = await createServer({
			root: process.cwd(),
			configFile: false,
			logLevel: "silent",
			server: { watch: null },
			plugins: [
				cloudflare({
					inspectorPort: false,
					persistState: false,
					remoteBindings: false,
					types: { generate: false },
				}),
				{
					name: "settle-request-before-old-server-closes",
					async configureServer() {
						await pending?.catch(() => {});
					},
				},
			],
		});

		try {
			await server.listen(0);
			const { httpServer } = server;
			assert(httpServer);
			const url = server.resolvedUrls?.local[0];
			assert(url);
			// eslint-disable-next-line @typescript-eslint/unbound-method -- called with its instance below
			const setOptions = Miniflare.prototype.setOptions;
			vi.spyOn(Miniflare.prototype, "setOptions").mockImplementationOnce(
				async function (this: Miniflare, options) {
					const received = new Promise((resolve) => {
						httpServer.once("request", resolve).once("upgrade", resolve);
					});
					pending = send(url);
					await received;
					if (failUpdate) {
						throw new Error("Failed to update the runtime");
					}
					await setOptions.call(this, options);
				}
			);
			await server.restart();
			assert(pending, "Expected the restart to replace the runtime");
			return await pending;
		} finally {
			await server.close();
		}
	}

	async function fetchText(url: string) {
		const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
		return { status: response.status, body: await response.text() };
	}

	// https://github.com/cloudflare/workers-sdk/issues/17821
	test("answers a request to the Worker", async ({ expect }) => {
		expect(await sendDuringRestart(fetchText)).toEqual({
			status: 200,
			body: "ok",
		});
	});

	test("answers a request to a trigger handler", async ({ expect }) => {
		expect(
			await sendDuringRestart((url) =>
				fetchText(new URL("/cdn-cgi/local/scheduled", url).href)
			)
		).toMatchObject({ status: 200 });
	});

	test("accepts a WebSocket upgrade", async ({ expect }) => {
		const readyState = await sendDuringRestart(async (url) => {
			const webSocket = new WebSocket(url.replace("http", "ws"));
			await once(webSocket, "open");
			const state = webSocket.readyState;
			webSocket.terminate();
			return state;
		});
		expect(readyState).toBe(WebSocket.OPEN);
	});

	test("answers a request when the restart fails to update the runtime", async ({
		expect,
	}) => {
		expect(await sendDuringRestart(fetchText, { failUpdate: true })).toEqual({
			status: 200,
			body: "ok",
		});
	});
});
