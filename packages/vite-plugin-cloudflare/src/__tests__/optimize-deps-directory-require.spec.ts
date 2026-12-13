import * as fs from "node:fs";
import * as path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { removeDirSync } from "@cloudflare/workers-utils";
import { createServer } from "vite";
import { onTestFinished, test } from "vitest";

const FIXTURES_ROOT = path.resolve(
	__dirname,
	"fixtures",
	"optimize-deps-directory-require"
);

function createRoot() {
	fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
	const root = fs.realpathSync(
		fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-"))
	);
	onTestFinished(() => removeDirSync(root));
	return root;
}

function writeFiles(root: string, files: Record<string, string>) {
	for (const [file, contents] of Object.entries(files)) {
		const filePath = path.join(root, file);
		fs.mkdirSync(path.dirname(filePath), { recursive: true });
		fs.writeFileSync(filePath, contents);
	}
}

/**
 * Regression test for #17614: dependency pre-bundling must resolve a
 * `require()` of a package directory that has no `index.*` file through the
 * `main` field of the directory's `package.json`, as a Worker build does.
 *
 * The package mirrors `superagent`, whose `lib/node/agent.js` calls
 * `require('../..')` to reach the package root, whose `package.json` has
 * `"main": "./lib/node/index.js"` and which has no `index.js`.
 */
test("pre-bundles a dependency that requires a package directory with no index file", async ({
	expect,
}) => {
	const root = createRoot();

	writeFiles(root, {
		"src/index.ts": [
			"import dirpkg from 'dirpkg';",
			"export default { fetch: () => new Response(typeof dirpkg.agent) };",
			"",
		].join("\n"),
		"node_modules/dirpkg/package.json": JSON.stringify({
			name: "dirpkg",
			version: "1.0.0",
			main: "./lib/node/index.js",
		}),
		"node_modules/dirpkg/lib/node/index.js": [
			"const Agent = require('./agent');",
			"function request() {}",
			"request.agent = () => new Agent();",
			"module.exports = request;",
			"",
		].join("\n"),
		"node_modules/dirpkg/lib/node/agent.js": [
			"// Resolves to the package root, which has no `index.js`.",
			"const request = require('../..');",
			"module.exports = function Agent() { this.request = request; };",
			"",
		].join("\n"),
	});

	const server = await createServer({
		root,
		configFile: false,
		logLevel: "silent",
		// Dependencies are only pre-bundled the first time they are seen
		optimizeDeps: { force: true },
		plugins: [
			cloudflare({
				persistState: false,
				remoteBindings: false,
				inspectorPort: false,
				config: (loadedConfig) => ({
					...loadedConfig,
					worker: {
						...loadedConfig.worker,
						name: "optimize-deps-directory-require",
						entrypoint: "./src/index.ts",
					},
				}),
			}),
		],
	});
	onTestFinished(() => server.close());

	await server.listen(0);
	const url = server.resolvedUrls?.local[0];
	expect(url).toBeDefined();

	const response = await fetch(url as string);
	expect(await response.text()).toBe("function");
});
