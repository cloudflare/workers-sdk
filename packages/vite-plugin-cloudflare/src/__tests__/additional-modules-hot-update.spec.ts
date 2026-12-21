import assert from "node:assert";
import * as fs from "node:fs/promises";
import { cloudflare } from "@cloudflare/vite-plugin";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { createServer } from "vite";
import { afterEach, beforeEach, test, vi } from "vitest";
import type { ViteDevServer } from "vite";
import type { ExpectStatic } from "vitest";

runInTempDir();

let server: ViteDevServer | undefined;

beforeEach(async () => {
	// Vite cannot load the Worker entry from Windows 8.3 short temp paths.
	if (process.platform === "win32") {
		const root = await fs.realpath(process.cwd());
		process.chdir(root);
		vi.stubEnv("PWD", root);
	}
});

afterEach(async () => {
	await server?.close();
	server = undefined;
	vi.unstubAllEnvs();
});

/**
 * Starts a dev server for a Worker next to a root `index.html`.
 * `server.restart()` is stubbed so that a restart request can be observed
 * without the restart racing the rest of the test.
 */
async function startDevServer(workerSource: string) {
	await fs.writeFile("index.html", "<h1>Before</h1>");
	await fs.writeFile("worker.ts", workerSource);
	await fs.writeFile(
		"wrangler.jsonc",
		JSON.stringify({
			name: "worker",
			main: "./worker.ts",
			compatibility_date: "2024-12-30",
		})
	);

	server = await createServer({
		configFile: false,
		logLevel: "silent",
		plugins: [
			cloudflare({
				inspectorPort: false,
				persistState: false,
			}),
		],
	});
	await server.listen(0);
	const url = server.resolvedUrls?.local[0];
	assert(url);
	const restart = vi.spyOn(server, "restart").mockResolvedValue();

	return { server, url, restart };
}

/**
 * Edits `index.html` and waits for Vite's full reload of the client, which is
 * sent after every environment's `hotUpdate` hook has run.
 */
async function editIndexHtml(expect: ExpectStatic, devServer: ViteDevServer) {
	const send = vi.spyOn(devServer.environments.client.hot, "send");
	await fs.writeFile("index.html", "<h1>After</h1>");
	await vi.waitFor(
		() => {
			expect(send).toHaveBeenCalledWith(
				expect.objectContaining({ type: "full-reload" })
			);
		},
		{ timeout: 10_000, interval: 100 }
	);
}

test("does not restart the dev server when the client's index.html changes", async ({
	expect,
}) => {
	const { server: devServer, restart } = await startDevServer(
		`export default { fetch() { return new Response("Worker"); } };`
	);

	await editIndexHtml(expect, devServer);

	expect(restart).not.toHaveBeenCalled();
});

test("restarts the dev server when the Worker imports the changed index.html", async ({
	expect,
}) => {
	const {
		server: devServer,
		url,
		restart,
	} = await startDevServer(
		`import html from "./index.html";
		export default { fetch() { return new Response(html); } };`
	);
	const response = await fetch(new URL("/api/html", url));
	expect(await response.text()).toBe("<h1>Before</h1>");

	await editIndexHtml(expect, devServer);

	expect(restart).toHaveBeenCalled();
});

test("does not restart the dev server when the Worker imports the changed file with ?raw", async ({
	expect,
}) => {
	await fs.writeFile("one.txt", "Before");
	const { url, restart } = await startDevServer(
		`import text from "./one.txt?raw";
		export default { fetch() { return new Response(text); } };`
	);
	const endpoint = new URL("/api/text", url);
	const initialResponse = await fetch(endpoint);
	expect(await initialResponse.text()).toBe("Before");

	await fs.writeFile("one.txt", "After");
	await vi.waitFor(
		async () => {
			const response = await fetch(endpoint);
			const text = await response.text();
			expect(restart).not.toHaveBeenCalled();
			expect(text).toBe("After");
		},
		{ timeout: 10_000, interval: 100 }
	);
});

test("restarts the dev server when the Worker imports the changed Text module", async ({
	expect,
}) => {
	await fs.writeFile("one.txt", "Before");
	const { url, restart } = await startDevServer(
		`import text from "./one.txt";
		export default { fetch() { return new Response(text); } };`
	);
	const response = await fetch(new URL("/api/text", url));
	expect(await response.text()).toBe("Before");

	await fs.writeFile("one.txt", "After");
	await vi.waitFor(() => expect(restart).toHaveBeenCalled(), {
		timeout: 10_000,
		interval: 100,
	});
});
