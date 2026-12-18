import { existsSync, readFileSync } from "node:fs";
import * as cliPackages from "@cloudflare/cli-shared-helpers/packages";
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
import { getDetailsForAutoConfig } from "../../src/details";
import {
	isVoidProject,
	Void,
	VOID_CF_BUILD_ERROR,
} from "../../src/frameworks/void";
import { runAutoConfig } from "../../src/run";
import { createMockContext } from "../helpers/mock-context";
import type { PackageManager } from "@cloudflare/workers-utils";

const VOID_PACKAGE_JSON = JSON.stringify({
	name: "my-void-app",
	scripts: { build: "vp build", dev: "vp dev" },
	devDependencies: { void: "^1.14.0", vite: "^8.0.0", "vite-plus": "^0.1.0" },
});

const VOID_VITE_CONFIG = `import { defineConfig } from "vite";
import { voidPlugin } from "void";

export default defineConfig({ plugins: [voidPlugin()] });
`;

const VOID_APP = {
	"package.json": VOID_PACKAGE_JSON,
	"package-lock.json": JSON.stringify({ lockfileVersion: 3 }),
	"vite.config.ts": VOID_VITE_CONFIG,
	"void.config.ts": `import { defineConfig } from "void/config";\n\nexport default defineConfig({});\n`,
	"routes/api/hello.ts": "export const GET = () => 'Hello';\n",
	"node_modules/void/package.json": JSON.stringify({
		name: "void",
		version: "1.14.0",
	}),
	"node_modules/vite/package.json": JSON.stringify({
		name: "vite",
		version: "8.0.0",
	}),
};

function getOptions(packageManager: PackageManager) {
	return {
		target: "wrangler" as const,
		projectPath: "/project",
		workerName: "my-void-app",
		outputDir: "dist",
		dryRun: false,
		packageManager,
		isWorkspaceRoot: false,
		context: createMockContext(),
	};
}

describe("Void framework configure()", () => {
	it.for([
		[NpmPackageManager, "npx void deploy --platform cloudflare"],
		[PnpmPackageManager, "pnpm void deploy --platform cloudflare"],
	] as const)(
		"deploys with `void deploy` through %s's runner",
		([packageManager, deployCommand], { expect }) => {
			const framework = new Void({ id: "void", name: "Void" });

			expect(framework.configure(getOptions(packageManager))).toEqual({
				workerConfig: null,
				deployedByFramework: true,
				deployCommandOverride: deployCommand,
				versionCommandOverride: null,
			});
		}
	);
});

describe("isVoidProject()", () => {
	runInTempDir();

	it("detects a Void app by its void.config.ts", async ({ expect }) => {
		await seed({
			"package.json": VOID_PACKAGE_JSON,
			"void.config.ts": "export default {};\n",
		});

		expect(isVoidProject(process.cwd())).toBe(true);
	});

	it("detects a Void app by its legacy void.json", async ({ expect }) => {
		await seed({ "package.json": VOID_PACKAGE_JSON, "void.json": "{}" });

		expect(isVoidProject(process.cwd())).toBe(true);
	});

	it("detects a Void app by the voidPlugin() in its Vite config", async ({
		expect,
	}) => {
		await seed({
			"package.json": VOID_PACKAGE_JSON,
			"vite.config.ts": VOID_VITE_CONFIG,
		});

		expect(isVoidProject(process.cwd())).toBe(true);
	});

	it("detects an Astro app that adds voidPlugin() in its Astro config", async ({
		expect,
	}) => {
		await seed({
			"package.json": JSON.stringify({
				devDependencies: { astro: "^7.0.0", void: "^1.14.0" },
			}),
			"astro.config.mjs": `import { defineConfig } from "astro/config";
import { voidPlugin } from 'void';

export default defineConfig({ vite: { plugins: [voidPlugin()] } });
`,
		});

		expect(isVoidProject(process.cwd())).toBe(true);
	});

	it.for([
		[
			"vite.config.cjs",
			`const { voidPlugin } = require("void");\n\nmodule.exports = { plugins: [voidPlugin()] };\n`,
		],
		[
			"vite.config.ts",
			`export default async () => ({ plugins: [(await import("void")).voidPlugin()] });\n`,
		],
	] as const)(
		"detects a Void app that loads `void` in %s",
		async ([file, contents], { expect }) => {
			await seed({ "package.json": VOID_PACKAGE_JSON, [file]: contents });

			expect(isVoidProject(process.cwd())).toBe(true);
		}
	);

	it.for([
		[
			"a commented-out import",
			`import { defineConfig } from "vite";\n// import { voidPlugin } from "void";\n\nexport default defineConfig({});\n`,
		],
		[
			"an import in a string",
			`import { defineConfig } from "vite";\n\nconst example = 'import { voidPlugin } from "void"';\n\nexport default defineConfig({});\n`,
		],
	] as const)(
		"ignores a Vite config with %s of `void`",
		async ([, viteConfig], { expect }) => {
			await seed({
				"package.json": VOID_PACKAGE_JSON,
				"vite.config.ts": viteConfig,
			});

			expect(isVoidProject(process.cwd())).toBe(false);
		}
	);

	it("ignores a project that depends on `void` without using Void", async ({
		expect,
	}) => {
		await seed({
			"package.json": JSON.stringify({ dependencies: { void: "^0.1.6" } }),
			"vite.config.ts": `import { defineConfig } from "vite";\n\nexport default defineConfig({});\n`,
		});

		expect(isVoidProject(process.cwd())).toBe(false);
	});

	it("ignores a project with a void.config.ts that doesn't depend on `void`", async ({
		expect,
	}) => {
		await seed({
			"package.json": JSON.stringify({ devDependencies: { vite: "^8.0.0" } }),
			"void.config.ts": "export default {};\n",
		});

		expect(isVoidProject(process.cwd())).toBe(false);
	});

	it("ignores a project whose package.json can't be read", async ({
		expect,
	}) => {
		await seed({ "package.json": "{", "void.config.ts": "" });

		expect(isVoidProject(process.cwd())).toBe(false);
	});
});

describe("Void autoconfig", () => {
	runInTempDir();
	const std = mockConsoleMethods();

	beforeEach(() => {
		vi.spyOn(cliPackages, "installPackages").mockResolvedValue();
		vi.spyOn(cliPackages, "installWrangler").mockResolvedValue();
	});

	it("detects a Void app with no build command", async ({ expect }) => {
		await seed(VOID_APP);

		const details = await getDetailsForAutoConfig({
			target: "wrangler",
			context: createMockContext(),
		});

		expect(details).toMatchObject({
			configured: false,
			framework: { id: "void", name: "Void" },
			buildCommand: undefined,
			outputDir: "dist",
		});
	});

	it("detects a Nuxt app that uses Void as Void in CI", async ({ expect }) => {
		const { "vite.config.ts": _viteConfig, ...nuxtApp } = VOID_APP;
		await seed({
			...nuxtApp,
			"package.json": JSON.stringify({
				name: "my-nuxt-app",
				scripts: { build: "nuxt build" },
				devDependencies: { nuxt: "^4.0.0", vite: "^8.0.0", void: "^1.14.0" },
			}),
			"nuxt.config.ts": `import { voidPlugin } from "void";\n\nexport default defineNuxtConfig({ vite: { plugins: [voidPlugin()] } });\n`,
		});

		const details = await getDetailsForAutoConfig({
			target: "wrangler",
			context: createMockContext({ isNonInteractiveOrCI: () => true }),
		});

		expect(details).toMatchObject({
			framework: { id: "void" },
			buildCommand: undefined,
		});
	});

	it("reports Void's deploy command without changing the project", async ({
		expect,
	}) => {
		await seed({ ...VOID_APP, ".gitignore": "node_modules\n" });
		const context = createMockContext();
		vi.mocked(context.dialogs.confirm).mockResolvedValue(false);
		const details = await getDetailsForAutoConfig({
			target: "wrangler",
			context,
		});

		const summary = await runAutoConfig(details, {
			target: "wrangler",
			context,
		});

		expect(summary).toMatchObject({
			frameworkId: "void",
			scripts: {},
			buildCommand: undefined,
			deployCommand: "npx void deploy --platform cloudflare",
			wranglerConfig: undefined,
		});
		expect(summary.versionCommand).toBeUndefined();
		expect(readFileSync("package.json", "utf8")).toBe(VOID_PACKAGE_JSON);
		expect(readFileSync(".gitignore", "utf8")).toBe("node_modules\n");
		expect(existsSync("wrangler.jsonc")).toBe(false);
		expect(cliPackages.installPackages).not.toHaveBeenCalled();
		expect(cliPackages.installWrangler).not.toHaveBeenCalled();
		expect(context.runCommand).not.toHaveBeenCalled();
		expect(context.dialogs.confirm).not.toHaveBeenCalledWith(
			"Proceed with setup?"
		);
		expect(std.out).not.toContain("Install packages");
		expect(std.out).not.toContain("Update package.json scripts");
		expect(std.out).toContain(
			"Void builds, provisions and deploys this app with `void deploy --platform cloudflare`"
		);
	});

	it("reports Void's deploy command before dependencies are installed", async ({
		expect,
	}) => {
		const { "node_modules/void/package.json": _void, ...freshCheckout } =
			VOID_APP;
		await seed(freshCheckout);
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({
			target: "wrangler",
			context,
		});

		const summary = await runAutoConfig(details, {
			target: "wrangler",
			context,
			dryRun: true,
		});

		expect(summary).toMatchObject({
			frameworkId: "void",
			deployCommand: "npx void deploy --platform cloudflare",
		});
	});

	it("refuses an installed Void older than 1.0.0", async ({ expect }) => {
		await seed({
			...VOID_APP,
			"node_modules/void/package.json": JSON.stringify({
				name: "void",
				version: "0.1.6",
			}),
		});
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({
			target: "wrangler",
			context,
		});

		await expect(
			runAutoConfig(details, { target: "wrangler", context, dryRun: true })
		).rejects.toThrow("Please update the Void version to at least");
	});

	it("refuses to set up a Void app for cf", async ({ expect }) => {
		await seed(VOID_APP);
		const context = createMockContext();
		const details = await getDetailsForAutoConfig({ target: "cf", context });

		expect(details).toMatchObject({
			framework: { id: "void" },
			cfBuildError: VOID_CF_BUILD_ERROR,
		});
		await expect(
			runAutoConfig(details, { target: "cf", context })
		).rejects.toThrow(VOID_CF_BUILD_ERROR);
		expect(existsSync("cloudflare.config.ts")).toBe(false);
		expect(cliPackages.installPackages).not.toHaveBeenCalled();
	});
});
