import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { removeDirSync } from "@cloudflare/workers-utils";
import { afterEach, describe, test } from "vitest";

const execFileAsync = promisify(execFile);

const FIXTURES_ROOT = path.resolve(
	__dirname,
	"fixtures",
	"config-shared-modules"
);

// Runs the dev server in a plain Node.js process. Under Vitest, `cloudflare.config.ts` is imported
// through Vite's module runner rather than Node's module hooks, so its imports are not tracked.
const DEV_SERVER_SCRIPT = [
	"import { cloudflare } from '@cloudflare/vite-plugin';",
	"import { createServer } from 'vite';",
	"const server = await createServer({",
	"  root: process.cwd(),",
	"  configFile: false,",
	"  logLevel: 'error',",
	"  plugins: [cloudflare({ inspectorPort: false, persistState: false })],",
	"});",
	"try {",
	"  await server.listen(0);",
	"  const response = await fetch(server.resolvedUrls.local[0]);",
	"  console.log('BODY:' + (await response.text()));",
	"} finally {",
	"  await server.close();",
	"}",
].join("\n");

describe("modules shared by cloudflare.config.ts and the Worker", () => {
	let root: string | undefined;

	afterEach(() => {
		if (root) {
			removeDirSync(root);
			root = undefined;
		}
	});

	// Reference: https://github.com/cloudflare/workers-sdk/issues/17628
	test("the dev server serves a module that cloudflare.config.ts and the Worker both import", async ({
		expect,
	}) => {
		fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
		root = fs.realpathSync(fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-")));
		fs.mkdirSync(path.join(root, "src"));
		fs.writeFileSync(
			path.join(root, "src/branding.ts"),
			'export const APP_SLUG = "acme";'
		);
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			[
				"import { defineConfig } from '@cloudflare/config';",
				"import { APP_SLUG } from './src/branding.ts';",
				"export default defineConfig({",
				"  worker: {",
				"    name: APP_SLUG,",
				"    entrypoint: './src/server.ts',",
				"    compatibilityDate: '2024-12-30',",
				"  },",
				"});",
			].join("\n")
		);
		fs.writeFileSync(
			path.join(root, "src/server.ts"),
			[
				"import { APP_SLUG } from './branding.ts';",
				"export default { fetch: () => new Response(APP_SLUG) };",
			].join("\n")
		);
		fs.writeFileSync(path.join(root, "dev-server.mjs"), DEV_SERVER_SCRIPT);

		const { stdout } = await execFileAsync(
			process.execPath,
			["dev-server.mjs"],
			{ cwd: root }
		);

		expect(stdout).toContain("BODY:acme");
	});
});
