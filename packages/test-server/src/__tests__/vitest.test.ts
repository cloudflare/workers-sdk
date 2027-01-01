import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { removeDir } from "@cloudflare/workers-utils";
import { describe, it, onTestFinished } from "vitest";
import { formatTestUsage } from "../vitest";

const run = promisify(execFile);
const vitestBin = path.join(
	path.dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
	"vitest.mjs"
);
const src = path.resolve(import.meta.dirname, "..");

/** A test file preamble: `apiServer()` creates a test server for a Worker that reads KV. */
function testFile(body: string, serverOptions = "") {
	return `import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
		import { createTestServer } from ${JSON.stringify(path.join(src, "index.ts"))};

		function apiServer() {
			return createTestServer({
				workers: [{
					miniflareConfig: {
						name: "api",
						compatibilityDate: "2026-06-01",
						manifest: {
							mainModule: "index.js",
							modules: { "index.js": { type: "esm", contents: \`
								export default {
									async fetch(request, env) {
										return new Response(await env.CACHE.get("key"));
									}
								};
							\` } },
						},
						env: { CACHE: { type: "kv", id: "cache" } },
					},
				}],
				${serverOptions}
			});
		}

		${body}`;
}

/** Reads twice, then once, with a server that is reset after each test. */
function resetTests(serverOptions = "") {
	return testFile(
		`const server = apiServer();
		beforeAll(() => server.listen());
		afterEach(() => server.reset());
		afterAll(() => server.close());

		test("reads twice", async () => {
			await server.fetch("/");
			await server.fetch("/");
		});
		test("reads once", async () => {
			expect((await server.fetch("/")).status).toBe(200);
		});`,
		serverOptions
	);
}

/**
 * Writes a project whose Vitest config uses the plugin, with the given files,
 * then runs `vitest run` in it with no extra flags.
 */
async function runProject(files: Record<string, string>) {
	const root = await mkdtemp(path.join(tmpdir(), "test-server-usage-"));
	onTestFinished(() => removeDir(root));
	await writeFile(
		path.join(root, "vitest.config.mjs"),
		`import { trackUsage } from ${JSON.stringify(path.join(src, "vitest.ts"))};
		export default { plugins: [trackUsage()], test: { include: ["*.test.mjs"] } };`
	);
	for (const [file, contents] of Object.entries(files)) {
		await mkdir(path.dirname(path.join(root, file)), { recursive: true });
		await writeFile(path.join(root, file), contents);
	}
	const { stdout } = await run(process.execPath, [vitestBin, "run"], {
		cwd: root,
		env: { ...process.env, NO_COLOR: "1", CI: "1" },
	});
	const report: unknown = JSON.parse(
		await readFile(path.join(root, ".cloudflare/test-usage.json"), "utf8")
	);
	return { stdout, report };
}

describe("trackUsage()", () => {
	it("records each test's usage in its result and writes it after the run", async ({
		expect,
	}) => {
		const { stdout, report } = await runProject({
			"reset.test.mjs": resetTests(),
			"closes.test.mjs": testFile(
				`test("closes its own server", async () => {
					const server = apiServer();
					await server.listen();
					await server.fetch("/");
					await server.close();
				});`
			),
			// The usage counted before tracking is turned off still counts
			"toggles.test.mjs": testFile(
				`test("turns tracking off and on", async () => {
					const server = apiServer();
					await server.listen();
					await server.fetch("/");
					await server.update((options) => ({ ...options, trackUsage: false }));
					await server.fetch("/");
					await server.update((options) => ({ ...options, trackUsage: true }));
					await server.fetch("/");
					await server.close();
				});`
			),
			// Concurrent tests share the server, so their usage can't be told apart
			"concurrent.test.mjs": testFile(
				`const server = apiServer();
				beforeAll(() => server.listen());
				afterAll(() => server.close());

				test.concurrent("reads at the same time", async () => {
					await server.fetch("/");
				});
				test.concurrent("reads at the same time too", async () => {
					await server.fetch("/");
				});`
			),
		});

		expect(stdout).toContain(
			[
				" ✓ reset.test.mjs > reads twice",
				"     Worker  Product  Operation  Count",
				"     api     kv       get            2",
				"                      keys_read      2",
				"             workers  requests       2",
			].join("\n")
		);
		expect(stdout).toMatch(
			/✓ reset\.test\.mjs > reads once\n.*\n {5}api {5}kv {7}get {12}1\n/
		);
		// Usage tables are headed `<file> > <test>`; Vitest's own list of
		// slow tests names them without the file.
		expect(stdout).not.toContain("concurrent.test.mjs > ");
		const once = {
			api: { "workers.requests": 1, "kv.get": 1, "kv.keys_read": 1 },
		};
		expect(report).toEqual({
			version: 1,
			tests: expect.arrayContaining([
				{
					file: "reset.test.mjs",
					name: "reads twice",
					state: "passed",
					usage: {
						api: { "workers.requests": 2, "kv.get": 2, "kv.keys_read": 2 },
					},
				},
				{
					file: "reset.test.mjs",
					name: "reads once",
					state: "passed",
					usage: once,
				},
				{
					file: "closes.test.mjs",
					name: "closes its own server",
					state: "passed",
					usage: once,
				},
				{
					file: "toggles.test.mjs",
					name: "turns tracking off and on",
					state: "passed",
					usage: {
						api: { "workers.requests": 2, "kv.get": 2, "kv.keys_read": 2 },
					},
				},
			]),
		});
		expect((report as { tests: unknown[] }).tests).toHaveLength(4);
	});

	it("leaves out servers that opt out, and replaces an earlier report", async ({
		expect,
	}) => {
		const { stdout, report } = await runProject({
			".cloudflare/test-usage.json": JSON.stringify({
				version: 1,
				tests: [{ file: "old.test.mjs", name: "old", usage: {} }],
			}),
			"reset.test.mjs": resetTests("trackUsage: false,"),
		});

		expect(stdout).not.toContain("Usage");
		expect(report).toEqual({ version: 1, tests: [] });
	});
});

describe("formatTestUsage", () => {
	it("tables each test's usage by Worker, product and operation", ({
		expect,
	}) => {
		expect(
			formatTestUsage([
				{
					file: "a.test.ts",
					name: "writes",
					state: "passed",
					usage: {
						db: { "durable_objects.sql_rows_written": 1_054 },
						api: { "workers.requests": 1, "workers.cpu_ms": 1.234 },
					},
				},
				{ file: "a.test.ts", name: "idles", state: "passed", usage: {} },
			])
		).toBe(
			[
				"",
				" Usage",
				"",
				" ✓ a.test.ts > writes",
				"     Worker  Product          Operation         Count",
				"     api     workers          cpu_ms             1.23",
				"                              requests              1",
				"     db      durable_objects  sql_rows_written  1,054",
				"",
				" ✓ a.test.ts > idles",
				"     no usage",
				"",
			].join("\n")
		);
	});
});
