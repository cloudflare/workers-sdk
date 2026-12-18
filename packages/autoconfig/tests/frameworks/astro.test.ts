import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as cliCommand from "@cloudflare/cli-shared-helpers/command";
import * as cliPackages from "@cloudflare/cli-shared-helpers/packages";
import { NpmPackageManager } from "@cloudflare/workers-utils";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, it, vi } from "vitest";
import { AutoConfigFrameworkConfigurationError } from "../../src/errors";
import { Astro } from "../../src/frameworks/astro";
import { createMockContext } from "../helpers/mock-context";

const context = createMockContext();

function createFramework(version: string): Astro {
	const framework = new Astro({ id: "astro", name: "Astro" });
	vi.spyOn(framework, "frameworkVersion", "get").mockReturnValue(version);
	return framework;
}

function getOptions(
	projectPath: string,
	{
		target = "cf",
		dryRun = false,
	}: { target?: "cf" | "wrangler"; dryRun?: boolean } = {}
) {
	return {
		target,
		projectPath,
		workerName: "my-astro-app",
		outputDir: "dist",
		dryRun,
		packageManager: NpmPackageManager,
		isWorkspaceRoot: false,
		context,
	};
}

describe("Astro framework", () => {
	runInTempDir();

	beforeEach(() => {
		vi.spyOn(cliCommand, "runCommand").mockImplementation(async () => "");
		vi.spyOn(cliPackages, "installPackages").mockImplementation(async () => {});
	});

	it.for(["7.3.5", "7.0.0-beta.2"])(
		"updates Astro %s before configuring it for cf",
		async (version, { expect }) => {
			const projectPath = process.cwd();

			const result = await createFramework(version).configure(
				getOptions(projectPath)
			);

			expect(cliPackages.installPackages).toHaveBeenCalledWith(
				"npm",
				["astro@^7.5.1"],
				expect.objectContaining({ cwd: projectPath })
			);
			expect(cliCommand.runCommand).toHaveBeenCalledWith(
				["npx", "astro", "add", "cloudflare", "-y"],
				expect.objectContaining({ cwd: projectPath })
			);
			expect(existsSync(join(projectPath, "public", ".assetsignore"))).toBe(
				false
			);
			expect(result).toEqual({
				buildTool: "vite",
				workerConfig: null,
				createsCloudflareConfig: true,
			});
		}
	);

	it("keeps Astro 7.5.1 when configuring it for cf", async ({ expect }) => {
		await createFramework("7.5.1").configure(getOptions(process.cwd()));

		expect(cliPackages.installPackages).not.toHaveBeenCalled();
		expect(cliCommand.runCommand).toHaveBeenCalledWith(
			["npx", "astro", "add", "cloudflare", "-y"],
			expect.anything()
		);
	});

	it("installs nothing in a dry run for cf", async ({ expect }) => {
		const result = await createFramework("7.3.5").configure(
			getOptions(process.cwd(), { dryRun: true })
		);

		expect(cliPackages.installPackages).not.toHaveBeenCalled();
		expect(cliCommand.runCommand).not.toHaveBeenCalled();
		expect(result).toEqual({
			buildTool: "vite",
			workerConfig: null,
			createsCloudflareConfig: true,
		});
	});

	it("configures Astro 6 or later for Wrangler with `astro add cloudflare`", async ({
		expect,
	}) => {
		const projectPath = process.cwd();
		mkdirSync(join(projectPath, "public"));

		const result = await createFramework("6.0.0").configure(
			getOptions(projectPath, { target: "wrangler" })
		);

		expect(cliCommand.runCommand).toHaveBeenCalledWith(
			["npx", "astro", "add", "cloudflare", "-y"],
			expect.anything()
		);
		expect(cliPackages.installPackages).not.toHaveBeenCalled();
		expect(existsSync(join(projectPath, "public", ".assetsignore"))).toBe(true);
		expect(result).toEqual({ workerConfig: null });
	});

	it("keeps the Wrangler configuration for Astro 5", async ({ expect }) => {
		const result = await createFramework("5.0.0").configure(
			getOptions(process.cwd(), { target: "wrangler", dryRun: true })
		);

		expect(result).toEqual({
			buildTool: "wrangler",
			workerConfig: {
				entrypoint: "dist/_worker.js/index.js",
				compatibilityFlags: ["global_fetch_strictly_public"],
				env: { ASSETS: { type: "assets" } },
			},
			buildConfig: { assetsDirectory: "dist" },
		});
	});

	it("requires Astro 7 before configuring for cf", async ({ expect }) => {
		const projectPath = process.cwd();
		const configuration = createFramework("6.0.0").configure(
			getOptions(projectPath)
		);

		await expect(configuration).rejects.toThrow(
			AutoConfigFrameworkConfigurationError
		);
		await expect(configuration).rejects.toThrow(
			'cf only supports Astro 7 or later, but this project uses Astro "6.0.0". Please update Astro and try again, or continue using Wrangler if you are not ready to upgrade.'
		);
		expect(cliPackages.installPackages).not.toHaveBeenCalled();
	});
});

describe("Astro.findStaticSite()", () => {
	runInTempDir();
	const cf = {
		target: "cf",
		packageJson: undefined,
		configured: false,
	} as const;

	it.for([
		{
			file: "astro.config.mjs",
			config:
				'import { defineConfig } from "astro/config";\n\nexport default defineConfig({});',
			expected: undefined,
		},
		{
			file: "astro.config.mjs",
			config:
				'export default defineConfig({ site: "https://example.com", output: "static", integrations: [mdx()] });',
			expected: {},
		},
		{
			file: "astro.config.ts",
			config: 'export default { output: "static" } satisfies AstroUserConfig;',
			expected: {},
		},
		{
			file: "astro.config.mjs",
			config: 'export default defineConfig({ "output": "static" });',
			expected: {},
		},
		{
			file: "astro.config.mjs",
			config:
				'export default defineConfig({ "output": "static", "adapter": cloudflare() });',
			expected: undefined,
		},
		{
			file: "astro.config.mjs",
			config:
				'import cloudflare from "@astrojs/cloudflare";\n\nexport default defineConfig({ output: "static", adapter: cloudflare() });',
			expected: undefined,
		},
		{
			file: "astro.config.mjs",
			config: 'export default defineConfig({ output: "server" });',
			expected: undefined,
		},
		{
			file: "astro.config.mjs",
			config:
				'const base = {};\n\nexport default defineConfig({ output: "static", ...base });',
			expected: undefined,
		},
		{
			file: "astro.config.mjs",
			config: "const config = {};\n\nexport default config;",
			expected: undefined,
		},
		{
			file: "astro.config.mjs",
			config:
				'export default defineConfig({ output: "static", outDir: "build" });',
			expected: { outputDir: "build" },
		},
		{
			file: "astro.config.mjs",
			config:
				'export default defineConfig({ output: "static", outDir: "first", outDir: "second" });',
			expected: { outputDir: "second" },
		},
		{
			file: "astro.config.mjs",
			config:
				'export default mergeConfig({ output: "static" }, { output: "server" });',
			expected: undefined,
		},
		{
			file: "astro.config.mjs",
			config:
				'export default defineConfig({ "output": "static", "outDir": "./dist/" });',
			expected: { outputDir: "dist" },
		},
		{
			file: "astro.config.mjs",
			config:
				'export default defineConfig({ output: "static", outDir: "../out" });',
			expected: undefined,
		},
		{
			file: "astro.config.mjs",
			config:
				'export default defineConfig({ output: "static", root: "./site" });',
			expected: undefined,
		},
	])(
		"reads the static site for $config",
		({ file, config, expected }, { expect }) => {
			writeFileSync(file, config);

			expect(
				new Astro({ id: "astro", name: "Astro" }).findStaticSite(
					process.cwd(),
					cf
				)
			).toEqual(expected);
		}
	);

	it("refuses a project with more than one config file, since Astro reads only one", ({
		expect,
	}) => {
		writeFileSync(
			"astro.config.mjs",
			'export default defineConfig({ output: "static" });'
		);
		writeFileSync(
			"astro.config.ts",
			'export default defineConfig({ output: "server" });'
		);

		expect(() =>
			new Astro({ id: "astro", name: "Astro" }).findStaticSite(
				process.cwd(),
				cf
			)
		).toThrow(
			"cf can't determine which Astro config to migrate: `astro.config.mjs`, `astro.config.ts`."
		);
	});

	it("doesn't read the config on Wrangler, so more than one config file isn't refused there", ({
		expect,
	}) => {
		writeFileSync(
			"astro.config.mjs",
			'export default defineConfig({ output: "static" });'
		);
		writeFileSync(
			"astro.config.ts",
			'export default defineConfig({ output: "server" });'
		);

		expect(
			new Astro({ id: "astro", name: "Astro" }).findStaticSite(process.cwd(), {
				...cf,
				target: "wrangler",
			})
		).toBeUndefined();
	});

	it("reports no static site without a config file, since Astro can be given one elsewhere", ({
		expect,
	}) => {
		expect(
			new Astro({ id: "astro", name: "Astro" }).findStaticSite(
				process.cwd(),
				cf
			)
		).toBeUndefined();
	});
});
