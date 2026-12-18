import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import * as autoconfig from "@cloudflare/autoconfig";
import { Framework, getInstalledPackageVersion } from "@cloudflare/autoconfig";
import * as cliPackages from "@cloudflare/cli-shared-helpers/packages";
import { createAssetsIgnoreFunction } from "@cloudflare/workers-shared";
import {
	DEFAULT_COMPAT_DATE,
	FatalError,
	readFileSync,
} from "@cloudflare/workers-utils";
import { NpmPackageManager } from "@cloudflare/workers-utils";
import {
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import prompts from "prompts";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { createWranglerAutoConfigContext } from "../../autoconfig-context";
import * as format from "../../deployment-bundle/guess-worker-format";
import * as bundle from "../../deployment-bundle/maybe-build-worker";
import { clearOutputFilePath } from "../../output";
import { mockAccountId, mockApiToken } from "../helpers/mock-account-id";
import { mockConsoleMethods } from "../helpers/mock-console";
import {
	clearDialogs,
	mockConfirm,
	mockPrompt,
	mockSelect,
} from "../helpers/mock-dialogs";
import { useMockIsTTY } from "../helpers/mock-istty";
import { runWrangler } from "../helpers/run-wrangler";
import { writeWorkerSource } from "../helpers/write-worker-source";
import type { AutoConfigContext } from "@cloudflare/autoconfig";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "@cloudflare/autoconfig";
import type { ExpectStatic } from "vitest";
import type { MockInstance } from "vitest";

/**
 * Minimal Framework subclass that mirrors `Static` from `@cloudflare/autoconfig`.
 * Used in tests that exercise the overall `runAutoConfig` flow without needing the
 * real internal class (which the package intentionally does not export).
 */
class MockStaticFramework extends Framework {
	configure({ outputDir }: ConfigurationOptions): ConfigurationResults {
		return {
			workerConfig: {},
			buildConfig: { assetsDirectory: outputDir },
		};
	}
}

/**
 * Minimal Framework subclass that stands in for `Astro` from `@cloudflare/autoconfig`.
 * The real class is not exported; the test immediately spies on both `configure` and
 * `validateFrameworkVersion`, so this stub just needs to satisfy the abstract contract.
 */
class MockAstroFramework extends Framework {
	async configure(): Promise<ConfigurationResults> {
		return { workerConfig: {}, buildConfig: { assetsDirectory: "dist" } };
	}
}

/**
 * Framework subclass that returns fixed configuration results regardless of the
 * detected output directory, as frameworks such as Nuxt do.
 */
class MockFixedConfigFramework extends Framework {
	constructor(private readonly results: ConfigurationResults) {
		super({ id: "static", name: "Static" });
	}

	configure(): ConfigurationResults {
		return this.results;
	}
}

vi.mock("../../package-manager", () => ({
	getPackageManager() {
		return {
			type: "npm",
			npx: "npx",
			dlx: ["npx"],
		};
	},
	NpmPackageManager: {
		type: "npm",
		npx: "npx",
		dlx: ["npx"],
	},
}));

vi.mock("@cloudflare/autoconfig", async (importOriginal) => ({
	...(await importOriginal()),
	getInstalledPackageVersion: vi.fn(),
}));

vi.mock("../deploy/deploy", async (importOriginal) => ({
	...(await importOriginal()),
	default: () => {
		// In unit tests of autoconfig we only care about the configuration aspect, so bail before any actual deployment happens
		throw new FatalError("Bailing early in tests", {
			telemetryMessage: false,
		});
	},
}));

async function runDeploy(expect: ExpectStatic, withArgs: string = "") {
	// Expect "Bailing early in tests" to be thrown
	await expect(runWrangler(`deploy ${withArgs}`)).rejects.toThrow();
}

// We don't care about module/service worker detection in the autoconfig tests,
// and mocking it out speeds up the tests by removing an esbuild invocation
vi.spyOn(format, "guessWorkerFormat").mockImplementation(() =>
	Promise.resolve({
		format: "modules",
		exports: [],
	})
);

describe("autoconfig (deploy)", () => {
	mockAccountId();
	mockApiToken();
	runInTempDir();
	const { setIsTTY } = useMockIsTTY();
	const std = mockConsoleMethods();

	beforeEach(() => {
		setIsTTY(true);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		clearDialogs();
		clearOutputFilePath();
	});

	it("should not run autoconfig when `deploy` is run with `--no-autoconfig`", async ({
		expect,
	}) => {
		writeWorkerSource();
		writeWranglerConfig({ main: "index.js" });
		const getDetailsSpy = vi.spyOn(autoconfig, "getDetailsForAutoConfig");
		const runSpy = vi.spyOn(autoconfig, "runAutoConfig");

		await runDeploy(expect, `--no-autoconfig`);

		expect(getDetailsSpy).not.toHaveBeenCalled();
		expect(runSpy).not.toHaveBeenCalled();
	});

	it("should not run autoconfig when `deploy` is run with `--autoconfig=false`", async ({
		expect,
	}) => {
		writeWorkerSource();
		writeWranglerConfig({ main: "index.js" });
		const getDetailsSpy = vi.spyOn(autoconfig, "getDetailsForAutoConfig");
		const runSpy = vi.spyOn(autoconfig, "runAutoConfig");

		await runDeploy(expect, `--autoconfig=false`);

		expect(getDetailsSpy).not.toHaveBeenCalled();
		expect(runSpy).not.toHaveBeenCalled();
	});

	it("should check for autoconfig with flag", async ({ expect }) => {
		const getDetailsSpy = vi.spyOn(autoconfig, "getDetailsForAutoConfig");

		await runDeploy(expect, "--autoconfig");

		expect(getDetailsSpy).toHaveBeenCalled();
	});

	it("should run autoconfig if project is not configured", async ({
		expect,
	}) => {
		const getDetailsSpy = vi
			.spyOn(autoconfig, "getDetailsForAutoConfig")
			.mockImplementationOnce(() =>
				Promise.resolve({
					configured: false,
					projectPath: process.cwd(),
					workerName: "my-worker",
					framework: new MockStaticFramework({ id: "static", name: "Static" }),
					outputDir: "./public",
					packageManager: NpmPackageManager,
				})
			);
		const runSpy = vi.spyOn(autoconfig, "runAutoConfig");

		await runDeploy(expect, "--autoconfig");

		expect(getDetailsSpy).toHaveBeenCalled();
		expect(runSpy).toHaveBeenCalled();
	});

	it("should not run autoconfig if project is already configured", async ({
		expect,
	}) => {
		const getDetailsSpy = vi
			.spyOn(autoconfig, "getDetailsForAutoConfig")
			.mockImplementationOnce(() =>
				Promise.resolve({
					configured: true,
					projectPath: process.cwd(),
					workerName: "my-worker",
					packageManager: NpmPackageManager,
				})
			);
		const runSpy = vi.spyOn(autoconfig, "runAutoConfig");

		await runDeploy(expect, "--autoconfig");

		expect(getDetailsSpy).toHaveBeenCalled();
		expect(runSpy).not.toHaveBeenCalled();
		expect(std.out).not.toContain("usage charges may apply");
	});

	it("should warn and prompt when Pages project is detected", async ({
		expect,
	}) => {
		vi.spyOn(autoconfig, "getDetailsForAutoConfig").mockImplementationOnce(() =>
			Promise.resolve({
				configured: false,
				projectPath: process.cwd(),
				workerName: "my-worker",
				framework: {
					id: "cloudflare-pages",
					name: "Cloudflare Pages",
					configure: async () => ({ workerConfig: {} }),
					isConfigured: () => false,
				} as unknown as Framework,
				outputDir: "public",
				packageManager: NpmPackageManager,
			})
		);
		const runSpy = vi.spyOn(autoconfig, "runAutoConfig");

		// User declines to proceed
		mockConfirm({
			text: "Are you sure that you want to proceed?",
			result: false,
		});

		// Should not throw - just return early
		await runWrangler("deploy --autoconfig");

		// Should show warning about Pages project
		expect(std.warn).toContain(
			"It seems that you have run `wrangler deploy` on a Pages project"
		);

		// Should NOT run autoconfig since it's a Pages project
		expect(runSpy).not.toHaveBeenCalled();
	});

	describe("runAutoConfig()", () => {
		let installSpy: MockInstance;
		let context: AutoConfigContext;
		beforeEach(() => {
			installSpy = vi
				.spyOn(cliPackages, "installWrangler")
				.mockImplementation(async () => {});
			context = createWranglerAutoConfigContext();
		});

		it("logs the sampling notice once during Workers Builds without prompting or changing structured output", async ({
			expect,
		}) => {
			setIsTTY(false);
			await writeFile(
				"server.js",
				"export default { fetch() { return new Response(); } };"
			);
			vi.spyOn(autoconfig, "getDetailsForAutoConfig").mockResolvedValueOnce({
				configured: false,
				projectPath: process.cwd(),
				workerName: "my-worker",
				outputDir: "dist",
				packageManager: NpmPackageManager,
				framework: new MockFixedConfigFramework({
					workerConfig: { entrypoint: "./server.js" },
				}),
			});
			// Exercise the real deploy handler, including config reload, but stop before upload.
			vi.spyOn(bundle, "buildWorker").mockRejectedValueOnce(
				new Error("Stopped before upload")
			);
			await expect(
				runWrangler("deploy", {
					WORKERS_CI: "1",
					WRANGLER_OUTPUT_FILE_PATH: "output.jsonl",
				})
			).rejects.toThrow("Stopped before upload");

			expect(prompts).not.toHaveBeenCalled();
			expect(std.out.match(/5% of requests on average/g)).toHaveLength(1);
			expect(std.out).toContain("usage charges may apply");
			const output = readFileSync("output.jsonl");
			expect(output).not.toContain("usage charges may apply");
			expect(
				output
					.trim()
					.split("\n")
					.map((line) => JSON.parse(line))
			).toContainEqual(
				expect.objectContaining({
					type: "autoconfig",
					command: "deploy",
				})
			);
		});

		it("deploys generated config without bundling when a referenced source map is missing", async ({
			expect,
		}) => {
			await writeFile(
				"server.js",
				'export default { fetch() { return new Response("hello"); } }\n//# sourceMappingURL=missing.js.map'
			);
			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					outputDir: "dist",
					framework: new MockFixedConfigFramework({
						workerConfig: { entrypoint: "./server.js" },
					}),
					packageManager: NpmPackageManager,
				},
				{
					target: "wrangler",
					context,
					skipConfirmations: true,
					runBuild: false,
					enableTargetCliInstallation: false,
				}
			);

			await runWrangler("deploy --no-bundle --dry-run");
			expect(std.out).toContain("--dry-run: exiting now.");
		});

		it("happy path", async ({ expect }) => {
			await writeFile(
				"package.json",
				JSON.stringify({
					name: "project-name",
				})
			);
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});
			await writeFile(".gitignore", "node_modules\n");
			const configureSpy = vi.fn(
				async ({ outputDir }) =>
					({
						workerConfig: {},
						buildConfig: { assetsDirectory: outputDir },
					}) satisfies ReturnType<Framework["configure"]>
			);
			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					buildCommand: "echo 'built' > build.txt",
					configured: false,
					workerName: "my-worker",
					framework: {
						// "static" is used here because this test exercises the overall runAutoConfig
						// flow, not framework-specific logic. Note: Using "static" avoids hitting the
						// getFrameworkPackageInfo assert for unknown framework ids.
						id: "static",
						name: "Static",
						configure: configureSpy,
						isConfigured: () => false,
					} as unknown as Framework,
					outputDir: "dist",
					packageJson: {
						dependencies: {
							astro: "5",
						},
					},
					packageManager: NpmPackageManager,
				},
				{
					target: "wrangler",
					context,
					enableTargetCliInstallation: false,
				}
			);

			expect(std.out.replaceAll(DEFAULT_COMPAT_DATE, "<default-date>"))
				.toMatchInlineSnapshot(`
					"
					Detected Project Settings:
					 - Worker Name: my-worker
					 - Framework: Static
					 - Build Command: echo 'built' > build.txt
					 - Output Directory: dist


					📝 Update package.json scripts:
					 - "deploy": "echo 'built' > build.txt && wrangler deploy"
					 - "preview": "echo 'built' > build.txt && wrangler dev"

					📄 Create wrangler.jsonc:
					  {
					    "$schema": "node_modules/wrangler/config-schema.json",
					    "name": "my-worker",
					    "compatibility_date": "<default-date>",
					    "observability": {
					      "enabled": true
					    },
					    "assets": {
					      "directory": "dist"
					    }
					  }

					🛠️  Configuring project for Static

					[build] Running: echo 'built' > build.txt"
				`);

			expect(
				readFileSync("wrangler.jsonc").replaceAll(
					DEFAULT_COMPAT_DATE,
					"<default-date>"
				)
			).toMatchInlineSnapshot(`
				"{
				  "$schema": "node_modules/wrangler/config-schema.json",
				  "name": "my-worker",
				  "compatibility_date": "<default-date>",
				  "observability": {
				    "enabled": true
				  },
				  "assets": {
				    "directory": "dist"
				  }
				}
				"
			`);

			expect(readFileSync(".gitignore")).toMatchInlineSnapshot(`
				"node_modules

				# wrangler files
				.wrangler
				.dev.vars*
				!.dev.vars.example
				.env*
				!.env.example
				"
			`);

			// CLI installation was disabled to avoid running the real installer in tests.
			expect(installSpy).not.toHaveBeenCalled();

			// The framework's configuration command should have been run
			expect(configureSpy).toHaveBeenCalled();

			// The framework's build command should have been run
			expect(readFileSync("build.txt")).toContain("built");

			// outputDir !== projectPath, so there's no need for an assets ignore file
			expect(existsSync(".assetsignore")).toBeFalsy();
		});

		it("new gitignore should not have leading empty lines", async ({
			expect,
		}) => {
			// Create a .git directory so gitignore will be created
			await mkdir(".git");

			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});

			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					outputDir: "dist",
					framework: new MockStaticFramework({ id: "static", name: "Static" }),
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			expect(readFileSync(".gitignore")).toMatchInlineSnapshot(`
				"# wrangler files
				.wrangler
				.dev.vars*
				!.dev.vars.example
				.env*
				!.env.example
				"
			`);
		});

		it("pre-existing gitignore with trailing newline gets one empty separator line", async ({
			expect,
		}) => {
			// Create gitignore with content ending in newline
			await writeFile(".gitignore", "node_modules\n");
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});

			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					outputDir: "dist",
					framework: new MockStaticFramework({ id: "static", name: "Static" }),
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			// When gitignore pre-existed with trailing newline, one empty line is added as separator
			expect(readFileSync(".gitignore")).toMatchInlineSnapshot(`
				"node_modules

				# wrangler files
				.wrangler
				.dev.vars*
				!.dev.vars.example
				.env*
				!.env.example
				"
			`);
		});

		it("allows users to edit the auto-detected settings", async ({
			expect,
		}) => {
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: true,
			});
			mockPrompt({
				text: "What do you want to name your Worker?",
				result: "edited-worker-name",
			});
			mockSelect({
				text: "What framework is your application using?",
				result: "static",
			});
			mockPrompt({
				text: "What directory contains your applications' output/asset files?",
				result: "dist",
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});
			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					configured: false,
					framework: new MockStaticFramework({ id: "static", name: "Static" }),
					workerName: "my-worker",
					outputDir: "dist",
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			expect(std.out.replaceAll(DEFAULT_COMPAT_DATE, "<default-date>"))
				.toMatchInlineSnapshot(`
					"
					Detected Project Settings:
					 - Worker Name: my-worker
					 - Framework: Static
					 - Output Directory: dist


					Updated Project Settings:
					 - Worker Name: edited-worker-name
					 - Framework: Static
					 - Output Directory: dist


					📄 Create wrangler.jsonc:
					  {
					    "$schema": "node_modules/wrangler/config-schema.json",
					    "name": "edited-worker-name",
					    "compatibility_date": "<default-date>",
					    "observability": {
					      "enabled": true
					    },
					    "assets": {
					      "directory": "dist"
					    }
					  }
					"
				`);

			expect(
				readFileSync("wrangler.jsonc").replaceAll(
					DEFAULT_COMPAT_DATE,
					"<default-date>"
				)
			).toMatchInlineSnapshot(`
				"{
				  "$schema": "node_modules/wrangler/config-schema.json",
				  "name": "edited-worker-name",
				  "compatibility_date": "<default-date>",
				  "observability": {
				    "enabled": true
				  },
				  "assets": {
				    "directory": "dist"
				  }
				}
				"
			`);
		});

		it(".assetsignore should contain Wrangler and Pages-equivalent entries when the detected outputDir is the project root", async ({
			expect,
		}) => {
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});

			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					// Detection reports the project root as the relative ".", never as an absolute path
					outputDir: ".",
					framework: new MockStaticFramework({ id: "static", name: "Static" }),
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			expect(readFileSync(".assetsignore")).toMatchInlineSnapshot(`
				"# wrangler files
				.wrangler
				.dev.vars*
				!.dev.vars.example
				.env*
				!.env.example
				/_worker.js
				/_routes.json
				/functions
				node_modules
				.git
				.DS_Store
				.npmrc
				"
			`);
		});

		it.for(["./", "absolute"])(
			".assetsignore should be written when outputDir is the project root given as %s",
			async (outputDirKind, { expect }) => {
				mockConfirm({
					text: "Do you want to modify these settings?",
					result: false,
				});
				mockConfirm({
					text: "Proceed with setup?",
					result: true,
				});

				await autoconfig.runAutoConfig(
					{
						projectPath: process.cwd(),
						workerName: "my-worker",
						configured: false,
						outputDir:
							outputDirKind === "absolute" ? process.cwd() : outputDirKind,
						framework: new MockStaticFramework({
							id: "static",
							name: "Static",
						}),
						packageManager: NpmPackageManager,
					},
					{ target: "wrangler", context }
				);

				expect(readFileSync(".assetsignore")).toContain(".env*");
				expect(readFileSync(".assetsignore")).toContain("/functions");
			}
		);

		it("pre-existing assetsignore with trailing newline gets one empty separator line", async ({
			expect,
		}) => {
			await writeFile(".assetsignore", "*.bak\n");
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});

			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					outputDir: ".",
					framework: new MockStaticFramework({ id: "static", name: "Static" }),
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			expect(readFileSync(".assetsignore")).toMatchInlineSnapshot(`
				"*.bak

				# wrangler files
				.wrangler
				.dev.vars*
				!.dev.vars.example
				.env*
				!.env.example
				/_worker.js
				/_routes.json
				/functions
				node_modules
				.git
				.DS_Store
				.npmrc
				"
			`);
		});

		it("pre-existing assetsignore entries are not duplicated", async ({
			expect,
		}) => {
			await writeFile(".assetsignore", "/functions\n.git\n.env*\n");
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});

			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					outputDir: ".",
					framework: new MockStaticFramework({ id: "static", name: "Static" }),
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			expect(readFileSync(".assetsignore")).toMatchInlineSnapshot(`
				"/functions
				.git
				.env*

				# wrangler files
				.wrangler
				.dev.vars*
				!.dev.vars.example
				!.env.example
				/_worker.js
				/_routes.json
				node_modules
				.DS_Store
				.npmrc
				"
			`);
		});

		it("the generated root .assetsignore makes the uploader skip what a Pages upload skips", async ({
			expect,
		}) => {
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});

			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					outputDir: ".",
					framework: new MockStaticFramework({ id: "static", name: "Static" }),
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			// Use the matcher the Workers assets uploader applies to each file path
			const { assetsIgnoreFunction } = await createAssetsIgnoreFunction(
				process.cwd()
			);
			const ignored = (path: string) => assetsIgnoreFunction(path);

			for (const path of [
				".env",
				".env.production",
				".dev.vars",
				".npmrc",
				".git/config",
				".wrangler/tmp/out.js",
				"functions/api/hello.js",
				"_worker.js",
				"_worker.js/index.js",
				"_routes.json",
				"node_modules/react/index.js",
				"packages/app/node_modules/react/index.js",
				"images/.DS_Store",
			]) {
				expect(ignored(path), path).toBe(true);
			}
			for (const path of [
				"index.html",
				"styles.css",
				".env.example",
				".dev.vars.example",
				"blog/functions/index.html",
				"docs/_routes.json",
				".well-known/security.txt",
			]) {
				expect(ignored(path), path).toBe(false);
			}
		});

		it("a pre-existing assetsignore that only lists .env still gets .env* so other env files are skipped", async ({
			expect,
		}) => {
			await writeFile(".assetsignore", ".env\n");
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});

			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					outputDir: ".",
					framework: new MockStaticFramework({ id: "static", name: "Static" }),
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			const { assetsIgnoreFunction } = await createAssetsIgnoreFunction(
				process.cwd()
			);
			for (const path of [".env", ".env.production", ".env.local"]) {
				expect(assetsIgnoreFunction(path), path).toBe(true);
			}
		});

		it("warns that root Pages server code will not be deployed", async ({
			expect,
		}) => {
			await mkdir("functions");
			await writeFile("_worker.js", "export default {}");
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});

			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					outputDir: ".",
					framework: new MockStaticFramework({ id: "static", name: "Static" }),
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			expect(std.warn).toContain(
				"`functions` and `_worker.js` in the project root will not be deployed"
			);
		});

		it("does not warn about Pages server code when the assets directory is not the root", async ({
			expect,
		}) => {
			await mkdir("functions");
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});

			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					outputDir: "public",
					framework: new MockStaticFramework({ id: "static", name: "Static" }),
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			expect(existsSync(".assetsignore")).toBe(false);
			expect(std.warn).not.toContain("will not be deployed");
		});

		it("does not write a root assetsignore or warn when the framework configures its own assets directory", async ({
			expect,
		}) => {
			await mkdir("functions");
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});

			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					outputDir: ".",
					framework: new MockFixedConfigFramework({
						workerConfig: { entrypoint: "./.output/server/index.mjs" },
						buildConfig: { assetsDirectory: "./.output/public/" },
					}),
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			expect(existsSync(".assetsignore")).toBe(false);
			expect(std.warn).not.toContain("will not be deployed");
		});

		it("writes a root assetsignore when the configured assets directory is the root, whatever the detected output directory", async ({
			expect,
		}) => {
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});

			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					outputDir: "public",
					framework: new MockFixedConfigFramework({
						workerConfig: {},
						buildConfig: { assetsDirectory: "./" },
					}),
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			expect(readFileSync(".assetsignore")).toContain(".env*");
		});

		it("does not warn about a root _worker.js when the project has a Worker entrypoint", async ({
			expect,
		}) => {
			await writeFile("_worker.js", "export default {}");
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});

			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					outputDir: ".",
					framework: new MockFixedConfigFramework({
						workerConfig: { entrypoint: "./_worker.js/index.js" },
						buildConfig: { assetsDirectory: "." },
					}),
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			expect(readFileSync(".assetsignore")).toContain("/_worker.js");
			expect(std.warn).not.toContain("will not be deployed");
		});

		it("errors if no output directory is specified in the autoconfig details", async ({
			expect,
		}) => {
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});

			await expect(
				autoconfig.runAutoConfig(
					{
						projectPath: process.cwd(),
						configured: false,
						framework: new MockStaticFramework({
							id: "static",
							name: "Static",
						}),
						workerName: "my-worker",
						outputDir: "",
						packageManager: NpmPackageManager,
					},
					{ target: "wrangler", context }
				)
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[AssertionError: The Output Directory is unexpectedly missing]`
			);
		});

		it("errors with Pages-specific message when framework is cf-pages", async ({
			expect,
		}) => {
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});

			await expect(
				autoconfig.runAutoConfig(
					{
						projectPath: process.cwd(),
						configured: false,
						framework: {
							id: "cloudflare-pages",
							name: "Cloudflare Pages",
							configure: async () => ({ workerConfig: {} }),
							isConfigured: () => false,
						} as unknown as Framework,
						workerName: "my-worker",
						outputDir: "dist",
						packageManager: NpmPackageManager,
					},
					{ target: "wrangler", context }
				)
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: The target project seems to be using Cloudflare Pages. Automatically migrating from a Pages project to Workers is not yet supported.]`
			);
		});

		it("errors with generic message when unsupported framework is not cf-pages", async ({
			expect,
		}) => {
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});

			await expect(
				autoconfig.runAutoConfig(
					{
						projectPath: process.cwd(),
						configured: false,
						framework: {
							id: "hono",
							name: "Hono",
							configure: async () => ({ workerConfig: {} }),
							isConfigured: () => false,
						} as unknown as Framework,
						workerName: "my-worker",
						outputDir: "dist",
						packageManager: NpmPackageManager,
					},
					{ target: "wrangler", context }
				)
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: The detected framework ("Hono") cannot be automatically configured.]`
			);
		});

		// Autoconfig always writes today's compatibility date, which is on or after
		// the date `nodejs_compat` became enabled by default in workerd. Specifying
		// the flag as well would be a validation error, so it must not be added, and
		// any framework-provided Node.js compatibility flag must be removed.
		describe("nodejs_compat compatibility flag", () => {
			it("should not add nodejs_compat when framework specifies no compatibility flags", async ({
				expect,
			}) => {
				mockConfirm({
					text: "Do you want to modify these settings?",
					result: false,
				});
				mockConfirm({
					text: "Proceed with setup?",
					result: true,
				});

				await autoconfig.runAutoConfig(
					{
						projectPath: process.cwd(),
						workerName: "my-worker",
						configured: false,
						outputDir: "dist",
						framework: {
							// "static" is used here because this test only exercises compatibility flag
							// merging behaviour. Note: Using "static" avoids the getFrameworkPackageInfo assert
							// for unknown framework ids while keeping the test focused on its intent.
							id: "static",
							name: "Static",
							configure: async () => ({
								workerConfig: {},
								buildConfig: { assetsDirectory: "dist" },
							}),
							isConfigured: () => false,
						} as unknown as Framework,
						packageManager: NpmPackageManager,
					},
					{ target: "wrangler", context }
				);

				const wranglerConfig = JSON.parse(readFileSync("wrangler.jsonc"));
				expect(wranglerConfig.compatibility_flags).toBeUndefined();
			});

			it("should preserve other compatibility flags", async ({ expect }) => {
				mockConfirm({
					text: "Do you want to modify these settings?",
					result: false,
				});
				mockConfirm({
					text: "Proceed with setup?",
					result: true,
				});

				await autoconfig.runAutoConfig(
					{
						projectPath: process.cwd(),
						workerName: "my-worker",
						configured: false,
						outputDir: "dist",
						framework: {
							// "static" is used here because this test only exercises compatibility flag
							// merging behaviour. Using "static" avoids the getFrameworkPackageInfo assert
							// for unknown framework ids while keeping the test focused on its intent.
							id: "static",
							name: "Static",
							configure: async () => ({
								workerConfig: {
									compatibilityFlags: ["global_fetch_strictly_public"],
								},
								buildConfig: { assetsDirectory: "dist" },
							}),
							isConfigured: () => false,
						} as unknown as Framework,
						packageManager: NpmPackageManager,
					},
					{ target: "wrangler", context }
				);

				const wranglerConfig = JSON.parse(readFileSync("wrangler.jsonc"));
				expect(wranglerConfig.compatibility_flags).toEqual([
					"global_fetch_strictly_public",
				]);
			});

			it("should remove a redundant nodejs_compat provided by the framework", async ({
				expect,
			}) => {
				mockConfirm({
					text: "Do you want to modify these settings?",
					result: false,
				});
				mockConfirm({
					text: "Proceed with setup?",
					result: true,
				});

				await autoconfig.runAutoConfig(
					{
						projectPath: process.cwd(),
						workerName: "my-worker",
						configured: false,
						outputDir: "dist",
						framework: {
							// "static" is used here because this test only exercises compatibility flag
							// merging behaviour. Using "static" avoids the getFrameworkPackageInfo assert
							// for unknown framework ids while keeping the test focused on its intent.
							id: "static",
							name: "Static",
							configure: async () => ({
								workerConfig: {
									compatibilityFlags: ["nodejs_compat"],
								},
								buildConfig: { assetsDirectory: "dist" },
							}),
							isConfigured: () => false,
						} as unknown as Framework,
						packageManager: NpmPackageManager,
					},
					{ target: "wrangler", context }
				);

				const wranglerConfig = JSON.parse(readFileSync("wrangler.jsonc"));
				expect(wranglerConfig.compatibility_flags).toBeUndefined();
			});

			it("should remove nodejs_als while preserving other flags", async ({
				expect,
			}) => {
				mockConfirm({
					text: "Do you want to modify these settings?",
					result: false,
				});
				mockConfirm({
					text: "Proceed with setup?",
					result: true,
				});

				await autoconfig.runAutoConfig(
					{
						projectPath: process.cwd(),
						workerName: "my-worker",
						configured: false,
						outputDir: "dist",
						framework: {
							id: "static",
							name: "Nodejs Als Framework",
							configure: async () => ({
								workerConfig: {
									compatibilityFlags: ["nodejs_als", "some_other_flag"],
								},
								buildConfig: { assetsDirectory: "dist" },
							}),
							isConfigured: () => false,
						} as unknown as Framework,
						packageManager: NpmPackageManager,
					},
					{ target: "wrangler", context }
				);

				const wranglerConfig = JSON.parse(readFileSync("wrangler.jsonc"));
				// nodejs_als should be removed and some_other_flag preserved
				expect(wranglerConfig.compatibility_flags).toEqual(["some_other_flag"]);
			});
		});

		it("validateFrameworkVersion is called before configure for a supported framework", async ({
			expect,
		}) => {
			mockConfirm({
				text: "Do you want to modify these settings?",
				result: false,
			});
			mockConfirm({
				text: "Proceed with setup?",
				result: true,
			});

			// Mock getInstalledPackageVersion to return a valid version so that
			// validateFrameworkVersion does not throw
			vi.mocked(getInstalledPackageVersion).mockReturnValue("5.0.0");

			const framework = new MockAstroFramework({ id: "astro", name: "Astro" });

			const callOrder: string[] = [];
			vi.spyOn(framework, "validateFrameworkVersion").mockImplementation(() => {
				callOrder.push("validateFrameworkVersion");
			});
			vi.spyOn(framework, "configure").mockImplementation(async () => {
				callOrder.push("configure");
				return {
					workerConfig: {},
					buildConfig: { assetsDirectory: "dist" },
				};
			});

			await autoconfig.runAutoConfig(
				{
					projectPath: process.cwd(),
					workerName: "my-worker",
					configured: false,
					outputDir: "dist",
					framework,
					packageManager: NpmPackageManager,
				},
				{ target: "wrangler", context }
			);

			// configure is called twice: once as a dry-run (to build the summary) and
			// once for real. validateFrameworkVersion must precede both.
			expect(callOrder).toEqual([
				"validateFrameworkVersion",
				"configure",
				"configure",
			]);
		});
	});
});
