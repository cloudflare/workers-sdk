import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
	getWorkerAssetsDir,
	getWorkerBundleDir,
} from "@cloudflare/build-output-utils";
import { cloudflare } from "@cloudflare/vite-plugin";
import { resolveConfig } from "vite";
import { test } from "vitest";

const fixturesPath = fileURLToPath(new URL("./fixtures", import.meta.url));

test("puts the Build Output directories in the resolved config that other plugins read", async ({
	expect,
}) => {
	let clientOutDir: string | undefined;
	let workerOutDir: string | undefined;

	await resolveConfig(
		{
			root: fixturesPath,
			logLevel: "silent",
			plugins: [
				{
					// Frameworks such as Nuxt read the output directories here
					name: "read-out-dirs",
					configResolved(config) {
						clientOutDir = config.environments.client?.build.outDir;
						workerOutDir = config.environments.ssr?.build.outDir;
					},
				},
				cloudflare({ inspectorPort: false, persistState: false }),
			],
		},
		"serve"
	);

	expect(clientOutDir).toBe(getWorkerAssetsDir(fixturesPath));
	expect(workerOutDir).toBe(getWorkerBundleDir(fixturesPath));
});

test("overrides user directories and nests child environments in their parent's", async ({
	expect,
}) => {
	const config = await resolveConfig(
		{
			root: fixturesPath,
			logLevel: "silent",
			build: { outDir: "custom" },
			environments: { client: { build: { outDir: "custom-client" } } },
			plugins: [
				cloudflare({
					inspectorPort: false,
					persistState: false,
					viteEnvironment: { childEnvironments: ["child"] },
				}),
			],
		},
		"serve"
	);

	expect(config.environments.client?.build.outDir).toBe(
		getWorkerAssetsDir(fixturesPath)
	);
	expect(config.environments.ssr?.build.outDir).toBe(
		getWorkerBundleDir(fixturesPath)
	);
	expect(config.environments.child?.build.outDir).toBe(
		path.join(getWorkerBundleDir(fixturesPath), "child")
	);
});

test("places Build Output directories under a custom buildOutputRoot", async ({
	expect,
}) => {
	const relativeOutputRoot = path.resolve(fixturesPath, "out/target-a");
	const relativeConfig = await resolveConfig(
		{
			root: fixturesPath,
			logLevel: "silent",
			build: { outDir: "custom" },
			plugins: [
				cloudflare({
					buildOutputRoot: "out/target-a",
					inspectorPort: false,
					persistState: false,
					viteEnvironment: { childEnvironments: ["child"] },
				}),
			],
		},
		"serve"
	);

	expect(relativeConfig.environments.client?.build.outDir).toBe(
		getWorkerAssetsDir(relativeOutputRoot)
	);
	expect(relativeConfig.environments.client?.build.emptyOutDir).toBeNull();
	expect(relativeConfig.environments.ssr?.build.outDir).toBe(
		getWorkerBundleDir(relativeOutputRoot)
	);
	expect(relativeConfig.environments.ssr?.build.emptyOutDir).toBeNull();
	expect(relativeConfig.environments.child?.build.outDir).toBe(
		path.join(getWorkerBundleDir(relativeOutputRoot), "child")
	);

	const absoluteOutputRoot = path.resolve(fixturesPath, "../outside-out");
	const absoluteConfig = await resolveConfig(
		{
			root: fixturesPath,
			logLevel: "silent",
			plugins: [
				cloudflare({
					buildOutputRoot: absoluteOutputRoot,
					inspectorPort: false,
					persistState: false,
				}),
			],
		},
		"serve"
	);

	expect(absoluteConfig.environments.client?.build.outDir).toBe(
		getWorkerAssetsDir(absoluteOutputRoot)
	);
	expect(absoluteConfig.environments.client?.build.emptyOutDir).toBe(false);
	expect(absoluteConfig.environments.ssr?.build.outDir).toBe(
		getWorkerBundleDir(absoluteOutputRoot)
	);
	expect(absoluteConfig.environments.ssr?.build.emptyOutDir).toBe(false);

	const explicitEmptyOutDirConfig = await resolveConfig(
		{
			root: fixturesPath,
			logLevel: "silent",
			build: { emptyOutDir: true },
			plugins: [
				cloudflare({
					buildOutputRoot: absoluteOutputRoot,
					inspectorPort: false,
					persistState: false,
				}),
			],
		},
		"serve"
	);

	expect(explicitEmptyOutDirConfig.environments.client?.build.emptyOutDir).toBe(
		true
	);
	expect(explicitEmptyOutDirConfig.environments.ssr?.build.emptyOutDir).toBe(
		true
	);
});
