import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { removeDirSync } from "@cloudflare/workers-utils";
import { afterEach, describe, test } from "vitest";

const execFileAsync = promisify(execFile);

const FIXTURES_ROOT = path.resolve(__dirname, "fixtures", "config-dependencies");

/**
 * Starts the app's dev server and prints the entry Worker's response.
 *
 * It runs in its own process because the plugin loads `cloudflare.config.ts`
 * with Node's module hooks, which Vitest's module runner bypasses: in this
 * process the config file's dependencies would not be tracked, and so not
 * denied.
 */
const START_DEV_SERVER = `
import { cloudflare } from "@cloudflare/vite-plugin";
import { createServer } from "vite";

const server = await createServer({
	root: import.meta.dirname,
	logLevel: "silent",
	plugins: [cloudflare({ inspectorPort: false, persistState: false })],
});
await server.listen(0);
const url = server.resolvedUrls.local[0];
const response = await fetch(url);
process.stdout.write(await response.text());
await server.close();
`;

describe("modules imported by cloudflare.config.ts", () => {
	const roots: string[] = [];

	afterEach(() => {
		for (const root of roots.splice(0)) {
			removeDirSync(root);
		}
	});

	/** An app whose config file and entry Worker both import `src/shared.ts`. */
	function createApp() {
		fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
		const root = fs.realpathSync(
			fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-"))
		);
		roots.push(root);
		fs.mkdirSync(path.join(root, "src"));
		fs.writeFileSync(
			path.join(root, "src", "shared.ts"),
			`export const APP_SLUG = "acme";\n`
		);
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			[
				`import { defineConfig } from "@cloudflare/config";`,
				`import { APP_SLUG } from "./src/shared.ts";`,
				"",
				"export default defineConfig({",
				"  worker: {",
				"    name: `${APP_SLUG}-worker`,",
				"    entrypoint: './src/index.ts',",
				"    compatibilityDate: '2024-12-30',",
				"  },",
				"});",
			].join("\n")
		);
		fs.writeFileSync(
			path.join(root, "src", "index.ts"),
			[
				`import { APP_SLUG } from "./shared.ts";`,
				"",
				"export default {",
				"  fetch() {",
				"    return new Response(APP_SLUG);",
				"  },",
				"};",
			].join("\n")
		);
		fs.writeFileSync(path.join(root, "start-dev-server.mjs"), START_DEV_SERVER);

		return root;
	}

	// Reference: https://github.com/cloudflare/workers-sdk/issues/17628
	test("the Worker loads a module that the config file also imports", async ({
		expect,
	}) => {
		const root = createApp();

		const { stdout } = await execFileAsync(
			process.execPath,
			["start-dev-server.mjs"],
			{ cwd: root, timeout: 30_000 }
		);

		expect(stdout).toBe("acme");
	});
});
