import * as fs from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as cliPackages from "@cloudflare/cli-shared-helpers/packages";
import { NpmPackageManager } from "@cloudflare/workers-utils";
import {
	mockConsoleMethods,
	runInTempDir,
	seed,
} from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, it, vi } from "vitest";
import {
	confirmAutoConfigDetails,
	getDetailsForAutoConfig,
} from "../../src/details";
import { Angular } from "../../src/frameworks/angular";
import { runAutoConfig } from "../../src/run";
import { createMockContext } from "../helpers/mock-context";
import type { AutoConfigFrameworkPackageInfo } from "../../src/frameworks";
const context = createMockContext();

const BASE_OPTIONS = {
	target: "wrangler" as const,
	projectPath: process.cwd(),
	workerName: "my-angular-app",
	outputDir: "dist/my-angular-app/",
	dryRun: false,
	packageManager: NpmPackageManager,
	isWorkspaceRoot: false,
	context,
};

const ANGULAR_PACKAGE_INFO: AutoConfigFrameworkPackageInfo = {
	name: "@angular/core",
	minimumVersion: "19.0.0",
	maximumKnownMajorVersion: "22",
};

async function mockAngularCoreVersion(version: string) {
	const pkgDir = resolve("node_modules/@angular/core");
	await mkdir(pkgDir, { recursive: true });
	await writeFile(
		resolve(pkgDir, "package.json"),
		JSON.stringify({ name: "@angular/core", version })
	);
}

describe("Angular static site detection", () => {
	runInTempDir();
	mockConsoleMethods();

	async function seedApp(
		build: Record<string, unknown>,
		targetsKey: "architect" | "targets" = "architect"
	) {
		const angularJson = JSON.stringify({
			projects: {
				app: {
					projectType: "application",
					sourceRoot: "src",
					[targetsKey]: {
						build: {
							builder: "@angular-devkit/build-angular:application",
							options: { browser: "src/main.ts" },
							...build,
						},
					},
				},
			},
		});
		await seed({
			"package.json": JSON.stringify({
				devDependencies: { "@angular/cli": "^19.0.0" },
			}),
			"package-lock.json": "{}",
			"angular.json": angularJson,
		});
		return angularJson;
	}

	it("recognizes a build defined under targets instead of architect", async ({
		expect,
	}) => {
		await seedApp({}, "targets");
		const details = await getDetailsForAutoConfig({ context });
		expect(details.staticSite?.outputDir).toBe("dist/app/browser");
	});

	it.for([
		{ input: "src/shell.html" },
		{ input: "src/shell.html", output: "./index.html" },
		{ input: "src/shell.html", output: "/index.html" },
	])(
		"allows the default browser entry point and a root index from %j",
		async (index, { expect }) => {
			await seedApp({
				builder: "@angular/build:application",
				options: { tsConfig: "tsconfig.app.json", index },
			});
			await seed({ "src/main.ts": "", "src/shell.html": "<app-root />" });
			const details = await getDetailsForAutoConfig({ context });
			expect(details.staticSite).toEqual({
				outputDir: "dist/app/browser",
				buildCommand: "ng build",
			});
		}
	);

	it.for([
		{ builder: "@angular/build", version: "19.0.2", supported: false },
		{ builder: "@angular/build", version: "19.0.3", supported: true },
		{
			builder: "@angular-devkit/build-angular",
			version: "19.0.2",
			supported: false,
		},
		{
			builder: "@angular-devkit/build-angular",
			version: "19.0.3",
			supported: true,
		},
		{ builder: "@angular/build", version: undefined, supported: false },
	])(
		"only accepts nested index outputs when $builder@$version emits a root index.html",
		async ({ builder, version, supported }, { expect }) => {
			await seedApp({
				builder: `${builder}:application`,
				options: {
					browser: "src/main.ts",
					index: { input: "src/index.html", output: "nested/index.html" },
				},
			});
			if (version) {
				await seed({
					[`node_modules/${builder}/package.json`]: JSON.stringify({
						name: builder,
						version,
					}),
				});
			}
			const details = await getDetailsForAutoConfig({ context });
			expect(details.staticSite !== undefined).toBe(supported);
		}
	);

	it.for([
		{ outputPath: "site", expected: "site/browser" },
		{ outputPath: "site/", expected: "site/browser" },
		{ outputPath: { base: "site", browser: "app" }, expected: "site/app" },
		{ outputPath: { base: "site", browser: "" }, expected: "site" },
		{ outputPath: { base: "site", browser: "." }, expected: "site" },
	])(
		"uses the browser directory for $outputPath",
		async ({ outputPath, expected }, { expect }) => {
			await seedApp({
				options: { browser: "src/main.ts", ssr: false, outputPath },
			});
			const details = await getDetailsForAutoConfig({ context });
			expect(details.staticSite?.outputDir).toBe(expected);
		}
	);

	it("reads Angular JSONC and applies the default build configuration", async ({
		expect,
	}) => {
		const angularJson = await seedApp({
			options: { browser: "src/main.ts", localize: true, index: false },
			defaultConfiguration: "production",
			configurations: {
				production: {
					outputPath: "production",
					localize: false,
					index: "src/index.html",
				},
			},
		});
		await writeFile("angular.json", `// Angular workspace\n${angularJson}`);
		const details = await getDetailsForAutoConfig({ context });
		expect(details.devCommand).toBe("ng serve");
		expect(details.staticSite?.outputDir).toBe("production/browser");
	});

	it("preserves other framework matches when angular.json contains comments", async ({
		expect,
	}) => {
		const angularJson = await seedApp({});
		await seed({
			"angular.json": `// Angular workspace\n${angularJson}`,
			"package.json": JSON.stringify({
				devDependencies: { "@angular/cli": "22", astro: "5" },
			}),
		});
		await expect(
			getDetailsForAutoConfig({
				context: createMockContext({ isNonInteractiveOrCI: () => true }),
			})
		).rejects.toThrow(
			/multiple frameworks were found: (Angular, Astro|Astro, Angular)/
		);
	});

	it.for([
		{ builder: "custom:application" },
		{ defaultConfiguration: ["production"] },
		{ options: { browser: "" } },
		{ options: { browser: false } },
		{ options: { tsConfig: "tsconfig.app.json", server: "src/server.ts" } },
		{ options: { browser: "src/main.ts", index: false } },
		{ options: { browser: "src/main.ts", index: "src/other.html" } },
		{ options: { browser: "src/main.ts", localize: ["fr", "de"] } },
		{
			defaultConfiguration: "production",
			configurations: { production: { localize: true } },
		},
		{
			defaultConfiguration: "production",
			configurations: {
				production: { index: { input: "src/index.html", output: "app.html" } },
			},
		},
		{ options: { browser: "src/main.ts", ssr: true } },
		{ options: { browser: "src/main.ts", server: "src/main.server.ts" } },
		{ options: { browser: "src/main.ts", outputMode: "server" } },
		{ options: { browser: "src/main.ts", prerender: true } },
		{ options: { browser: "src/main.ts", appShell: true } },
		{ options: { browser: "src/main.ts", outputPath: "../outside" } },
		{ options: { outputPath: { base: "site", browser: ".." } } },
		{ options: { browser: "src/main.ts", outputPath: "dist/$NAME" } },
		{
			defaultConfiguration: "production",
			configurations: { production: { ssr: { entry: "src/server.ts" } } },
		},
	])(
		"keeps unsupported builds out of cf's static setup: %j",
		async (build, { expect }) => {
			const angularJson = await seedApp(build);
			await seed({ "src/server.ts": "original server" });
			const details = await getDetailsForAutoConfig({ context });
			expect(details.staticSite).toBeUndefined();
			await expect(
				runAutoConfig(details, { context, skipConfirmations: true })
			).rejects.toThrow("You can still use Wrangler");
			expect(fs.readFileSync("angular.json", "utf8")).toBe(angularJson);
			expect(fs.readFileSync("src/server.ts", "utf8")).toBe("original server");
			expect(fs.existsSync("cloudflare.config.ts")).toBe(false);
		}
	);

	it("does not choose one project from a multi-project workspace", async ({
		expect,
	}) => {
		const { projects } = JSON.parse(await seedApp({}));
		await writeFile(
			"angular.json",
			JSON.stringify({ projects: { ...projects, other: projects.app } })
		);
		const details = await getDetailsForAutoConfig({ context });
		expect(details.framework?.id).toBe("angular");
		expect(details.staticSite).toBeUndefined();
	});

	it.for([
		{
			file: "wrangler.jsonc",
			config: JSON.stringify({ main: "src/worker.ts" }),
		},
		{
			file: "wrangler.config.ts",
			config: 'export default { main: "src/worker.ts" };',
		},
	])(
		"does not replace a Worker configured in $file with static assets",
		async ({ file, config }, { expect }) => {
			await seedApp({});
			await seed({ [file]: config });
			const details = await getDetailsForAutoConfig({ context });
			expect(details.framework?.id).toBe("angular");
			expect(details.staticSite).toBeUndefined();
			const editContext = createMockContext();
			vi.mocked(editContext.dialogs.select).mockResolvedValue("angular");
			const updated = await confirmAutoConfigDetails(details, editContext);
			expect(updated.staticSite).toBeUndefined();
			await expect(
				runAutoConfig(updated, { context, skipConfirmations: true })
			).rejects.toThrow("You can still use Wrangler");
			expect(fs.existsSync("cloudflare.config.ts")).toBe(false);
			expect(fs.readFileSync(file, "utf8")).toBe(config);
		}
	);

	it("leaves Wrangler's own Angular setup in charge", async ({ expect }) => {
		await seedApp({ options: { browser: "src/main.ts", outputPath: "site" } });
		const details = await getDetailsForAutoConfig({
			context,
			target: "wrangler",
		});
		expect(details.framework?.id).toBe("angular");
		expect(details.staticSite).toBeUndefined();
		expect(details.outputDir).toBe(join("site", "browser"));
	});
});

describe("Angular framework configure()", () => {
	runInTempDir();

	let installSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		installSpy = vi
			.spyOn(cliPackages, "installPackages")
			.mockImplementation(async () => {});
	});

	describe("non-SSR (SPA) project", () => {
		beforeEach(async () => {
			/** Minimal angular.json for a non-SSR (SPA) project — no `ssr` field */
			const NON_SSR_ANGULAR_JSON = {
				projects: {
					"my-angular-app": {
						architect: {
							build: {
								options: {
									browser: "src/main.ts",
									tsConfig: "tsconfig.app.json",
									assets: [{ glob: "**/*", input: "public" }],
									styles: ["src/styles.css"],
								},
							},
						},
					},
				},
			};

			await writeFile(
				resolve("angular.json"),
				JSON.stringify(NON_SSR_ANGULAR_JSON, null, 2)
			);
			await mkdir(resolve("src"), { recursive: true });
		});

		it("returns assets-only configuration", async ({ expect }) => {
			const framework = new Angular({ id: "angular", name: "Angular" });
			const result = await framework.configure(BASE_OPTIONS);

			expect(result).toEqual({
				buildTool: "wrangler",
				assets: { directory: "dist/my-angular-app/" },
			});
		});

		it("does not support Cloudflare modes", ({ expect }) => {
			const framework = new Angular({ id: "angular", name: "Angular" });

			expect(framework.supportsMode).toBe(false);
		});

		it("sets configurationDescription for SPA", async ({ expect }) => {
			const framework = new Angular({ id: "angular", name: "Angular" });
			await framework.configure(BASE_OPTIONS);

			expect(framework.configurationDescription).toBe(
				"Configuring Angular SPA project (assets only)"
			);
		});

		it("does not install additional dependencies", async ({ expect }) => {
			const framework = new Angular({ id: "angular", name: "Angular" });
			await framework.configure(BASE_OPTIONS);

			expect(installSpy).not.toHaveBeenCalled();
		});

		it("does not create src/server.ts", async ({ expect }) => {
			const { existsSync } = await import("node:fs");
			const framework = new Angular({ id: "angular", name: "Angular" });
			await framework.configure(BASE_OPTIONS);

			expect(existsSync(resolve("src/server.ts"))).toBe(false);
		});

		it("does not modify angular.json", async ({ expect }) => {
			const { readFileSync } = await import("node:fs");
			const framework = new Angular({ id: "angular", name: "Angular" });
			await framework.configure(BASE_OPTIONS);

			const angularJson = JSON.parse(
				readFileSync(resolve("angular.json"), "utf8")
			);
			// outputMode and outputPath should not have been set
			expect(
				angularJson.projects["my-angular-app"].architect.build.options
					.outputMode
			).toBeUndefined();
			expect(
				angularJson.projects["my-angular-app"].architect.build.options
					.outputPath
			).toBeUndefined();
		});

		it("skips side effects in dryRun mode", async ({ expect }) => {
			const framework = new Angular({ id: "angular", name: "Angular" });
			const result = await framework.configure({
				...BASE_OPTIONS,
				dryRun: true,
			});

			expect(result).toEqual({
				buildTool: "wrangler",
				assets: { directory: "dist/my-angular-app/" },
			});
			expect(installSpy).not.toHaveBeenCalled();
		});
	});

	describe("project with ssr: false", () => {
		beforeEach(async () => {
			/** angular.json for a project with SSR explicitly set to false */
			const SSR_FALSE_ANGULAR_JSON = {
				projects: {
					"my-angular-app": {
						architect: {
							build: {
								options: {
									browser: "src/main.ts",
									tsConfig: "tsconfig.app.json",
									assets: [],
									styles: [],
									ssr: false,
								},
							},
						},
					},
				},
			};

			await writeFile(
				resolve("angular.json"),
				JSON.stringify(SSR_FALSE_ANGULAR_JSON, null, 2)
			);
			await mkdir(resolve("src"), { recursive: true });
		});

		it("returns assets-only configuration when ssr is false", async ({
			expect,
		}) => {
			const framework = new Angular({ id: "angular", name: "Angular" });
			const result = await framework.configure(BASE_OPTIONS);

			expect(result).toEqual({
				buildTool: "wrangler",
				assets: { directory: "dist/my-angular-app/" },
			});
		});

		it("sets SPA configurationDescription when ssr is false", async ({
			expect,
		}) => {
			const framework = new Angular({ id: "angular", name: "Angular" });
			await framework.configure(BASE_OPTIONS);

			expect(framework.configurationDescription).toBe(
				"Configuring Angular SPA project (assets only)"
			);
		});
	});

	describe("project with ssr: true (boolean shorthand)", () => {
		beforeEach(async () => {
			/** angular.json for a project with SSR enabled via the `true` boolean shorthand */
			const SSR_TRUE_ANGULAR_JSON = {
				projects: {
					"my-angular-app": {
						architect: {
							build: {
								options: {
									browser: "src/main.ts",
									tsConfig: "tsconfig.app.json",
									assets: [],
									styles: [],
									ssr: true,
								},
							},
						},
					},
				},
			};

			await writeFile(
				resolve("angular.json"),
				JSON.stringify(SSR_TRUE_ANGULAR_JSON, null, 2)
			);
			await mkdir(resolve("src"), { recursive: true });
		});

		it("returns SSR configuration without crashing", async ({ expect }) => {
			await mockAngularCoreVersion("21.0.0");
			const framework = new Angular({ id: "angular", name: "Angular" });
			framework.validateFrameworkVersion(
				process.cwd(),
				ANGULAR_PACKAGE_INFO,
				context
			);
			const result = await framework.configure(BASE_OPTIONS);

			expect(result).toEqual({
				buildTool: "wrangler",
				entrypoint: "./dist/server/server.mjs",
				assets: { directory: "dist/my-angular-app/browser", binding: "ASSETS" },
			});
		});

		it("sets experimentalPlatform in angular.json when ssr was true (Angular <22)", async ({
			expect,
		}) => {
			const { readFileSync } = await import("node:fs");
			await mockAngularCoreVersion("21.0.0");
			const framework = new Angular({ id: "angular", name: "Angular" });
			framework.validateFrameworkVersion(
				process.cwd(),
				ANGULAR_PACKAGE_INFO,
				context
			);
			await framework.configure(BASE_OPTIONS);

			const angularJson = JSON.parse(
				readFileSync(resolve("angular.json"), "utf8")
			);
			const options =
				angularJson.projects["my-angular-app"].architect.build.options;
			// The boolean `true` should have been promoted to an object
			expect(typeof options.ssr).toBe("object");
			expect(options.ssr.experimentalPlatform).toBe("neutral");
		});

		it("sets platform in angular.json when ssr was true (Angular >=22)", async ({
			expect,
		}) => {
			const { readFileSync } = await import("node:fs");
			await mockAngularCoreVersion("22.0.0");
			const framework = new Angular({ id: "angular", name: "Angular" });
			framework.validateFrameworkVersion(
				process.cwd(),
				ANGULAR_PACKAGE_INFO,
				context
			);
			await framework.configure(BASE_OPTIONS);

			const angularJson = JSON.parse(
				readFileSync(resolve("angular.json"), "utf8")
			);
			const options =
				angularJson.projects["my-angular-app"].architect.build.options;
			expect(typeof options.ssr).toBe("object");
			expect(options.ssr.platform).toBe("neutral");
		});
	});

	describe("SSR project", () => {
		beforeEach(async () => {
			/** angular.json for a project with SSR enabled (object value) */
			const SSR_ANGULAR_JSON = {
				projects: {
					"my-angular-app": {
						architect: {
							build: {
								options: {
									browser: "src/main.ts",
									tsConfig: "tsconfig.app.json",
									assets: [],
									styles: [],
									ssr: {
										entry: "src/server.ts",
									},
								},
							},
						},
					},
				},
			};

			await writeFile(
				resolve("angular.json"),
				JSON.stringify(SSR_ANGULAR_JSON, null, 2)
			);
			await mkdir(resolve("src"), { recursive: true });
		});

		it("returns SSR configuration with an entrypoint and assets", async ({
			expect,
		}) => {
			await mockAngularCoreVersion("21.0.0");
			const framework = new Angular({ id: "angular", name: "Angular" });
			framework.validateFrameworkVersion(
				process.cwd(),
				ANGULAR_PACKAGE_INFO,
				context
			);
			const result = await framework.configure(BASE_OPTIONS);

			expect(result).toEqual({
				buildTool: "wrangler",
				entrypoint: "./dist/server/server.mjs",
				assets: { directory: "dist/my-angular-app/browser", binding: "ASSETS" },
			});
		});

		it("sets SSR configurationDescription", async ({ expect }) => {
			await mockAngularCoreVersion("21.0.0");
			const framework = new Angular({ id: "angular", name: "Angular" });
			framework.validateFrameworkVersion(
				process.cwd(),
				ANGULAR_PACKAGE_INFO,
				context
			);
			await framework.configure(BASE_OPTIONS);

			expect(framework.configurationDescription).toBe(
				"Configuring project for Angular"
			);
		});

		it("sets experimentalPlatform in angular.json (Angular <22)", async ({
			expect,
		}) => {
			const { readFileSync } = await import("node:fs");
			await mockAngularCoreVersion("21.0.0");
			const framework = new Angular({ id: "angular", name: "Angular" });
			framework.validateFrameworkVersion(
				process.cwd(),
				ANGULAR_PACKAGE_INFO,
				context
			);
			await framework.configure(BASE_OPTIONS);

			const angularJson = JSON.parse(
				readFileSync(resolve("angular.json"), "utf8")
			);
			const options =
				angularJson.projects["my-angular-app"].architect.build.options;
			expect(options.outputMode).toBe("server");
			expect(options.outputPath).toBe("dist");
			expect(options.ssr.experimentalPlatform).toBe("neutral");
		});

		it("sets platform in angular.json (Angular >=22)", async ({ expect }) => {
			const { readFileSync } = await import("node:fs");
			await mockAngularCoreVersion("22.0.0");
			const framework = new Angular({ id: "angular", name: "Angular" });
			framework.validateFrameworkVersion(
				process.cwd(),
				ANGULAR_PACKAGE_INFO,
				context
			);
			await framework.configure(BASE_OPTIONS);

			const angularJson = JSON.parse(
				readFileSync(resolve("angular.json"), "utf8")
			);
			const options =
				angularJson.projects["my-angular-app"].architect.build.options;
			expect(options.outputMode).toBe("server");
			expect(options.outputPath).toBe("dist");
			expect(options.ssr.platform).toBe("neutral");
		});

		it("creates src/server.ts", async ({ expect }) => {
			const { existsSync } = await import("node:fs");
			await mockAngularCoreVersion("21.0.0");
			const framework = new Angular({ id: "angular", name: "Angular" });
			framework.validateFrameworkVersion(
				process.cwd(),
				ANGULAR_PACKAGE_INFO,
				context
			);
			await framework.configure(BASE_OPTIONS);

			expect(existsSync(resolve("src/server.ts"))).toBe(true);
		});

		it("installs additional dependencies", async ({ expect }) => {
			await mockAngularCoreVersion("21.0.0");
			const framework = new Angular({ id: "angular", name: "Angular" });
			framework.validateFrameworkVersion(
				process.cwd(),
				ANGULAR_PACKAGE_INFO,
				context
			);
			await framework.configure(BASE_OPTIONS);

			expect(installSpy).toHaveBeenCalledWith(
				NpmPackageManager.type,
				["xhr2"],
				expect.objectContaining({ dev: true })
			);
		});

		it("skips side effects in dryRun mode", async ({ expect }) => {
			const { existsSync } = await import("node:fs");
			const framework = new Angular({ id: "angular", name: "Angular" });
			const result = await framework.configure({
				...BASE_OPTIONS,
				dryRun: true,
			});

			// Config is still returned
			expect(result).toHaveProperty("entrypoint");
			// But side effects are skipped
			expect(existsSync(resolve("src/server.ts"))).toBe(false);
			expect(installSpy).not.toHaveBeenCalled();
		});
	});
});

describe("Angular framework configureStaticSite()", () => {
	it("leaves routing to the project's Wrangler config", ({ expect }) => {
		const framework = new Angular({ id: "angular", name: "Angular" });
		const options = { ...BASE_OPTIONS, target: "cf" as const };
		expect(
			framework.configureStaticSite(options).assets?.notFoundHandling
		).toBe("single-page-application");
		expect(
			framework.configureStaticSite({
				...options,
				wranglerConfig: { configPath: "wrangler.jsonc" },
			}).assets?.notFoundHandling
		).toBeUndefined();
	});
});
