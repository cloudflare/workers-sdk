import { spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { test } from "vitest";

const pluginUrl = new URL("../../dist/index.mjs", import.meta.url).href;
const viteUrl = import.meta.resolve("vite");

runInTempDir();

// On Windows, `child.kill("SIGINT")` terminates the process without running signal handlers
test.skipIf(process.platform === "win32")(
	"removes the isolated storage directory of `experimental.sharedPreviewStorage` on Ctrl+C",
	async ({ expect }) => {
		await seed({
			"package.json": JSON.stringify({ type: "module" }),
			"cloudflare.config.ts": `
				export default {
					worker: {
						name: "shared-preview-storage-sigint",
						entrypoint: "./index.js",
						compatibilityDate: "2026-04-01",
					},
				};
			`,
			"index.js": 'export default { fetch: () => new Response("ok") };',
			"vite.config.mjs": `
			import { cloudflare } from ${JSON.stringify(pluginUrl)};
			export default {
				logLevel: "silent",
				plugins: [cloudflare({
					inspectorPort: false,
					remoteBindings: false,
					experimental: { sharedPreviewStorage: true },
				})],
			};
		`,
		});
		// Point `os.tmpdir()` here so only this server's directories are counted
		const tmpPath = path.join(process.cwd(), "tmp");
		await fs.mkdir(tmpPath);
		const listIsolatedPaths = async () =>
			(await fs.readdir(tmpPath)).filter((name) =>
				name.startsWith("vite-plugin-cloudflare-")
			);

		const child = spawn(
			process.execPath,
			[
				"--input-type=module",
				"--eval",
				`
				import { createBuilder, preview } from ${JSON.stringify(viteUrl)};
				const builder = await createBuilder();
				await builder.buildApp();
				await preview({ preview: { port: 0 } });
				console.log("ready");
			`,
			],
			{
				env: {
					...process.env,
					TMPDIR: tmpPath,
					TEMP: tmpPath,
					TMP: tmpPath,
					WRANGLER_SEND_METRICS: "false",
				},
				stdio: ["ignore", "pipe", "inherit"],
			}
		);
		const exited = once(child, "exit");
		try {
			// Fail straight away if the process exits before the server is ready
			const output = await Promise.race([
				once(child.stdout, "data").then(String),
				exited.then(([code]) => `exited with code ${code}`),
			]);
			expect(output).toContain("ready");
			expect(await listIsolatedPaths()).toHaveLength(1);
		} finally {
			child.kill("SIGINT");
			await exited;
		}

		expect(await listIsolatedPaths()).toHaveLength(0);
	},
	30_000
);
