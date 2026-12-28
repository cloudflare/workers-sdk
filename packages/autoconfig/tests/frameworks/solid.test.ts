import { readFileSync } from "node:fs";
import * as cliPackages from "@cloudflare/cli-shared-helpers/packages";
import { NpmPackageManager } from "@cloudflare/workers-utils";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { dedent } from "ts-dedent";
import { beforeEach, describe, it, vi } from "vitest";
import { SolidJs, usesSolidStartModeServer } from "../../src/frameworks/solid";
import { installCloudflareVitePlugin } from "../../src/frameworks/utils/vite-plugin";
import { createMockContext } from "../helpers/mock-context";

vi.mock("../../src/frameworks/utils/vite-plugin", () => ({
	installCloudflareVitePlugin: vi.fn(),
}));

/**
 * Seeds a Solid project with the given Vite config.
 *
 * @param viteConfig The contents of `vite.config.ts`
 * @param pluginVersion The installed `@solidjs/vite-plugin` version
 */
async function seedSolidProject(viteConfig: string, pluginVersion = "3.0.1") {
	await seed({
		"package.json": JSON.stringify({
			type: "module",
			dependencies: { "solid-js": "^2.0.0" },
			devDependencies: { "@solidjs/vite-plugin": "^3.0.0", vite: "^8.0.0" },
		}),
		"node_modules/@solidjs/vite-plugin/package.json": JSON.stringify({
			name: "@solidjs/vite-plugin",
			version: pluginVersion,
		}),
		"vite.config.ts": viteConfig,
	});
}

const FULLSTACK_VITE_CONFIG = dedent`
	import { fileRoutes } from "filesystem-routing/vite";
	import { defineConfig } from "vitest/config";
	import solid from "@solidjs/vite-plugin";

	export default defineConfig({
		plugins: [
			solid({
				start: { middleware: "./src/middleware.ts", nodeServer: true },
				ssr: true,
				serverFunctions: { serverSetup: "./src/server-config.ts" },
				extensions: [".jsx", ".tsx"],
			}),
			fileRoutes({ httpMethods: true, types: true }),
		],
	});
`;

function configure(options: { main?: string } = {}) {
	return new SolidJs({ id: "solid-js", name: "SolidJS" }).configure({
		target: "cf",
		projectPath: process.cwd(),
		outputDir: "dist",
		workerName: "my-solid-app",
		dryRun: false,
		packageManager: NpmPackageManager,
		isWorkspaceRoot: false,
		context: createMockContext(),
		wranglerConfig:
			options.main === undefined ? undefined : { main: options.main },
	});
}

describe("SolidJs", () => {
	runInTempDir();

	beforeEach(() => {
		vi.spyOn(cliPackages, "installPackages").mockImplementation(async () => {});
	});

	describe("usesSolidStartModeServer()", () => {
		it.for([
			["SSR start mode", "solid({ start: true, ssr: true })", true],
			[
				"client start mode with server functions",
				"solid({ start: {}, serverFunctions: true })",
				true,
			],
			["an option set from a variable", "solid({ start: true, ssr })", true],
			["client start mode", "solid({ start: true })", false],
			["SSR disabled", "solid({ start: true, ssr: false })", false],
			["start mode disabled", "solid({ start: false, ssr: true })", false],
			["SSR without start mode", "solid({ ssr: true })", false],
			["no options", "solid()", false],
		] as const)(
			"returns %s for %s",
			async ([, plugin, expected], { expect }) => {
				await seedSolidProject(dedent`
				import solid from "@solidjs/vite-plugin";
				import { defineConfig } from "vite";

				const ssr = true;
				export default defineConfig({ plugins: [${plugin}] });
			`);

				expect(usesSolidStartModeServer(process.cwd())).toBe(expected);
			}
		);

		it("ignores a call to a function that isn't the Solid plugin", async ({
			expect,
		}) => {
			await seedSolidProject(dedent`
				import solid from "vite-plugin-solid";
				import { defineConfig } from "vite";

				export default defineConfig({ plugins: [solid({ start: true, ssr: true })] });
			`);

			expect(usesSolidStartModeServer(process.cwd())).toBe(false);
		});

		it("returns false without a Vite config", async ({ expect }) => {
			await seed({ "package.json": "{}" });

			expect(usesSolidStartModeServer(process.cwd())).toBe(false);
		});
	});

	it("runs Solid 2's fullstack template on the Worker's ssr environment", async ({
		expect,
	}) => {
		await seedSolidProject(FULLSTACK_VITE_CONFIG);

		await expect(configure()).resolves.toEqual({
			buildTool: "vite",
			entrypoint: "virtual:solid-ssr-handler",
			compatibilityFlags: ["nodejs_compat"],
		});
		expect(installCloudflareVitePlugin).toHaveBeenCalled();
		const viteConfig = readFileSync("vite.config.ts", "utf8");
		expect(viteConfig).toContain(
			'import { cloudflare } from "@cloudflare/vite-plugin";'
		);
		expect(viteConfig).toMatch(
			/fileRoutes\(.*\), cloudflare\(\{\s*viteEnvironment: \{\s*name: "ssr"\s*\}\s*\}\)\]/
		);
	});

	it("keeps the entry of a Wrangler config", async ({ expect }) => {
		await seedSolidProject(FULLSTACK_VITE_CONFIG);

		await expect(configure({ main: "./src/worker.ts" })).resolves.toMatchObject(
			{ entrypoint: "./src/worker.ts" }
		);
	});

	it("rejects start mode before @solidjs/vite-plugin 3", async ({ expect }) => {
		await seedSolidProject(FULLSTACK_VITE_CONFIG, "2.9.0");

		await expect(configure()).rejects.toThrow(
			'cf can only set up Solid start mode with `@solidjs/vite-plugin` 3.0.0 or later (found "2.9.0"). Update it and try again.'
		);
		expect(installCloudflareVitePlugin).not.toHaveBeenCalled();
	});

	it("sets up a client-rendered Solid app as a Vite app", async ({
		expect,
	}) => {
		await seedSolidProject(dedent`
			import solid from "@solidjs/vite-plugin";
			import { defineConfig } from "vite";

			export default defineConfig({ plugins: [solid({ start: true })] });
		`);

		await expect(configure()).resolves.toEqual({
			buildTool: "vite",
			assets: { notFoundHandling: "single-page-application" },
		});
		expect(readFileSync("vite.config.ts", "utf8")).toContain(
			"solid({ start: true }), cloudflare()"
		);
	});
});
