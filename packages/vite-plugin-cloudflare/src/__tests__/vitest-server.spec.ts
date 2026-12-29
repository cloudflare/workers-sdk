import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { promisify } from "node:util";
import { removeDirSync } from "@cloudflare/workers-utils";
import { onTestFinished, test } from "vitest";
import { createVitest } from "vitest/node";

const FIXTURES_ROOT = path.resolve(__dirname, "fixtures", "vitest-server");

function createProject(testOptions = "") {
	fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
	const root = fs.realpathSync(
		fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-"))
	);
	onTestFinished(() => removeDirSync(root));
	const files = {
		"vite.config.ts": `
			import { cloudflare } from "@cloudflare/vite-plugin";
			import { defineConfig } from "vite";
			export default defineConfig({
				plugins: [cloudflare({ inspectorPort: false, persistState: false })],
				${testOptions}
			});`,
		"cloudflare.config.ts": `
			import { defineConfig } from "@cloudflare/config";
			export default defineConfig({
				worker: {
					name: "worker",
					entrypoint: "./index.ts",
					compatibilityDate: "2024-12-30",
				},
			});`,
		"node_modules/dependency/package.json": `{ "name": "dependency", "version": "1.0.0" }`,
		"node_modules/dependency/index.js": `module.exports = "dependency";`,
		"index.ts": `
			import dependency from "dependency";
			export default { fetch: () => new Response(dependency) };`,
		"add.spec.ts": `
			import { expect, test } from "vitest";
			test("adds", () => expect(1 + 1).toBe(2));`,
	};
	for (const [name, content] of Object.entries(files)) {
		const file = path.join(root, name);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, content);
	}
	return root;
}

// Reference: https://github.com/cloudflare/workers-sdk/issues/14869
test("runs Vitest in a project whose Worker imports a CommonJS module", async ({
	expect,
}) => {
	const root = createProject();
	const vitestCli = path.join(
		path.dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
		"vitest.mjs"
	);
	const { stdout } = await promisify(execFile)(
		process.execPath,
		[vitestCli, "run"],
		{ cwd: root, env: { ...process.env, NO_COLOR: "1" } }
	);

	expect(stdout).toMatch(/Tests\s+1 passed/);
});

test.for([true, false])(
	"only keeps sensitive files private on Vitest's own servers (`sharedViteServer: %s`)",
	async (sharedViteServer, { expect }) => {
		const root = createProject(
			`test: {
				projects: [{ extends: true, test: { name: "inline" } }],
				sharedViteServer: ${sharedViteServer},
			},`
		);
		const vitest = await createVitest({ root, watch: false });
		onTestFinished(() => vitest.close());

		const servers = new Set([
			vitest.vite,
			...vitest.projects.map((project) => project.vite),
		]);
		expect(servers.size).toBe(sharedViteServer ? 1 : 2);

		for (const { config } of servers) {
			expect(
				config.plugins
					.map((plugin) => plugin.name)
					.filter((name) => name.startsWith("vite-plugin-cloudflare"))
			).toEqual(["vite-plugin-cloudflare:denied-files"]);
			expect(config.server.fs.deny).toContain(".dev.vars");
		}
	}
);
