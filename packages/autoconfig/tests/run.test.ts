import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import * as cliCommand from "@cloudflare/cli-shared-helpers/command";
import * as cliPackages from "@cloudflare/cli-shared-helpers/packages";
import {
	CloudflareConfigSchema,
	loadConfig,
	convertToWranglerConfig,
	loadAndParseConfig,
} from "@cloudflare/config";
import {
	NpmPackageManager,
	PnpmPackageManager,
} from "@cloudflare/workers-utils";
import {
	mockConsoleMethods,
	runInTempDir,
	seed,
} from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, it, vi } from "vitest";
import { getDetailsForAutoConfig } from "../src/details";
import { getFrameworkClassInstance } from "../src/frameworks";
import { Framework } from "../src/frameworks/framework-class";
import { Static } from "../src/frameworks/static";
import { Vite } from "../src/frameworks/vite";
import { runAutoConfig } from "../src/run";
import { readWranglerConfig } from "../src/wrangler-config/read";
import { createMockContext } from "./helpers/mock-context";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "../src/frameworks/framework-class";

class ExternalWorkerConfigFramework extends Framework {
	configure(): ConfigurationResults {
		return {
			buildTool: "wrangler",
			createsWorkerConfig: true,
			assets: { directory: "dist" },
		};
	}
}

class ViteBuildToolFramework extends Framework {
	configure(): ConfigurationResults {
		return {
			buildTool: "vite",
			entrypoint: "src/index.ts",
		};
	}
}

class OwnAssetsDirectoryFramework extends Framework {
	configure(): ConfigurationResults {
		return {
			buildTool: "wrangler",
			entrypoint: "./.output/server/index.mjs",
			assets: { directory: "./.output/public/" },
		};
	}
}

/** A framework whose setup sets the Worker's entrypoint to its own server entry */
class ServerEntryFramework extends Framework {
	configure(): ConfigurationResults {
		return {
			buildTool: "vite",
			entrypoint: "#server-entry",
		};
	}
}

/** A framework whose setup leaves a manual step in a migrated Wrangler config */
class FollowUpFramework extends Framework {
	configure(): ConfigurationResults {
		return {
			buildTool: "vite",
			followUps: [
				{
					blocking: true,
					code: "custom-entrypoint",
					message: "Point this Worker at the framework's server entry.",
					sourcePath: "main",
				},
			],
		};
	}
}

/** A framework, not a static site, whose setup builds the project with its own command */
class BuildCommandOverrideFramework extends Framework {
	configure({ outputDir }: ConfigurationOptions): ConfigurationResults {
		return {
			assets: { directory: outputDir },
			buildCommandOverride: "npx framework build",
		};
	}
}

describe("runAutoConfig()", () => {
	runInTempDir();
	const std = mockConsoleMethods();

	beforeEach(() => {
		vi.spyOn(cliPackages, "installPackages").mockResolvedValue();
		vi.spyOn(cliPackages, "installWrangler").mockResolvedValue();
	});

	it("creates loadable configs without changing CommonJS scripts in an existing package", async ({
		expect,
	}) => {
		await seed({
			"index.html": "static site",
			".env": "SECRET=secret",
			"package.json": JSON.stringify({ name: "static-site" }),
			"legacy.js":
				'module.exports = require("node:path").basename(__filename);',
		});
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({
			projectPath: process.cwd(),
			outputDir: ".",
			context,
		});

		await runAutoConfig(details, {
			context,
			skipConfirmations: true,
			enableTargetCliInstallation: false,
			runBuild: false,
		});

		await expect(
			loadAndParseConfig(join(process.cwd(), "cloudflare.config.ts"), {
				isPreview: false,
				mode: undefined,
			})
		).resolves.toHaveProperty("config");
		expect(existsSync("wrangler.config.ts")).toBe(false);
		const requireFromProject = createRequire(
			join(process.cwd(), "package.json")
		);
		expect(requireFromProject("./package.json")).not.toHaveProperty("type");
		expect(requireFromProject("./legacy.js")).toBe("legacy.js");
		expect(cliPackages.installPackages).toHaveBeenCalledWith(
			"npm",
			["typescript"],
			expect.objectContaining({ cwd: process.cwd() })
		);
		expect(existsSync("node_modules/cf")).toBe(false);
		expect(readFileSync(".assetsignore", "utf8")).toContain(".env*");
	});

	it.for([
		{ installTool: true, runBuild: true },
		{ installTool: false, runBuild: true },
		{ installTool: false, runBuild: false },
	])(
		"checks installed tools after setup only when building (installTool=$installTool, runBuild=$runBuild)",
		async ({ installTool, runBuild }, { expect }) => {
			await seed({
				"package.json": JSON.stringify({
					name: "vite-app",
					devDependencies: { vite: "8.1.0", "@cloudflare/vite-plugin": "beta" },
				}),
				"vite.config.ts": "export default { plugins: [] };",
				"node_modules/@cloudflare/vite-plugin/package.json": JSON.stringify({
					version: "2.0.0",
				}),
				"node_modules/vite/package.json": JSON.stringify({
					name: "vite",
					version: "8.1.0",
					bin: { vite: "cli.js" },
				}),
			});
			vi.spyOn(Vite.prototype, "configure").mockImplementation(
				async ({ dryRun }) => {
					if (!dryRun && installTool) {
						await seed({ "node_modules/vite/cli.js": "" });
					}
					return { buildTool: "vite" };
				}
			);
			const context = createMockContext();
			const details = await getDetailsForAutoConfig({ context });
			expect(details.commandError?.code).toBe("vite-tool-not-installed");
			const setup = runAutoConfig(details, {
				context,
				skipConfirmations: true,
				enableTargetCliInstallation: false,
				runBuild,
			});
			if (runBuild && !installTool) {
				await expect(setup).rejects.toThrow(
					"project's vite executable could not be found"
				);
			} else {
				await expect(setup).resolves.toMatchObject({
					buildCommand: "vite build",
				});
			}
			expect(context.runCommand).toHaveBeenCalledTimes(
				runBuild && installTool ? 1 : 0
			);
		}
	);

	it("updates the application manifest, not its enclosing workspace", async ({
		expect,
	}) => {
		const rootManifest = JSON.stringify({
			name: "workspace-root",
			packageManager: "pnpm@10.0.0",
		});
		await seed({
			"package.json": rootManifest,
			"pnpm-workspace.yaml": "packages: ['packages/*']\n",
			"pnpm-lock.yaml": "",
			"packages/app/package.json": JSON.stringify({ name: "static-app" }),
			"packages/app/public/index.html": "<h1>Application</h1>",
		});
		const context = createMockContext();
		const projectPath = join(process.cwd(), "packages/app");
		const details = await getDetailsForAutoConfig({ projectPath, context });
		expect(details.packageManager.type).toBe("pnpm");

		await runAutoConfig(details, {
			context,
			skipConfirmations: true,
			enableTargetCliInstallation: false,
			runBuild: false,
		});

		expect(readFileSync("package.json", "utf8")).toBe(rootManifest);
		expect(cliPackages.installPackages).toHaveBeenCalledWith(
			"pnpm",
			["typescript"],
			{
				cwd: projectPath,
				dev: true,
				isWorkspaceRoot: false,
			}
		);
		expect(cliPackages.installWrangler).not.toHaveBeenCalled();
		expect(
			JSON.parse(readFileSync(join(projectPath, "package.json"), "utf8"))
		).toMatchObject({
			name: "static-app",
			scripts: { deploy: "cf deploy public" },
		});
		expect(existsSync("cloudflare.config.ts")).toBe(false);
		expect(existsSync(join(projectPath, "cloudflare.config.ts"))).toBe(true);
	});

	it("asks before creating and installing tooling for a bare static site", async ({
		expect,
	}) => {
		await seed({
			".git/HEAD": "ref: refs/heads/main\n",
			"site/index.html": "<h1>Hello World</h1>",
		});
		const context = createMockContext();
		const projectPath = join(process.cwd(), "site");
		const packageJsonPath = join(projectPath, "package.json");
		vi.mocked(context.dialogs.confirm)
			.mockResolvedValueOnce(false)
			.mockResolvedValueOnce(true)
			.mockImplementationOnce(async () => {
				expect(existsSync(packageJsonPath)).toBe(false);
				expect(existsSync(join(projectPath, "tsconfig.json"))).toBe(false);
				expect(cliPackages.installPackages).not.toHaveBeenCalled();
				return true;
			});
		vi.mocked(cliPackages.installPackages).mockImplementation(async () => {
			const manifest = JSON.parse(readFileSync(packageJsonPath, "utf8"));
			expect(manifest).toMatchObject({
				name: "site",
				private: true,
				type: "module",
			});
			await writeFile(
				packageJsonPath,
				JSON.stringify({
					...manifest,
					devDependencies: { cf: "^0.8.0", typescript: "^6.0.0" },
				})
			);
		});
		const details = await getDetailsForAutoConfig({
			projectPath,
			outputDir: ".",
			context,
		});
		const summary = await runAutoConfig(details, { context });

		expect(context.dialogs.confirm).toHaveBeenCalledWith(
			'Create cloudflare.config.ts to save the Worker name "site"?',
			{ defaultValue: true, fallbackValue: true }
		);
		expect(context.dialogs.confirm).toHaveBeenLastCalledWith(
			"Proceed with setup and create package.json and tsconfig.json?",
			{ defaultValue: true, fallbackValue: true }
		);
		expect(cliPackages.installPackages).toHaveBeenCalledWith(
			"npm",
			["cf@latest", "typescript"],
			{
				cwd: projectPath,
				dev: true,
				isWorkspaceRoot: false,
			}
		);
		expect(cliPackages.installWrangler).not.toHaveBeenCalled();
		expect(summary.scripts).toEqual({
			dev: "cf dev",
			build: "cf build",
			deploy: "cf deploy .",
		});
		expect(JSON.parse(readFileSync(packageJsonPath, "utf8"))).toMatchObject({
			type: "module",
			scripts: summary.scripts,
			devDependencies: { cf: "^0.8.0", typescript: "^6.0.0" },
		});
		expect(
			JSON.parse(readFileSync(join(projectPath, "tsconfig.json"), "utf8"))
		).toMatchObject({
			compilerOptions: {
				module: "preserve",
				moduleResolution: "bundler",
				noEmit: true,
			},
			include: ["**/*"],
		});
		expect(
			readFileSync(join(projectPath, ".gitignore"), "utf8").split("\n")
		).toEqual(expect.arrayContaining([".cloudflare/", "node_modules/"]));
		expect(existsSync(join(projectPath, "cloudflare.config.ts"))).toBe(true);
		expect(existsSync("package.json")).toBe(false);

		const configured = await getDetailsForAutoConfig({ projectPath, context });
		expect(configured).toMatchObject({ configured: true });
		expect(configured.buildCommand).toBeUndefined();
		expect(configured.devCommand).toBeUndefined();
		expect(context.runCommand).not.toHaveBeenCalled();
	});

	it("leaves the project unchanged when the user declines to add missing files", async ({
		expect,
	}) => {
		const packageJson = JSON.stringify({ name: "static-app" });
		await seed({
			"index.html": "<h1>Hello World</h1>",
			"package.json": packageJson,
		});
		const context = createMockContext();
		vi.mocked(context.dialogs.confirm).mockImplementation(async (text) =>
			text.startsWith("Create cloudflare.config.ts")
		);
		const details = await getDetailsForAutoConfig({ context });

		await expect(runAutoConfig(details, { context })).rejects.toThrow(
			"Setup cancelled"
		);

		expect(context.dialogs.confirm).toHaveBeenLastCalledWith(
			"Proceed with setup and create tsconfig.json?",
			{ defaultValue: true, fallbackValue: true }
		);
		expect(readFileSync("package.json", "utf8")).toBe(packageJson);
		for (const file of [
			"tsconfig.json",
			"cloudflare.config.ts",
			"wrangler.config.ts",
			".gitignore",
			".assetsignore",
		]) {
			expect(existsSync(file)).toBe(false);
		}
		expect(cliPackages.installPackages).not.toHaveBeenCalled();
		expect(cliPackages.installWrangler).not.toHaveBeenCalled();
		expect(context.runCommand).not.toHaveBeenCalled();
	});

	it("sets up a static site without cloudflare.config.ts when the user declines it", async ({
		expect,
	}) => {
		await seed({
			"index.html": "<h1>Hello World</h1>",
			"package.json": JSON.stringify({ name: "static-app" }),
		});
		const context = createMockContext();
		vi.mocked(context.dialogs.confirm).mockImplementation(
			async (text) => text === "Proceed with setup?"
		);
		const details = await getDetailsForAutoConfig({ context });
		const summary = await runAutoConfig(details, { context });

		expect(context.dialogs.confirm).toHaveBeenCalledWith(
			'Create cloudflare.config.ts to save the Worker name "static-app"?',
			{ defaultValue: true, fallbackValue: true }
		);
		expect(std.out).toContain(
			"Without cloudflare.config.ts, cf names the Worker from package.json, or the folder, on each deploy."
		);
		expect(summary.scripts).toEqual({ deploy: "cf deploy ." });
		expect(JSON.parse(readFileSync("package.json", "utf8"))).toMatchObject({
			scripts: { deploy: "cf deploy ." },
		});
		expect(cliPackages.installPackages).toHaveBeenCalledWith(
			"npm",
			["cf@latest"],
			{ cwd: process.cwd(), dev: true, isWorkspaceRoot: false }
		);
		for (const file of ["cloudflare.config.ts", "tsconfig.json"]) {
			expect(existsSync(file)).toBe(false);
		}
		expect(await getDetailsForAutoConfig({ context })).toMatchObject({
			configured: false,
		});
	});

	it("creates the missing project files without asking for confirmation in CI", async ({
		expect,
	}) => {
		await seed({ "index.html": "<h1>Hello World</h1>" });
		const context = createMockContext({ isNonInteractiveOrCI: () => true });
		const details = await getDetailsForAutoConfig({ context });

		await runAutoConfig(details, { context });

		expect(context.dialogs.confirm).not.toHaveBeenCalled();
		expect(existsSync("package.json")).toBe(true);
		expect(existsSync("tsconfig.json")).toBe(true);
		expect(existsSync("cloudflare.config.ts")).toBe(true);
		expect(existsSync(".gitignore")).toBe(false);
		expect(cliPackages.installPackages).toHaveBeenCalled();
	});

	it("updates an existing gitignore without duplicating its node_modules pattern", async ({
		expect,
	}) => {
		await seed({
			".gitignore": "node_modules\r\n",
			"index.html": "<h1>Hello World</h1>",
		});
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({ context });
		await runAutoConfig(details, { context, skipConfirmations: true });

		const entries = readFileSync(".gitignore", "utf8").split(/\r?\n/);
		expect(entries).toEqual(
			expect.arrayContaining(["node_modules", ".cloudflare/"])
		);
		expect(entries).not.toContain("node_modules/");
	});

	it("writes the build and the directory into the deploy script of a static site with a build", async ({
		expect,
	}) => {
		await seed({
			"hugo.toml": 'title = "Site"\n',
			"package.json": JSON.stringify({ name: "hugo-site" }),
		});
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({ context });
		const summary = await runAutoConfig(details, {
			context,
			skipConfirmations: true,
			enableTargetCliInstallation: false,
			runBuild: false,
		});

		expect(summary.buildCommand).toBe("hugo");
		expect(summary.scripts).toMatchObject({
			deploy: "hugo && cf deploy public",
		});
	});

	it("includes the build in the hint for a directory chosen during setup", async ({
		expect,
	}) => {
		await seed({
			"hugo.toml": 'title = "Site"\n',
			"package.json": JSON.stringify({ name: "hugo-site" }),
		});
		const context = createMockContext({
			dialogs: {
				confirm: vi.fn().mockResolvedValue(true),
				prompt: vi
					.fn()
					.mockResolvedValueOnce("site")
					.mockResolvedValueOnce("site")
					.mockResolvedValueOnce("hugo"),
				select: vi.fn().mockResolvedValue("hugo"),
			},
		});
		const details = await getDetailsForAutoConfig({ context });

		await runAutoConfig(details, { context, runBuild: false });

		expect(context.logger.warn).toHaveBeenCalledWith(
			"cf doesn't save the directory you chose. Without a directory, `cf build` and `cf deploy` detect one again, which may not be site. To deploy it, run `hugo && cf deploy site`."
		);
	});

	it("sets up a new Angular CLI app as a static site without changing its Angular files", async ({
		expect,
	}) => {
		const angularJson = JSON.stringify({
			projects: {
				storefront: {
					projectType: "application",
					architect: {
						build: {
							builder: "@angular/build:application",
							options: { browser: "src/main.ts" },
							defaultConfiguration: "production",
							configurations: { production: { outputHashing: "all" } },
						},
					},
				},
			},
		});
		await seed({
			"package.json": JSON.stringify({
				name: "my-worker",
				devDependencies: { "@angular/cli": "^22.0.0" },
				scripts: { start: "ng serve", build: "ng build" },
			}),
			"package-lock.json": "{}",
			"tsconfig.json": "{}",
			"angular.json": angularJson,
		});
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({ context });
		expect(details).toMatchObject({
			framework: { id: "angular" },
			devCommand: "ng serve",
			buildCommand: "ng build",
			outputDir: "dist/storefront/browser",
		});

		const summary = await runAutoConfig(details, {
			context,
			skipConfirmations: true,
		});
		expect(context.runCommand).toHaveBeenCalledExactlyOnceWith(
			"ng build",
			process.cwd(),
			"[build]"
		);
		expect(summary.scripts.deploy).toBe(
			"ng build && cf deploy dist/storefront/browser"
		);
		expect(summary.workerConfig?.assets?.notFoundHandling).toBe(
			"single-page-application"
		);
		expect(existsSync("cloudflare.config.ts")).toBe(true);
		expect(existsSync("wrangler.config.ts")).toBe(false);
		expect(readFileSync("angular.json", "utf8")).toBe(angularJson);
		expect(cliPackages.installPackages).toHaveBeenCalledExactlyOnceWith(
			"npm",
			["cf@latest"],
			{ cwd: process.cwd(), dev: true, isWorkspaceRoot: false }
		);
	});

	it("sets up an Astro site whose config sets up no adapter as a static site on cf, without changing its config", async ({
		expect,
	}) => {
		const astroConfig =
			'import { defineConfig } from "astro/config";\n\nexport default defineConfig({ output: "static" });\n';
		await seed({
			"package.json": JSON.stringify({ dependencies: { astro: "5.18.2" } }),
			"package-lock.json": JSON.stringify({ lockfileVersion: 3 }),
			"node_modules/astro/package.json": JSON.stringify({
				name: "astro",
				version: "5.18.2",
			}),
			"astro.config.mjs": astroConfig,
		});
		const runCommand = vi.spyOn(cliCommand, "runCommand");
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({ context });
		expect(details.framework).toMatchObject({ id: "astro", name: "Astro" });

		const summary = await runAutoConfig(details, {
			context,
			skipConfirmations: true,
			enableTargetCliInstallation: false,
			runBuild: false,
		});

		expect(summary.buildCommand).toBe("astro build");
		expect(summary.scripts).toMatchObject({
			deploy: "astro build && cf deploy dist",
		});
		expect(summary.outputDir).toBe("dist");
		expect(summary.workerConfig?.entrypoint).toBeUndefined();
		expect(summary.frameworkConfiguration).toBeUndefined();
		expect(runCommand).not.toHaveBeenCalled();
		expect(readFileSync("astro.config.mjs", "utf8")).toBe(astroConfig);
	});

	it("previews the setup of a static Astro site before Astro is installed", async ({
		expect,
	}) => {
		await seed({
			"package.json": JSON.stringify({ dependencies: { astro: "5.18.2" } }),
			"package-lock.json": JSON.stringify({ lockfileVersion: 3 }),
			"astro.config.mjs":
				'import { defineConfig } from "astro/config";\n\nexport default defineConfig({ output: "static" });\n',
		});
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({ context });

		await expect(
			runAutoConfig(details, { context, dryRun: true })
		).resolves.toMatchObject({
			scripts: { deploy: "astro build && cf deploy dist" },
		});
	});

	it("previews the missing files without writing or installing anything", async ({
		expect,
	}) => {
		await seed({ "index.html": "<h1>Hello World</h1>" });
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({ context });
		const summary = await runAutoConfig(details, { context, dryRun: true });

		expect(summary.scripts).toEqual({
			dev: "cf dev",
			build: "cf build",
			deploy: "cf deploy .",
		});
		expect(std.out).toContain("Create package.json");
		expect(std.out).toContain("Create tsconfig.json");
		expect(context.dialogs.confirm).not.toHaveBeenCalled();
		for (const file of [
			"package.json",
			"tsconfig.json",
			".gitignore",
			"cloudflare.config.ts",
		]) {
			expect(existsSync(file)).toBe(false);
		}
		expect(cliPackages.installPackages).not.toHaveBeenCalled();
		expect(cliPackages.installWrangler).not.toHaveBeenCalled();
	});

	it("does not overwrite a malformed manifest", async ({ expect }) => {
		const packageJson = '{"name":';
		await seed({
			"index.html": "<h1>Hello World</h1>",
			"package.json": packageJson,
		});
		await expect(
			runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "static-app",
					framework: new Static({ id: "static", name: "Static" }),
					outputDir: ".",
					packageManager: NpmPackageManager,
				},
				{ context: createMockContext(), skipConfirmations: true }
			)
		).rejects.toThrow("The existing package.json could not be read");
		expect(readFileSync("package.json", "utf8")).toBe(packageJson);
		expect(existsSync("cloudflare.config.ts")).toBe(false);
		expect(cliPackages.installPackages).not.toHaveBeenCalled();
	});

	it("leaves an explicit CommonJS package untouched instead of writing an unusable config", async ({
		expect,
	}) => {
		const packageJson = JSON.stringify({ name: "my-app", type: "commonjs" });
		await seed({
			"index.html": "<h1>My app</h1>",
			"package.json": packageJson,
		});
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({ context });
		await expect(
			runAutoConfig(details, { context, skipConfirmations: true })
		).rejects.toThrow(
			'Cannot generate cloudflare.config.ts in a package with "type": "commonjs"'
		);
		expect(readFileSync("package.json", "utf8")).toBe(packageJson);
		expect(existsSync("cloudflare.config.ts")).toBe(false);
		expect(existsSync("tsconfig.json")).toBe(false);
		expect(cliPackages.installPackages).not.toHaveBeenCalled();
		expect(cliPackages.installWrangler).not.toHaveBeenCalled();
	});

	it.for([
		{ vitePlus: false, override: false },
		{ vitePlus: true, override: false },
		{ vitePlus: false, override: true },
		{ vitePlus: true, override: true },
	])(
		"preserves custom build commands with Vite+=$vitePlus and override=$override",
		async ({ vitePlus, override }, { expect }) => {
			const buildCommand = "echo 'built' > build.txt";
			const packageJson = {
				name: "static-app",
				devDependencies: vitePlus ? { "vite-plus": "1.4.0" } : {},
			};
			await seed({ "package.json": JSON.stringify(packageJson) });
			const framework = new BuildCommandOverrideFramework({
				id: "test-framework",
				name: "Test Framework",
			});
			vi.spyOn(framework, "configure").mockReturnValue({
				buildTool: "wrangler",
				assets: { directory: "public" },
				...(override && { buildCommandOverride: buildCommand }),
			});
			const summary = await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "static-app",
					framework,
					outputDir: "public",
					buildCommand: override ? "npm run build" : buildCommand,
					packageManager: NpmPackageManager,
					packageJson,
				},
				{ context: createMockContext(), dryRun: true }
			);
			expect(summary.buildCommand).toBe(buildCommand);
		}
	);

	it.for([
		{
			build: "opennextjs-cloudflare build",
			deploy: undefined,
			command: "next build",
			standalone: "npx next build",
		},
		{
			build: "next build",
			deploy: "opennextjs-cloudflare deploy",
			command: "npm run build",
			standalone: "npm run build",
		},
	])(
		"configures Next.js static assets without overwriting existing deploy script %s",
		async ({ build, deploy, command, standalone }, { expect }) => {
			await seed({
				"package.json": JSON.stringify({
					name: "next-app",
					dependencies: { next: "^15.0.0" },
					scripts: { build, deploy, prebuild: "node prepare.mjs" },
				}),
				"package-lock.json": "{}",
				"next.config.mjs":
					'export default { output: "export", distDir: "site output" };',
			});
			const context = createMockContext();
			const runCommand = vi.spyOn(context, "runCommand");
			const details = await getDetailsForAutoConfig({ context, target: "cf" });
			const summary = await runAutoConfig(details, {
				context,
				skipConfirmations: true,
				enableTargetCliInstallation: false,
			});
			expect(summary).toMatchObject({
				frameworkId: "next",
				staticSite: { outputDir: "site output" },
				buildCommand: command,
				buildConfig: { assetsDirectory: "site output" },
				deployCommand: `${standalone} && npx cf deploy "site output"`,
				versionCommand: `${standalone} && npx cf workers versions create "site output"`,
			});
			expect(runCommand).toHaveBeenCalledExactlyOnceWith(
				command,
				process.cwd(),
				"[build]"
			);
			expect(
				JSON.parse(readFileSync("package.json", "utf8")).scripts
			).toMatchObject({
				build,
				deploy: deploy ?? `${command} && cf deploy "site output"`,
			});
			if (deploy) {
				expect(context.logger.warn).toHaveBeenCalledWith(
					`Keeping the existing deploy script. To deploy the Next.js static export, run: ${summary.deployCommand}`
				);
			}
			expect(summary.workerConfig?.assets?.notFoundHandling).toBe("404-page");
			expect(existsSync("cloudflare.config.ts")).toBe(true);
			expect(readFileSync("cloudflare.config.ts", "utf8")).not.toContain(
				"cf/config"
			);
			expect(existsSync("tsconfig.json")).toBe(false);
			expect(existsSync("wrangler.config.ts")).toBe(false);
		}
	);

	it.for([
		{ packageManager: NpmPackageManager, vitePlus: true },
		{ packageManager: PnpmPackageManager, vitePlus: true },
		{ packageManager: NpmPackageManager, vitePlus: false },
	])(
		"uses the vinext build override with $packageManager.type and Vite+=$vitePlus",
		async ({ packageManager, vitePlus }, { expect }) => {
			const packageJson = {
				name: "next-app",
				dependencies: { next: "16.1.0" },
				devDependencies: vitePlus ? { "vite-plus": "1.4.0" } : {},
			};
			await seed({
				"package.json": JSON.stringify(packageJson),
				"node_modules/next/package.json": JSON.stringify({
					name: "next",
					version: "16.1.0",
				}),
			});
			const summary = await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "next-app",
					framework: getFrameworkClassInstance("next", "cf"),
					outputDir: ".next",
					buildCommand: `${packageManager.npx} next build`,
					packageManager,
					packageJson,
				},
				{ context: createMockContext(), dryRun: true }
			);
			expect(summary.buildCommand).toBe(
				vitePlus ? "vp build" : `${packageManager.npx} vite build`
			);
		}
	);

	it("warns that cf doesn't save a static site's directory chosen during setup", async ({
		expect,
	}) => {
		await seed({
			"docs/site/index.html": "<h1>Docs</h1>",
			"public/index.html": "<h1>Old</h1>",
		});
		const context = createMockContext({
			dialogs: {
				confirm: vi.fn().mockResolvedValue(true),
				prompt: vi
					.fn()
					.mockResolvedValueOnce("site")
					.mockResolvedValueOnce("docs/site")
					.mockResolvedValueOnce(""),
				select: vi.fn().mockResolvedValue("static"),
			},
		});
		const details = await getDetailsForAutoConfig({ context });

		await runAutoConfig(details, { context, runBuild: false });

		expect(context.logger.warn).toHaveBeenCalledWith(
			"cf doesn't save the directory you chose. Without a directory, `cf build` and `cf deploy` detect one again, which may not be docs/site. To deploy it, run `cf deploy docs/site`."
		);
	});

	it("quotes a directory with spaces in the deploy script and hint", async ({
		expect,
	}) => {
		await seed({
			"docs/my site/index.html": "<h1>Docs</h1>",
			"public/index.html": "<h1>Old</h1>",
		});
		const context = createMockContext({
			dialogs: {
				confirm: vi.fn().mockResolvedValue(true),
				prompt: vi
					.fn()
					.mockResolvedValueOnce("site")
					.mockResolvedValueOnce("docs/my site")
					.mockResolvedValueOnce(""),
				select: vi.fn().mockResolvedValue("static"),
			},
		});
		const details = await getDetailsForAutoConfig({ context });

		await runAutoConfig(details, { context, runBuild: false });

		expect(context.logger.warn).toHaveBeenCalledWith(
			'cf doesn\'t save the directory you chose. Without a directory, `cf build` and `cf deploy` detect one again, which may not be docs/my site. To deploy it, run `cf deploy "docs/my site"`.'
		);
		expect(JSON.parse(readFileSync("package.json", "utf8"))).toMatchObject({
			scripts: { deploy: 'cf deploy "docs/my site"' },
		});
	});

	it("refuses a framework that autoconfig doesn't list on cf", async ({
		expect,
	}) => {
		await seed({
			"package.json": JSON.stringify({ dependencies: { gatsby: "5" } }),
			"public/index.html": "<h1>Gatsby</h1>",
		});
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({ context });

		await expect(
			runAutoConfig(details, { context, dryRun: true })
		).rejects.toThrow(
			"cf can't set up Gatsby projects automatically yet. To deploy files you've already built, run `cf deploy <directory>`."
		);
		expect(existsSync("cloudflare.config.ts")).toBe(false);
	});

	it("rejects autoconfiguration for an unsupported framework", async ({
		expect,
	}) => {
		await expect(
			runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "hydrogen-app",
					framework: getFrameworkClassInstance("hydrogen", "cf"),
					outputDir: "dist",
					packageManager: NpmPackageManager,
				},
				{
					context: createMockContext(),
					skipConfirmations: true,
					runBuild: false,
				}
			)
		).rejects.toThrow(
			'The detected framework ("Hydrogen") cannot be automatically configured.'
		);
	});

	it("rejects a Wrangler-only framework when passed preconstructed cf details", async ({
		expect,
	}) => {
		await expect(
			runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "qwik-app",
					framework: getFrameworkClassInstance("qwik", "cf"),
					outputDir: "dist",
					packageManager: NpmPackageManager,
				},
				{
					target: "cf",
					context: createMockContext(),
					skipConfirmations: true,
					runBuild: false,
				}
			)
		).rejects.toThrow(
			"cf does not support Qwik projects yet. You can still use Wrangler to develop and deploy this project."
		);
	});

	it("allows selecting a cf-supported framework during confirmation", async ({
		expect,
	}) => {
		const context = createMockContext({
			dialogs: {
				confirm: vi.fn().mockResolvedValue(true),
				prompt: vi
					.fn()
					.mockResolvedValueOnce("static-app")
					.mockResolvedValueOnce("dist"),
				select: vi.fn().mockResolvedValue("static"),
			},
		});

		const summary = await runAutoConfig(
			{
				configured: false,
				projectPath: process.cwd(),
				workerName: "qwik-app",
				framework: getFrameworkClassInstance("qwik", "cf"),
				outputDir: "dist",
				packageManager: NpmPackageManager,
			},
			{
				target: "cf",
				context,
				runBuild: false,
				enableTargetCliInstallation: false,
			}
		);

		expect(summary.frameworkId).toBe("static");
	});

	it("creates configuration without replacing existing package scripts", async ({
		expect,
	}) => {
		const packageJson = {
			name: "my-static-app",
			type: "module",
			scripts: {
				build: "generate && vite build",
				deploy: "node scripts/deploy.cjs",
				dev: "node start.cjs",
				preview: "vite preview",
			},
		};
		await seed({
			"package.json": JSON.stringify(packageJson),
			"public/index.html": "<h1>Hello World</h1>",
		});
		const context = createMockContext();

		const details = {
			configured: false,
			projectPath: process.cwd(),
			workerName: "my-static-app",
			framework: new BuildCommandOverrideFramework({
				id: "test-framework",
				name: "Test Framework",
			}),
			buildCommand: "npm run build",
			outputDir: "public",
			packageJson,
			packageManager: NpmPackageManager,
		} as const;
		const preview = await runAutoConfig(details, { context, dryRun: true });
		expect(preview.scripts).toEqual({});
		expect(std.out).not.toContain("Update package.json scripts:");

		const summary = await runAutoConfig(details, {
			context,
			skipConfirmations: true,
			enableTargetCliInstallation: false,
		});

		expect(summary.workerConfig).toMatchObject({
			name: "my-static-app",
			observability: { enabled: true },
		});
		expect(summary.buildConfig).toEqual({ assetsDirectory: "public" });
		expect(summary.buildCommand).toBe("npx framework build");
		expect(summary.deployCommand).toBe("npx cf deploy");
		expect(summary.versionCommand).toBe("npx cf versions upload");
		expect(readFileSync("cloudflare.config.ts", "utf8")).toContain(
			'import type { CloudflareConfig } from "cf/config";\n\nexport default {\n  worker: {\n    "name": "my-static-app"'
		);
		expect(existsSync("wrangler.config.ts")).toBe(false);
		expect(existsSync("wrangler.jsonc")).toBe(false);
		expect(cliPackages.installWrangler).not.toHaveBeenCalled();
		expect(context.runCommand).toHaveBeenCalledWith(
			"npx framework build",
			process.cwd(),
			"[build]"
		);
		expect(summary.scripts).toEqual({});
		expect(readFileSync("package.json", "utf8")).toBe(
			JSON.stringify(packageJson)
		);
	});

	it("installs cf without Wrangler for a static cf project", async ({
		expect,
	}) => {
		const packageJson = { name: "my-static-app" };
		await seed({
			"package.json": JSON.stringify(packageJson),
			"public/index.html": "<h1>Hello World</h1>",
		});

		await runAutoConfig(
			{
				configured: false,
				projectPath: process.cwd(),
				workerName: "my-static-app",
				framework: new Static({ id: "static", name: "Static" }),
				outputDir: "public",
				packageJson,
				packageManager: NpmPackageManager,
			},
			{
				context: createMockContext(),
				skipConfirmations: true,
				runBuild: false,
			}
		);

		expect(cliPackages.installPackages).toHaveBeenCalledWith(
			"npm",
			["cf@latest", "typescript"],
			{
				cwd: process.cwd(),
				dev: true,
				isWorkspaceRoot: false,
			}
		);
		expect(cliPackages.installWrangler).not.toHaveBeenCalled();
	});

	// Node 22.7 first enables syntax detection for ambiguous JavaScript files by default.
	const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
	it
		.skipIf(nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 7))
		.for(["", " --watch false", " -w false", " -w --watch false"])(
		"runs the native-loader build script after rewriting a typeless Vite config (tsc suffix %j)",
		async (watchFlags, { expect }) => {
			vi.spyOn(cliPackages, "installPackages").mockResolvedValue();
			const build = `tsc -b${watchFlags} && vite\tbuild\t--configLoader\tnative`;
			const packageJson = JSON.stringify({
				["__proto__"]: { retained: true },
				name: "vite-app",
				devDependencies: { vite: "^8.0.0" },
				scripts: { dev: "vite --host --configLoader native", build },
			});
			await seed({
				"package.json": packageJson,
				"vite.config.js":
					'import { defineConfig } from "vite";\nexport default defineConfig({});\n',
			});
			const context = createMockContext();
			const details = await getDetailsForAutoConfig({ context });
			await seed({ "package.json": `\uFEFF${packageJson}` });
			await runAutoConfig(details, {
				context,
				skipConfirmations: true,
				enableTargetCliInstallation: false,
				runBuild: true,
			});
			expect(details.devCommand).toBe("npm run dev --");
			expect(context.runCommand).toHaveBeenCalledWith(
				"npm run build --",
				details.projectPath,
				"[build]"
			);
			expect(readFileSync("vite.config.js", "utf8")).toContain(
				"plugins: [cloudflare()]"
			);
			const savedManifest = JSON.parse(readFileSync("package.json", "utf8"));
			expect(Object.hasOwn(savedManifest, "__proto__")).toBe(true);
			expect(savedManifest["__proto__"]).toEqual({ retained: true });
			expect(savedManifest.scripts).toMatchObject({
				build,
				deploy: "cf deploy",
			});
		}
	);

	it.for([
		[
			"spread",
			"defineConfig({ ...shared })",
			"an existing property may supply plugins",
		],
		[
			"computed key",
			"defineConfig({ [key]: shared.plugins })",
			"an existing property may supply plugins",
		],
		[
			"accessor",
			"defineConfig({ get plugins() { return shared.plugins; } })",
			"an existing property may supply plugins",
		],
		[
			"non-literal plugins",
			"defineConfig({ plugins: shared.plugins })",
			"could not find a valid plugins array",
		],
		[
			"no defineConfig",
			"shared",
			"could not find a supported defineConfig() call",
		],
		[
			"an overridden helper config",
			"{ ...defineConfig({}), plugins: [] }",
			"could not find a supported defineConfig() call",
		],
		[
			"multiple return paths",
			' defineConfig(({ command }) => { if (command === "build") return { base: "/app/" }; return { server: { port: 3000 } }; })',
			"config callback has multiple return paths",
		],
	])(
		"rejects a Vite config with %s without changing project files and allows retry",
		async ([, config, error], { expect }) => {
			const installPackages = vi
				.spyOn(cliPackages, "installPackages")
				.mockResolvedValue();
			const packageJson = {
				name: "vite-app",
				type: "module",
				devDependencies: { vite: "^8.0.0" },
			};
			const configPrefix = 'import { defineConfig } from "vite";\n';
			const originalFiles = {
				"package.json": JSON.stringify(packageJson),
				"package-lock.json": JSON.stringify({
					name: "vite-app",
					lockfileVersion: 3,
				}),
				"vite.config.ts": `${configPrefix}const key = "plugins";\nconst shared = { plugins: [] };\nexport default ${config};\n`,
			};
			await seed(originalFiles);
			const details = {
				configured: false,
				projectPath: process.cwd(),
				workerName: "vite-app",
				framework: new Vite({ id: "vite", name: "Vite" }),
				outputDir: "dist",
				packageJson,
				packageManager: NpmPackageManager,
			} as const;
			const options = {
				context: createMockContext(),
				skipConfirmations: true,
				runBuild: false,
			};

			await expect(runAutoConfig(details, options)).rejects.toThrow(error);
			expect(installPackages).not.toHaveBeenCalled();
			for (const [filePath, contents] of Object.entries(originalFiles)) {
				expect(readFileSync(filePath)).toEqual(Buffer.from(contents));
			}
			expect(existsSync("cloudflare.config.ts")).toBe(false);
			expect(existsSync("tsconfig.json")).toBe(false);

			await seed({
				"vite.config.ts": `${configPrefix}export default defineConfig({});\n`,
			});
			await runAutoConfig(details, options);
			expect(installPackages).toHaveBeenCalledWith(
				"npm",
				["cf@latest", "typescript"],
				expect.anything()
			);
			expect(readFileSync("vite.config.ts", "utf8")).toContain(
				"plugins: [cloudflare()]"
			);
			expect(existsSync("cloudflare.config.ts")).toBe(true);
		}
	);

	it("does not reinstall existing cf or TypeScript dependencies", async ({
		expect,
	}) => {
		const packageJson = {
			name: "my-static-app",
			devDependencies: { cf: "^0.8.0", typescript: "^6.0.0" },
		};
		await seed({
			"package.json": JSON.stringify(packageJson),
			"public/index.html": "<h1>Hello World</h1>",
		});

		await runAutoConfig(
			{
				configured: false,
				projectPath: process.cwd(),
				workerName: "my-static-app",
				framework: new Static({ id: "static", name: "Static" }),
				outputDir: "public",
				packageJson,
				packageManager: NpmPackageManager,
			},
			{
				context: createMockContext(),
				skipConfirmations: true,
				runBuild: false,
			}
		);

		expect(cliPackages.installPackages).not.toHaveBeenCalled();
	});

	it.for([
		{ declared: false, viteVersion: "8.1.0" },
		{ declared: true, viteVersion: "7.1.12" },
	])(
		"sets up a Vite project without an installed runner (declared=$declared)",
		async ({ declared, viteVersion }, { expect }) => {
			const viteConfig =
				'import { defineConfig } from "vite";\nexport default defineConfig({ plugins: [] });\n';
			const packageJson = {
				name: "vite-app",
				devDependencies: {
					cf: "^0.8.0",
					typescript: "^6.0.0",
					"@cloudflare/vite-plugin": "^2.0.0",
					...(declared ? { vite: viteVersion } : {}),
				},
			};
			await seed({
				"package.json": JSON.stringify(packageJson),
				"vite.config.ts": viteConfig,
				"index.html": "<h1>Hello World</h1>",
			});
			const context = createMockContext({
				isNonInteractiveOrCI: () => declared,
			});
			const detected = await getDetailsForAutoConfig({ context });
			const details = declared
				? detected
				: {
						...detected,
						framework: getFrameworkClassInstance("vite", "cf"),
						outputDir: "dist",
						buildCommand: "vite build",
					};
			expect(details.framework).toBeInstanceOf(Vite);
			expect(existsSync("node_modules/vite")).toBe(false);

			await runAutoConfig(details, { context, dryRun: true });
			expect(cliPackages.installPackages).not.toHaveBeenCalled();
			expect(context.logger.log).toHaveBeenCalledWith(
				declared
					? "📦 Install project dependencies"
					: " - vite@^8.0.0 (devDependency)"
			);
			expect(existsSync("cloudflare.config.ts")).toBe(false);
			expect(readFileSync("vite.config.ts", "utf8")).toBe(viteConfig);

			vi.mocked(cliPackages.installPackages).mockImplementationOnce(
				async () => {
					await seed({
						"package.json": JSON.stringify({
							...packageJson,
							devDependencies: {
								...packageJson.devDependencies,
								vite: declared ? viteVersion : "^8.0.0",
							},
						}),
						"node_modules/vite/package.json": JSON.stringify({
							name: "vite",
							version: viteVersion,
							bin: { vite: "cli.js" },
						}),
						"node_modules/vite/cli.js": "",
						"node_modules/@cloudflare/vite-plugin/package.json": JSON.stringify(
							{
								name: "@cloudflare/vite-plugin",
								version: "2.0.0",
							}
						),
					});
				}
			);
			vi.mocked(context.dialogs.select).mockResolvedValue("vite");
			vi.mocked(context.dialogs.prompt)
				.mockResolvedValueOnce("vite-app")
				.mockResolvedValueOnce("dist")
				.mockResolvedValueOnce("vite build");
			const summary = await runAutoConfig(detected, { context });

			expect(cliPackages.installPackages).toHaveBeenNthCalledWith(
				1,
				"npm",
				declared ? [] : ["vite@^8.0.0"],
				{ cwd: process.cwd(), dev: true, isWorkspaceRoot: false }
			);
			expect(cliPackages.installPackages).toHaveBeenNthCalledWith(
				2,
				"npm",
				["@cloudflare/vite-plugin@^2.0.0"],
				expect.objectContaining({ cwd: process.cwd(), dev: true })
			);
			expect(cliPackages.installWrangler).not.toHaveBeenCalled();
			if (declared) {
				expect(context.dialogs.confirm).not.toHaveBeenCalled();
			} else {
				expect(context.dialogs.select).toHaveBeenCalledOnce();
			}
			expect(context.runCommand).toHaveBeenCalledExactlyOnceWith(
				"vite build",
				process.cwd(),
				"[build]"
			);
			expect(summary.scripts).toEqual({
				build: "cf build",
				deploy: "cf deploy",
				dev: "cf dev",
			});
			expect(existsSync("cloudflare.config.ts")).toBe(true);
			expect(readFileSync("vite.config.ts", "utf8")).toContain(
				"@cloudflare/vite-plugin"
			);
		}
	);

	it.for([
		{
			scenario: "Vite from the workspace",
			workspaceRunner: "vite",
			installCf: false,
			initialInstall: "empty",
		},
		{
			scenario: "Vite+ from the workspace, with cf missing",
			workspaceRunner: "vite-plus",
			installCf: true,
			initialInstall: "empty",
		},
		{
			scenario: "Vite+ from the workspace, with plain Vite already installed",
			workspaceRunner: "vite-plus",
			installCf: true,
			initialInstall: "plain-vite",
		},
		{
			scenario: "Vite+ from the workspace, with a missing vp executable",
			workspaceRunner: "vite-plus",
			installCf: true,
			initialInstall: "missing-vp",
		},
		{
			scenario:
				"Vite+ from the workspace, with vp and its core already installed",
			workspaceRunner: "vite-plus",
			installCf: false,
			initialInstall: "installed-vp",
		},
		{
			scenario: "an enclosing workspace that excludes the app",
			workspaceRunner: undefined,
			installCf: false,
			initialInstall: "empty",
		},
	] as const)(
		"respects runner declarations for $scenario",
		async ({ workspaceRunner, installCf, initialInstall }, { expect }) => {
			const vitePlus = workspaceRunner === "vite-plus";
			const runnerVersion = vitePlus ? "0.2.2" : "7.1.12";
			const rootManifest = JSON.stringify({
				name: "workspace",
				devDependencies: {
					[workspaceRunner ?? "vite"]: runnerVersion,
					...(vitePlus && {
						vite: `npm:@voidzero-dev/vite-plus-core@${runnerVersion}`,
					}),
				},
			});
			const projectPath = join(process.cwd(), "apps/site");
			const manifestPath = join(projectPath, "package.json");
			const projectManifest = { name: "site" };
			const vpManifest = JSON.stringify({
				name: "vite-plus",
				version: runnerVersion,
				bin: { vp: "bin/vp" },
			});
			const runnerModules = `${workspaceRunner ? "" : "apps/site/"}node_modules`;
			const runnerFiles = {
				[`${runnerModules}/vite/package.json`]: JSON.stringify({
					name: vitePlus ? "@voidzero-dev/vite-plus-core" : "vite",
					version: workspaceRunner ? runnerVersion : "8.1.0",
					...(vitePlus
						? { bundledVersions: { vite: "8.1.2" } }
						: { bin: { vite: "cli.js" } }),
				}),
				...(vitePlus
					? {
							"node_modules/vite-plus/package.json": vpManifest,
							"node_modules/vite-plus/bin/vp": "",
						}
					: { [`${runnerModules}/vite/cli.js`]: "" }),
			};
			const installRunner = initialInstall !== "installed-vp";
			await seed({
				"package.json": rootManifest,
				"pnpm-workspace.yaml": `packages: ['${workspaceRunner ? "apps" : "packages"}/*']\n`,
				"pnpm-lock.yaml": "",
				"apps/site/package.json": JSON.stringify(projectManifest),
				"apps/site/tsconfig.json": "{}",
				"apps/site/index.html": "<h1>Hello World</h1>",
				"apps/site/vite.config.ts":
					'import { defineConfig } from "vite"; export default defineConfig({ plugins: [] });',
				...(initialInstall === "installed-vp" && runnerFiles),
				...((initialInstall === "plain-vite" ||
					initialInstall === "missing-vp") && {
					"apps/site/node_modules/vite/package.json": JSON.stringify({
						name: "vite",
						version: "8.0.0",
						bin: { vite: "cli.js" },
					}),
					"apps/site/node_modules/vite/cli.js": "",
				}),
				...(initialInstall === "missing-vp" && {
					"node_modules/vite-plus/package.json": vpManifest,
				}),
			});
			const context = createMockContext();
			const details = await getDetailsForAutoConfig({ projectPath, context });
			const install = vi.mocked(cliPackages.installPackages);
			if (installCf) {
				install.mockResolvedValueOnce();
			}
			if (installRunner) {
				install.mockImplementationOnce(() => seed(runnerFiles));
			}
			vi.mocked(context.dialogs.select).mockResolvedValue("vite");
			vi.mocked(context.dialogs.prompt)
				.mockResolvedValueOnce("site")
				.mockResolvedValueOnce("dist")
				.mockResolvedValueOnce("vite build");

			const summary = await runAutoConfig(details, {
				context,
				enableTargetCliInstallation: installCf,
			});

			const appInstall = {
				cwd: projectPath,
				dev: true,
				isWorkspaceRoot: false,
			};
			const runnerInstall = workspaceRunner
				? ["pnpm", [], { cwd: process.cwd() }]
				: [details.packageManager.type, ["vite@^8.0.0"], appInstall];
			expect(install.mock.calls).toEqual([
				...(installCf ? [["pnpm", ["cf@latest"], appInstall]] : []),
				...(installRunner ? [runnerInstall] : []),
				[
					details.packageManager.type,
					["@cloudflare/vite-plugin@^2.0.0"],
					expect.objectContaining(appInstall),
				],
			]);
			expect(context.dialogs.select).toHaveBeenCalledOnce();
			const buildCommand = vitePlus ? "vp build" : "vite build";
			expect(summary.buildCommand).toBe(buildCommand);
			expect(context.runCommand).toHaveBeenCalledExactlyOnceWith(
				buildCommand,
				projectPath,
				"[build]"
			);
			expect(readFileSync("package.json", "utf8")).toBe(rootManifest);
			expect(JSON.parse(readFileSync(manifestPath, "utf8"))).toMatchObject(
				projectManifest
			);
			expect(existsSync(join(projectPath, "cloudflare.config.ts"))).toBe(true);
		}
	);

	it.for([true, false])(
		"previews the workspace install when cf installation is %s",
		async (installCf, { expect }) => {
			await seed({
				"package.json": JSON.stringify({
					name: "workspace",
					devDependencies: { "vite-plus": "0.2.2" },
				}),
				"pnpm-workspace.yaml": "packages: ['apps/*']\n",
				"pnpm-lock.yaml": "",
				"apps/site/package.json": JSON.stringify({
					name: "site",
					devDependencies: { "@cloudflare/vite-plugin": "^2.0.0" },
				}),
				"apps/site/tsconfig.json": "{}",
				"apps/site/index.html": "<h1>Hello World</h1>",
			});
			const projectPath = join(process.cwd(), "apps/site");
			const context = createMockContext();
			const details = await getDetailsForAutoConfig({ projectPath, context });
			const { buildCommand } = await runAutoConfig(details, {
				context,
				dryRun: true,
				enableTargetCliInstallation: installCf,
			});

			expect(buildCommand).toBe("vp build");
			expect(context.logger.log).toHaveBeenCalledWith(
				installCf
					? "📦 Install workspace dependencies if Vite tooling is still missing"
					: "📦 Install workspace dependencies"
			);
			expect(cliPackages.installPackages).not.toHaveBeenCalled();
			expect(existsSync(join(projectPath, "cloudflare.config.ts"))).toBe(false);
		}
	);

	it.for([true, false])(
		"rejects an unsupported Vite version before configuring (already installed=%s)",
		async (installed, { expect }) => {
			const packageJson = JSON.stringify({
				devDependencies: { cf: "^0.8.0", vite: "6.3.5" },
			});
			await seed({
				"package.json": packageJson,
				"tsconfig.json": "{}",
				"index.html": "<h1>Hello World</h1>",
			});
			const runnerFiles = {
				"node_modules/vite/package.json": JSON.stringify({
					name: "vite",
					version: "6.3.5",
					bin: { vite: "cli.js" },
				}),
				"node_modules/vite/cli.js": "",
			};
			if (installed) {
				await seed(runnerFiles);
			} else {
				vi.mocked(cliPackages.installPackages).mockImplementationOnce(() =>
					seed(runnerFiles)
				);
			}
			const context = createMockContext();
			const details = await getDetailsForAutoConfig({ context });
			expect(details.framework).toBeInstanceOf(Vite);

			await expect(
				runAutoConfig(details, { context, skipConfirmations: true })
			).rejects.toThrow(
				'The version of Vite used in the project ("6.3.5") cannot be automatically configured.'
			);
			expect(cliPackages.installPackages).toHaveBeenCalledTimes(
				installed ? 0 : 1
			);
			expect(context.runCommand).not.toHaveBeenCalled();
			expect(existsSync("vite.config.mts")).toBe(false);
			expect(existsSync("cloudflare.config.ts")).toBe(false);
			expect(readFileSync("package.json", "utf8")).toBe(packageJson);
		}
	);

	it("generates a tsconfig that includes the generated Worker types", async ({
		expect,
	}) => {
		const packageJson = { name: "my-vite-app" };
		await seed({
			"package.json": JSON.stringify(packageJson),
			"dist/index.html": "<h1>Hello World</h1>",
		});

		await runAutoConfig(
			{
				configured: false,
				projectPath: process.cwd(),
				workerName: "my-vite-app",
				framework: new ViteBuildToolFramework({
					id: "static",
					name: "Static",
				}),
				outputDir: "dist",
				packageJson,
				packageManager: NpmPackageManager,
			},
			{
				context: createMockContext(),
				skipConfirmations: true,
				runBuild: false,
			}
		);

		expect(cliPackages.installPackages).toHaveBeenCalledWith(
			"npm",
			["cf@latest", "typescript", "vite@^8.0.0"],
			{
				cwd: process.cwd(),
				dev: true,
				isWorkspaceRoot: false,
			}
		);
		expect(cliPackages.installWrangler).not.toHaveBeenCalled();
		expect(JSON.parse(readFileSync("package.json", "utf8"))).toMatchObject({
			scripts: {
				"cf-typegen": "cf workers types",
			},
		});
		expect(JSON.parse(readFileSync("tsconfig.json", "utf8"))).toMatchObject({
			include: ["**/*", ".cloudflare/types"],
		});
	});

	it("configures a Vite app without changing its package module type or replacing Vite", async ({
		expect,
	}) => {
		await seed({
			"package.json": JSON.stringify({
				name: "vite-app",
				devDependencies: { vite: "7.1.12" },
			}),
			"node_modules/vite/package.json": JSON.stringify({
				name: "vite",
				version: "7.1.12",
				bin: { vite: "cli.js" },
			}),
			"node_modules/vite/cli.js": "",
			"index.html": "<h1>Hello World</h1>",
		});
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({ context });
		expect(details.framework?.id).toBe("vite");
		await runAutoConfig(details, {
			context,
			skipConfirmations: true,
			runBuild: false,
		});

		expect(
			vi
				.mocked(cliPackages.installPackages)
				.mock.calls.map(([, packages]) => packages)
		).toEqual([
			["cf@latest", "typescript"],
			["@cloudflare/vite-plugin@^2.0.0"],
		]);
		expect(cliPackages.installWrangler).not.toHaveBeenCalled();
		const manifest = JSON.parse(readFileSync("package.json", "utf8"));
		expect(manifest).not.toHaveProperty("type");
		expect(manifest).toMatchObject({
			devDependencies: { vite: "7.1.12" },
			scripts: { dev: "cf dev", build: "cf build" },
		});
		expect(existsSync("tsconfig.json")).toBe(true);
		expect(readFileSync("vite.config.mts", "utf8")).toContain(
			"plugins: [cloudflare()]"
		);
	});

	it.for([false, true])(
		"keeps an existing cloudflare.config.ts and reports the build tool (dry run: %s)",
		async (dryRun, { expect }) => {
			vi.spyOn(cliPackages, "installPackages").mockResolvedValue();
			const existingConfig =
				'export default { worker: { name: "migrated" } };\n';
			const packageJson = { name: "my-vite-app" };
			await seed({
				"cloudflare.config.ts": existingConfig,
				"package.json": JSON.stringify(packageJson),
				"dist/index.html": "<h1>Hello World</h1>",
			});

			const summary = await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "my-vite-app",
					framework: new ViteBuildToolFramework({
						id: "static",
						name: "Static",
					}),
					outputDir: "dist",
					packageJson,
					packageManager: NpmPackageManager,
				},
				{
					context: createMockContext(),
					dryRun,
					skipConfirmations: true,
					runBuild: false,
				}
			);

			expect(summary.buildTool).toBe("vite");
			expect(std.out).not.toContain("Create cloudflare.config.ts");
			expect(readFileSync("cloudflare.config.ts", "utf8")).toBe(existingConfig);
		}
	);

	it.for([
		{
			name: "a package-manager build",
			deploy: "npm run build && wrangler deploy",
			suggested: "npm run build && cf deploy --prebuilt",
		},
		{
			name: "a direct Vite build in preview",
			deploy: "vite build && wrangler deploy",
			suggested: "vite build && cf deploy --prebuilt",
			dryRun: true,
		},
		{
			name: "a build using $npm_execpath",
			deploy: "$npm_execpath run build && wrangler deploy",
			suggested: "$npm_execpath run build && cf deploy --prebuilt",
		},
		{
			name: "an alias of the default config",
			deploy: "tsc -b && vite build && wrangler deploy",
			suggested: "tsc -b && vite build && cf deploy --prebuilt",
			configAlias: true,
		},
		{
			name: "the Wrangler target",
			deploy: "npm run build && wrangler deploy",
			target: "wrangler" as const,
			dryRun: true,
		},
		{
			name: "a flagged deploy command",
			deploy: "npm run build && wrangler deploy --minify",
		},
		{
			name: "a command after Wrangler deploy",
			deploy: "npm run build && wrangler deploy && echo deployed",
		},
		{ name: "a standalone Wrangler deploy command", deploy: "wrangler deploy" },
		{
			name: "a different config from the default",
			deploy: "npm run build && wrangler deploy",
			wranglerConfigPath: "wrangler.staging.jsonc",
		},
	])(
		"reports whether the Vite migration deploy script needs updating for $name",
		async (
			{ deploy, suggested, dryRun, target, configAlias, wranglerConfigPath },
			{ expect }
		) => {
			await seed({
				"package.json": JSON.stringify({
					name: "vite-app",
					type: "module",
					devDependencies: { vite: "^8.0.0", cf: "1.1.0" },
					scripts: { deploy },
				}),
				"package-lock.json": "{}",
				"vite.config.ts":
					'import { defineConfig } from "vite";\nimport { cloudflare } from "@cloudflare/vite-plugin";\nexport default defineConfig({ plugins: [cloudflare()] });',
				"node_modules/vite/package.json": JSON.stringify({
					name: "vite",
					version: "8.0.0",
					bin: { vite: "cli.js" },
				}),
				"node_modules/vite/cli.js": "",
				"wrangler.jsonc": '{ "name": "vite-app", "main": "src/index.ts" }',
				"wrangler.staging.jsonc":
					'{ "name": "vite-app-staging", "main": "src/index.ts" }',
			});
			if (configAlias) {
				await symlink(process.cwd(), ".project-alias", "junction");
				wranglerConfigPath = ".project-alias/wrangler.jsonc";
			}
			const context = createMockContext();
			const details = await getDetailsForAutoConfig({
				context,
				wranglerConfigPath,
			});

			const summary = await runAutoConfig(details, {
				context,
				dryRun,
				target,
				skipConfirmations: true,
				runBuild: false,
			});

			expect(summary.frameworkId).toBe("vite");
			const warning =
				"Keeping the existing deploy script, which still deploys with Wrangler.";
			if (suggested) {
				expect(std.warn).toContain(
					`${warning} To deploy the Vite build with \`cloudflare.config.ts\`, change it to "${suggested}".`
				);
			} else {
				expect(std.warn).not.toContain(warning);
			}
			expect(
				JSON.parse(readFileSync("package.json", "utf8")).scripts.deploy
			).toBe(deploy);
		}
	);

	describe("a project with a Wrangler config", () => {
		const packageJson = { name: "my-app" };
		const wranglerConfigPath = () => join(process.cwd(), "wrangler.jsonc");
		/** The project's Wrangler config, as detection reads it */
		const wranglerConfig = () => ({
			...readWranglerConfig(wranglerConfigPath()),
			configPath: wranglerConfigPath(),
		});

		it("migrates it in the same pass, keeping its values and adding the framework's missing settings", async ({
			expect,
		}) => {
			await seed({
				"package.json": JSON.stringify(packageJson),
				"wrangler.jsonc": JSON.stringify({
					name: "from-wrangler",
					compatibility_date: "2025-01-01",
					vars: { GREETING: "hi" },
				}),
			});

			const summary = await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "from-wrangler",
					framework: new ViteBuildToolFramework({
						id: "my-framework",
						name: "My Framework",
					}),
					outputDir: "dist",
					packageJson,
					packageManager: NpmPackageManager,
					wranglerConfig: wranglerConfig(),
				},
				{
					context: createMockContext(),
					skipConfirmations: true,
					runBuild: false,
				}
			);

			const config = readFileSync("cloudflare.config.ts", "utf8");
			expect(config).toContain('name: "from-wrangler"');
			expect(config).toContain('compatibilityDate: "2025-01-01"');
			expect(config).toContain('GREETING: bindings.text("hi")');
			expect(config).toContain('entrypoint: "src/index.ts"');
			expect(summary.wranglerMigration?.status).toBe("complete");
			expect(std.out).toContain(
				"📄 Migrate wrangler.jsonc to cloudflare.config.ts"
			);
			expect(std.out).not.toContain("📄 Create cloudflare.config.ts");
		});

		it("uses the framework's entrypoint wherever the Wrangler `main` applies, and keeps an environment's own", async ({
			expect,
		}) => {
			await seed({
				"package.json": JSON.stringify(packageJson),
				"wrangler.jsonc": JSON.stringify({
					name: "worker",
					main: ".output/server/index.mjs",
					compatibility_date: "2025-01-01",
					env: {
						staging: {},
						edge: { main: "src/edge.ts" },
					},
				}),
			});

			await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "worker",
					framework: new ServerEntryFramework({
						id: "my-framework",
						name: "My Framework",
					}),
					outputDir: "dist",
					packageJson,
					packageManager: NpmPackageManager,
					wranglerConfig: wranglerConfig(),
				},
				{
					context: createMockContext(),
					skipConfirmations: true,
					runBuild: false,
				}
			);

			expect(readFileSync("cloudflare.config.ts", "utf8"))
				.toMatchInlineSnapshot(`
					"import { defineConfig } from "cf/config";

					/**
					 * Wrangler environments are selected through ctx.mode and the cf --mode flag.
					 * @see https://developers.cloudflare.com/workers/wrangler/environments/
					 */

					export default defineConfig((ctx) => {
						switch (ctx.mode) {
							case "staging": {
								return {
									worker: {
										name: "worker-staging",
										compatibilityDate: "2025-01-01",
										entrypoint: "#server-entry",
									},
								};
							}
							case "edge": {
								return {
									worker: {
										name: "worker-edge",
										compatibilityDate: "2025-01-01",
										entrypoint: "src/edge.ts",
									},
								};
							}
							default: {
								return {
									worker: {
										name: "worker",
										compatibilityDate: "2025-01-01",
										entrypoint: "#server-entry",
									},
								};
							}
						}
					});
					"
				`);
		});

		it("fills in the framework's settings where the Wrangler config doesn't set them, in each environment", async ({
			expect,
		}) => {
			await seed({
				"package.json": JSON.stringify(packageJson),
				"wrangler.jsonc": JSON.stringify({
					name: "worker",
					compatibility_date: "2025-01-01",
					compatibility_flags: ["nodejs_compat"],
					assets: { not_found_handling: "404-page" },
					env: {
						staging: {
							compatibility_flags: ["nodejs_als"],
							assets: { not_found_handling: "none" },
						},
					},
				}),
			});
			const framework = new ViteBuildToolFramework({
				id: "my-framework",
				name: "My Framework",
			});
			vi.spyOn(framework, "configure").mockReturnValue({
				buildTool: "vite",
				entrypoint: "src/index.ts",
				compatibilityFlags: ["global_fetch_strictly_public"],
				assets: {
					binding: "ASSETS",
					notFoundHandling: "single-page-application",
					htmlHandling: "drop-trailing-slash",
				},
			});

			await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "worker",
					framework,
					outputDir: "dist",
					packageJson,
					packageManager: NpmPackageManager,
					wranglerConfig: wranglerConfig(),
				},
				{
					context: createMockContext(),
					skipConfirmations: true,
					runBuild: false,
				}
			);

			expect(readFileSync("cloudflare.config.ts", "utf8"))
				.toMatchInlineSnapshot(`
				"import { bindings, defineConfig } from "cf/config";

				/**
				 * Wrangler environments are selected through ctx.mode and the cf --mode flag.
				 * @see https://developers.cloudflare.com/workers/wrangler/environments/
				 */

				export default defineConfig((ctx) => {
					switch (ctx.mode) {
						case "staging": {
							return {
								worker: {
									name: "worker-staging",
									compatibilityDate: "2025-01-01",
									compatibilityFlags: [
										"nodejs_als",
										"global_fetch_strictly_public",
									],
									assets: {
										notFoundHandling: "none",
										htmlHandling: "drop-trailing-slash",
									},
									entrypoint: "src/index.ts",
									env: {
										ASSETS: bindings.assets(),
									},
								},
							};
						}
						default: {
							return {
								worker: {
									name: "worker",
									compatibilityDate: "2025-01-01",
									compatibilityFlags: [
										"nodejs_compat",
										"global_fetch_strictly_public",
									],
									assets: {
										notFoundHandling: "404-page",
										htmlHandling: "drop-trailing-slash",
									},
									entrypoint: "src/index.ts",
									env: {
										ASSETS: bindings.assets(),
									},
								},
							};
						}
					}
				});
				"
			`);
		});

		it("migrates a project without a framework without setting one up", async ({
			expect,
		}) => {
			await seed({
				"package.json": JSON.stringify(packageJson),
				"wrangler.jsonc": JSON.stringify({
					name: "worker",
					main: "src/index.ts",
					compatibility_date: "2025-01-01",
					upload_source_maps: true,
				}),
			});
			const configure = vi.spyOn(Static.prototype, "configure");

			await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "worker",
					framework: new Static({ id: "static", name: "Static" }),
					packageJson,
					packageManager: NpmPackageManager,
					wranglerConfig: wranglerConfig(),
				},
				{
					context: createMockContext(),
					skipConfirmations: true,
					runBuild: false,
				}
			);

			expect(configure).not.toHaveBeenCalled();
			expect(readFileSync("cloudflare.config.ts", "utf8")).toContain(
				'entrypoint: "src/index.ts"'
			);
			expect(readFileSync("wrangler.config.ts", "utf8")).toContain(
				"uploadSourceMaps: true"
			);
		});

		it("writes nothing when an existing wrangler.config.ts is in the way", async ({
			expect,
		}) => {
			await seed({
				"package.json": JSON.stringify(packageJson),
				"wrangler.config.ts": "export default {};\n",
				"wrangler.jsonc": JSON.stringify({
					name: "worker",
					main: "src/index.ts",
					upload_source_maps: true,
				}),
			});

			await expect(
				runAutoConfig(
					{
						configured: false,
						projectPath: process.cwd(),
						workerName: "worker",
						framework: new Static({ id: "static", name: "Static" }),
						packageJson,
						packageManager: NpmPackageManager,
						wranglerConfig: wranglerConfig(),
					},
					{
						context: createMockContext(),
						skipConfirmations: true,
						runBuild: false,
					}
				)
			).rejects.toThrow("wrangler.config.ts already exists");
			expect(existsSync("cloudflare.config.ts")).toBe(false);
		});

		it("names uncommitted changes in its question instead of refusing", async ({
			expect,
		}) => {
			await seed({
				"package.json": JSON.stringify(packageJson),
				"tsconfig.json": "{}",
				"wrangler.jsonc": JSON.stringify({
					name: "worker",
					main: "src/index.ts",
				}),
			});
			execFileSync("git", ["init", "--quiet"]);
			const context = createMockContext();
			vi.mocked(context.dialogs.confirm).mockImplementation(async (text) =>
				text.endsWith("Proceed with setup?")
			);

			await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "worker",
					framework: new Static({ id: "static", name: "Static" }),
					packageJson,
					packageManager: NpmPackageManager,
					wranglerConfig: wranglerConfig(),
				},
				{ context, runBuild: false }
			);

			expect(context.dialogs.confirm).toHaveBeenLastCalledWith(
				"The Git worktree has uncommitted changes. Proceed with setup?"
			);
			expect(existsSync("cloudflare.config.ts")).toBe(true);
		});

		it("warns about uncommitted changes when there's nobody to ask", async ({
			expect,
		}) => {
			await seed({
				"package.json": JSON.stringify(packageJson),
				"wrangler.jsonc": JSON.stringify({
					name: "worker",
					main: "src/index.ts",
				}),
			});
			execFileSync("git", ["init", "--quiet"]);
			const context = createMockContext({ isNonInteractiveOrCI: () => true });

			await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "worker",
					framework: new Static({ id: "static", name: "Static" }),
					packageJson,
					packageManager: NpmPackageManager,
					wranglerConfig: wranglerConfig(),
				},
				{ context, runBuild: false }
			);

			expect(context.logger.warn).toHaveBeenCalledWith(
				"The Git worktree has uncommitted changes."
			);
			expect(context.dialogs.confirm).not.toHaveBeenCalled();
			expect(existsSync("cloudflare.config.ts")).toBe(true);
		});

		it("doesn't build a migrated config that needs manual work", async ({
			expect,
		}) => {
			await seed({
				"wrangler.jsonc": JSON.stringify({
					name: "worker",
					main: "src/index.ts",
				}),
			});
			const context = createMockContext();

			const summary = await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "worker",
					framework: new Static({ id: "static", name: "Static" }),
					buildCommand: "npm run build",
					packageManager: NpmPackageManager,
					wranglerConfig: wranglerConfig(),
				},
				{ context, skipConfirmations: true }
			);

			expect(summary.wranglerMigration?.status).toBe("needs-intervention");
			expect(context.runCommand).not.toHaveBeenCalled();
		});

		it("adds the framework's manual steps to the migrated config as TODOs", async ({
			expect,
		}) => {
			await seed({
				"package.json": JSON.stringify(packageJson),
				"wrangler.jsonc": JSON.stringify({
					name: "worker",
					main: "worker.ts",
					compatibility_date: "2025-01-01",
				}),
			});
			const context = createMockContext();

			const summary = await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "worker",
					framework: new FollowUpFramework({
						id: "my-framework",
						name: "My Framework",
					}),
					buildCommand: "npm run build",
					outputDir: "dist",
					packageJson,
					packageManager: NpmPackageManager,
					wranglerConfig: wranglerConfig(),
				},
				{ context, skipConfirmations: true }
			);

			expect(readFileSync("cloudflare.config.ts", "utf8")).toContain(
				"TODO(@cloudflare): cf migrate: main: Point this Worker at the framework's server entry."
			);
			expect(summary.wranglerMigration?.status).toBe("needs-intervention");
			expect(context.runCommand).not.toHaveBeenCalled();
		});

		it("adds the cf-generated types for a migrated Worker", async ({
			expect,
		}) => {
			await seed({
				"package.json": JSON.stringify(packageJson),
				"tsconfig.json": JSON.stringify({ include: ["src"] }),
				"wrangler.jsonc": JSON.stringify({
					name: "worker",
					main: "src/index.ts",
				}),
			});

			const summary = await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "worker",
					framework: new Static({ id: "static", name: "Static" }),
					packageJson,
					packageManager: NpmPackageManager,
					wranglerConfig: wranglerConfig(),
				},
				{
					context: createMockContext(),
					skipConfirmations: true,
					runBuild: false,
				}
			);

			expect(summary.scripts["cf-typegen"]).toBe("cf workers types");
			expect(JSON.parse(readFileSync("tsconfig.json", "utf8"))).toEqual({
				include: ["src", ".cloudflare/types"],
			});
		});
	});

	it("adds the cf-generated types to tsconfig.json", async ({ expect }) => {
		const packageJson = { name: "my-vite-app" };
		await seed({
			"package.json": JSON.stringify(packageJson),
			"tsconfig.json": JSON.stringify({ include: ["src"] }),
		});

		await runAutoConfig(
			{
				configured: false,
				projectPath: process.cwd(),
				workerName: "my-vite-app",
				framework: new ViteBuildToolFramework({
					id: "static",
					name: "Static",
				}),
				outputDir: "dist",
				packageJson,
				packageManager: NpmPackageManager,
			},
			{
				context: createMockContext(),
				skipConfirmations: true,
				runBuild: false,
				enableTargetCliInstallation: false,
			}
		);

		expect(JSON.parse(readFileSync("tsconfig.json", "utf8"))).toEqual({
			include: ["src", ".cloudflare/types"],
		});
	});

	it("lists the tsconfig.json change without writing it in a dry run", async ({
		expect,
	}) => {
		const packageJson = { name: "my-vite-app" };
		const tsconfig = JSON.stringify({ include: ["src"] });
		await seed({
			"package.json": JSON.stringify(packageJson),
			"tsconfig.json": tsconfig,
		});

		await runAutoConfig(
			{
				configured: false,
				projectPath: process.cwd(),
				workerName: "my-vite-app",
				framework: new ViteBuildToolFramework({
					id: "static",
					name: "Static",
				}),
				outputDir: "dist",
				packageJson,
				packageManager: NpmPackageManager,
			},
			{ context: createMockContext(), dryRun: true }
		);

		expect(std.out).toContain(
			'📝 Update tsconfig.json:\n - Add ".cloudflare/types" to "include"'
		);
		expect(readFileSync("tsconfig.json", "utf8")).toBe(tsconfig);
	});

	it("previews Qwik's own observability settings before its adapter writes wrangler.jsonc", async ({
		expect,
	}) => {
		const observability = { enabled: true };
		await seed({
			"node_modules/@builder.io/qwik/package.json": JSON.stringify({
				name: "@builder.io/qwik",
				version: "1.10.0",
			}),
		});
		vi.spyOn(cliCommand, "runCommand").mockImplementation(async () => {
			await writeFile("wrangler.jsonc", JSON.stringify({ observability }));
			return "";
		});
		const summary = await runAutoConfig(
			{
				configured: false,
				projectPath: process.cwd(),
				workerName: "qwik-app",
				framework: getFrameworkClassInstance("qwik", "wrangler"),
				outputDir: "dist",
				packageManager: NpmPackageManager,
			},
			{
				target: "wrangler",
				context: createMockContext(),
				skipConfirmations: true,
				runBuild: false,
				enableTargetCliInstallation: false,
			}
		);
		expect(cliCommand.runCommand).toHaveBeenCalledOnce();
		const saved = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
		expect(saved.observability).toEqual(observability);
		expect(summary.wranglerConfig?.observability).toEqual(saved.observability);
		expect(std.out).not.toContain("5% of requests on average");
	});

	it.for(["wrangler", "cf"] as const)(
		"persists observability for a new %s Worker before the first build",
		async (target, { expect }) => {
			const projectPath = process.cwd();
			const observability = {
				enabled: true,
				logs: { enabled: true },
				traces: { enabled: true, head_sampling_rate: 0.05 },
				issues: { enabled: true },
			};
			const runCommand = vi.fn(async () => {
				if (target === "wrangler") {
					const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
					expect(config.observability).toEqual(observability);
					expect(config).not.toHaveProperty("upload_source_maps");
				} else {
					const { config } = await loadConfig(
						join(projectPath, "cloudflare.config.ts")
					);
					const worker = convertToWranglerConfig(
						CloudflareConfigSchema.parse(config)
					);
					expect(worker.observability).toEqual(observability);
					expect(readFileSync("wrangler.config.ts", "utf8")).not.toContain(
						"uploadSourceMaps"
					);
				}
			});
			const summary = await runAutoConfig(
				{
					configured: false,
					projectPath,
					workerName: "app",
					framework: new OwnAssetsDirectoryFramework({
						id: "static",
						name: "Static",
					}),
					buildCommand: "npm run build",
					outputDir: "dist",
					packageManager: NpmPackageManager,
				},
				{
					target,
					context: createMockContext({
						runCommand,
						isNonInteractiveOrCI: () => target === "cf",
					}),
					skipConfirmations: true,
					enableTargetCliInstallation: false,
				}
			);
			expect(runCommand).toHaveBeenCalledOnce();
			expect(std.out.match(/5% of requests on average/g)).toHaveLength(1);
			expect(std.out.match(/usage charges may apply/g)).toHaveLength(1);
			if (target === "wrangler") {
				expect(summary.wranglerConfig?.observability).toEqual(observability);
				expect(std.out).toMatch(
					/"head_sampling_rate": 0.05.*5% of requests on average/s
				);
			} else {
				expect(
					summary.workerConfig?.observability?.traces?.headSamplingRate
				).toBe(0.05);
				expect(std.out).toMatch(
					/"headSamplingRate": 0.05.*5% of requests on average/s
				);
			}
		}
	);

	it("keeps the Wrangler typegen command for Wrangler projects", async ({
		expect,
	}) => {
		const packageJson = { name: "my-vite-app" };
		await seed({
			"package.json": JSON.stringify(packageJson),
			"tsconfig.json": "{}",
		});

		await runAutoConfig(
			{
				configured: false,
				projectPath: process.cwd(),
				workerName: "my-vite-app",
				framework: new ViteBuildToolFramework({
					id: "static",
					name: "Static",
				}),
				outputDir: "dist",
				packageJson,
				packageManager: NpmPackageManager,
			},
			{
				target: "wrangler",
				context: createMockContext(),
				skipConfirmations: true,
				runBuild: false,
				enableTargetCliInstallation: false,
			}
		);

		expect(JSON.parse(readFileSync("package.json", "utf8"))).toMatchObject({
			scripts: {
				"cf-typegen": "wrangler types",
			},
		});
	});

	it("writes a Wrangler assets-only SPA config for Analog Minimal", async ({
		expect,
	}) => {
		await seed({
			"package.json": JSON.stringify({
				name: "analog-minimal",
				scripts: { build: "vite build" },
				devDependencies: { "@analogjs/platform": "3.0.0" },
			}),
			"node_modules/@analogjs/platform/package.json": JSON.stringify({
				name: "@analogjs/platform",
				version: "3.0.0",
			}),
			"vite.config.ts": `import analog from "@analogjs/platform";
import nitro from "@analogjs/vite-plugin-nitro";
export default { plugins: [analog({ ssr: false }), nitro({ static: true })] };`,
		});
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({
			context,
			target: "wrangler",
		});
		await runAutoConfig(details, {
			target: "wrangler",
			context,
			skipConfirmations: true,
			runBuild: false,
			enableTargetCliInstallation: false,
		});

		const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
		expect(config).not.toHaveProperty("main");
		expect(config.observability).toEqual({ enabled: true });
		expect(config).not.toHaveProperty("upload_source_maps");
		expect(std.out).not.toContain("5% of requests on average");
		expect(config.assets).toEqual({
			directory: "./dist/analog/public",
			not_found_handling: "single-page-application",
		});
	});

	it("writes build configuration when an external tool owns the Worker configuration", async ({
		expect,
	}) => {
		await runAutoConfig(
			{
				configured: false,
				projectPath: process.cwd(),
				workerName: "external-config-app",
				framework: new ExternalWorkerConfigFramework({
					id: "static",
					name: "Static",
				}),
				outputDir: "dist",
				packageManager: NpmPackageManager,
			},
			{
				context: createMockContext(),
				skipConfirmations: true,
				runBuild: false,
			}
		);

		expect(existsSync("cloudflare.config.ts")).toBe(false);
		expect(readFileSync("wrangler.config.ts", "utf8")).toContain(
			'"assetsDirectory": "dist"'
		);
	});

	it.for([
		{
			frameworkId: "astro",
			generatesTsconfig: true,
			declaresTypescript: false,
		},
		{ frameworkId: "next", generatesTsconfig: true, declaresTypescript: true },
		{ frameworkId: "next", generatesTsconfig: false, declaresTypescript: true },
		{
			frameworkId: "next",
			generatesTsconfig: false,
			declaresTypescript: false,
		},
	] as const)(
		"fills in missing TypeScript setup after $frameworkId setup (tsconfig=$generatesTsconfig, dependency=$declaresTypescript)",
		async (
			{ frameworkId, generatesTsconfig, declaresTypescript },
			{ expect }
		) => {
			const version = frameworkId === "astro" ? "7.0.0" : "16.1.0";
			const name = `${frameworkId}-app`;
			const packageJson = {
				name,
				dependencies: { [frameworkId]: version },
			};
			await seed({
				"package.json": JSON.stringify(packageJson),
				[`node_modules/${frameworkId}/package.json`]: JSON.stringify({
					name: frameworkId,
					version,
				}),
			});
			const framework = getFrameworkClassInstance(frameworkId, "cf");
			const tsconfig = '{"compilerOptions":{"strict":true}}\n';
			const config = `export default { worker: { name: '${name}' } };\n`;
			const configure = framework.configure.bind(framework);
			vi.spyOn(framework, "configure").mockImplementation(async (options) => {
				if (options.dryRun) {
					return configure(options);
				}
				expect(cliPackages.installPackages).toHaveBeenCalledExactlyOnceWith(
					"npm",
					["cf@latest"],
					expect.objectContaining({ cwd: process.cwd(), dev: true })
				);
				await seed({
					...(generatesTsconfig ? { "tsconfig.json": tsconfig } : {}),
					"cloudflare.config.ts": config,
					"package.json": JSON.stringify({
						...packageJson,
						...(declaresTypescript
							? { devDependencies: { typescript: "^6.0.0" } }
							: {}),
						scripts: { build: "vite build", deploy: "vite build && cf deploy" },
					}),
				});
				return configure({ ...options, dryRun: true });
			});
			const context = createMockContext();
			vi.mocked(context.dialogs.confirm).mockResolvedValueOnce(false);
			const summary = await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: name,
					framework,
					outputDir: frameworkId === "astro" ? "dist" : ".next",
					packageJson,
					packageManager: NpmPackageManager,
				},
				{ context, runBuild: false }
			);

			expect(context.dialogs.confirm).toHaveBeenLastCalledWith(
				"Proceed with setup and create tsconfig.json (if the framework doesn't create one) and install TypeScript if needed?",
				{ defaultValue: true, fallbackValue: true }
			);
			expect(std.out).toContain(
				"After framework setup, create tsconfig.json and install TypeScript if either is still missing."
			);
			expect(std.out).not.toContain("- typescript (devDependency)");
			expect(summary.scripts).toEqual({ dev: "cf dev" });
			expect(readFileSync("cloudflare.config.ts", "utf8")).toBe(config);
			expect(JSON.parse(readFileSync("package.json", "utf8"))).toMatchObject({
				scripts: {
					build: "vite build",
					deploy: "vite build && cf deploy",
					dev: "cf dev",
				},
			});
			const writtenTsconfig = readFileSync("tsconfig.json", "utf8");
			if (generatesTsconfig) {
				expect(writtenTsconfig).toBe(tsconfig);
			} else {
				expect(JSON.parse(writtenTsconfig)).toMatchObject({
					compilerOptions: { moduleResolution: "bundler", noEmit: true },
				});
			}
			const needsTypescript = !declaresTypescript;
			expect(cliPackages.installPackages).toHaveBeenCalledTimes(
				needsTypescript ? 2 : 1
			);
			if (needsTypescript) {
				expect(cliPackages.installPackages).toHaveBeenLastCalledWith(
					"npm",
					[frameworkId === "astro" ? "typescript@^6" : "typescript"],
					expect.objectContaining({ cwd: process.cwd(), dev: true })
				);
			}
		}
	);

	it("does not scaffold supporting files for legacy Wrangler projects", async ({
		expect,
	}) => {
		await seed({ "index.html": "<h1>Hello World</h1>" });
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({
			target: "wrangler",
			context,
		});
		await runAutoConfig(details, {
			target: "wrangler",
			context,
			skipConfirmations: true,
		});

		expect(existsSync("wrangler.jsonc")).toBe(true);
		for (const file of [
			"package.json",
			"tsconfig.json",
			".gitignore",
			"cloudflare.config.ts",
		]) {
			expect(existsSync(file)).toBe(false);
		}
		expect(cliPackages.installPackages).not.toHaveBeenCalled();
		expect(cliPackages.installWrangler).not.toHaveBeenCalled();
	});

	it("fails rather than overwriting existing Wrangler build configuration", async ({
		expect,
	}) => {
		const existingBuildConfig = "export default { minify: true };\n";
		await seed({
			"wrangler.config.ts": existingBuildConfig,
		});

		await expect(
			runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: "external-config-app",
					framework: new ExternalWorkerConfigFramework({
						id: "static",
						name: "Static",
					}),
					outputDir: "dist",
					packageManager: NpmPackageManager,
				},
				{
					context: createMockContext(),
					skipConfirmations: true,
					runBuild: false,
				}
			)
		).rejects.toThrow(
			"Cannot generate wrangler.config.ts because the file already exists"
		);
		expect(readFileSync("wrangler.config.ts", "utf8")).toBe(
			existingBuildConfig
		);
	});

	it("writes a root .assetsignore when the project root is the assets directory", async ({
		expect,
	}) => {
		await seed({ "index.html": "<h1>Hello World</h1>", ".env": "KEY=1" });

		await runAutoConfig(
			{
				configured: false,
				projectPath: process.cwd(),
				workerName: "root-static-app",
				framework: new Static({ id: "static", name: "Static" }),
				outputDir: ".",
				packageManager: NpmPackageManager,
			},
			{
				context: createMockContext(),
				skipConfirmations: true,
				runBuild: false,
			}
		);

		const assetsIgnore = readFileSync(".assetsignore", "utf8");
		for (const entry of [
			".env*",
			".dev.vars*",
			"/functions",
			"node_modules",
			"/package.json",
			"/tsconfig.json",
			"/cloudflare.config.ts",
			"/wrangler.config.ts",
			"/package-lock.json",
			"/.cloudflare",
		]) {
			expect(assetsIgnore.split("\n")).toContain(entry);
		}
	});

	it("does not write a root .assetsignore when the framework configures a different assets directory", async ({
		expect,
	}) => {
		await seed({ "index.html": "<h1>Hello World</h1>" });

		await runAutoConfig(
			{
				configured: false,
				projectPath: process.cwd(),
				workerName: "own-assets-app",
				framework: new OwnAssetsDirectoryFramework({
					id: "static",
					name: "Static",
				}),
				outputDir: ".",
				packageManager: NpmPackageManager,
			},
			{
				context: createMockContext(),
				skipConfirmations: true,
				runBuild: false,
			}
		);

		expect(existsSync(".assetsignore")).toBe(false);
	});

	it.for([
		{ manager: "pnpm", existingPackageJson: true },
		{ manager: "npm", existingPackageJson: true },
		{ manager: "pnpm", existingPackageJson: false },
		{ manager: "npm", existingPackageJson: false },
	] as const)(
		"sets up pnpm approvals before installing with $manager (existing package.json: $existingPackageJson)",
		async ({ manager, existingPackageJson }, { expect }) => {
			const packageJson = { name: "build-approval-app" };
			if (existingPackageJson) {
				await seed({ "package.json": JSON.stringify(packageJson) });
			}
			const context = createMockContext();
			const install = vi
				.spyOn(cliPackages, "installPackages")
				.mockImplementation(async () => {
					expect(existsSync("pnpm-workspace.yaml")).toBe(manager === "pnpm");
					if (manager === "pnpm") {
						expect(readFileSync("pnpm-workspace.yaml", "utf8"))
							.toMatchInlineSnapshot(`
								"allowBuilds:
								  esbuild: true
								  workerd: true
								"
							`);
					}
				});
			await runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: packageJson.name,
					framework: new ViteBuildToolFramework({
						id: "static",
						name: "Static",
					}),
					outputDir: "dist",
					packageJson: existingPackageJson ? packageJson : undefined,
					packageManager:
						manager === "pnpm" ? PnpmPackageManager : NpmPackageManager,
				},
				{
					context,
					skipConfirmations: true,
					runBuild: false,
				}
			);
			expect(install).toHaveBeenCalledTimes(1);
			if (manager === "pnpm") {
				expect(context.logger.log).toHaveBeenCalledWith(
					"🔨 Allow dependency build scripts in pnpm-workspace.yaml:"
				);
			}
			expect(existsSync("pnpm-workspace.yaml")).toBe(manager === "pnpm");
		}
	);

	it.for(["dry-run", "cancelled"] as const)(
		"leaves pnpm policy untouched for %s setup",
		async (mode, { expect }) => {
			const packageJson = { name: "unchanged-app" };
			const original = "# keep existing policy\nallowBuilds: {sharp: true}\n";
			await seed({
				"package.json": JSON.stringify(packageJson),
				"pnpm-workspace.yaml": original,
			});
			const context = createMockContext();
			vi.mocked(context.dialogs.confirm).mockImplementation(async (message) => {
				if (message === "Proceed with setup?") {
					expect(context.logger.log).toHaveBeenCalledWith(
						"🔨 Allow dependency build scripts in pnpm-workspace.yaml:"
					);
					expect(context.logger.log).toHaveBeenCalledWith(" - esbuild");
					expect(context.logger.log).toHaveBeenCalledWith(" - workerd");
					expect(readFileSync("pnpm-workspace.yaml", "utf8")).toBe(original);
				}
				return false;
			});
			const install = vi
				.spyOn(cliPackages, "installPackages")
				.mockResolvedValue();
			const result = runAutoConfig(
				{
					configured: false,
					projectPath: process.cwd(),
					workerName: packageJson.name,
					framework: new ViteBuildToolFramework({
						id: "static",
						name: "Static",
					}),
					outputDir: "dist",
					packageJson,
					packageManager: PnpmPackageManager,
				},
				{ context, dryRun: mode === "dry-run", runBuild: false }
			);
			if (mode === "cancelled") {
				await expect(result).rejects.toThrow("Setup cancelled");
			} else {
				await result;
			}
			expect(readFileSync("pnpm-workspace.yaml", "utf8")).toBe(original);
			expect(context.logger.log).toHaveBeenCalledWith(
				"🔨 Allow dependency build scripts in pnpm-workspace.yaml:"
			);
			expect(install).not.toHaveBeenCalled();
		}
	);
});
