import assert from "node:assert";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
	DEFAULT_COMPAT_DATE,
	NpmPackageManager,
} from "@cloudflare/workers-utils";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { describe, it } from "vitest";
import { AutoConfigFrameworkConfigurationError } from "../../src/errors";
import { getFrameworkPackageInfo } from "../../src/frameworks/all-frameworks";
import { Analog } from "../../src/frameworks/analog";
import { createMockContext } from "../helpers/mock-context";

function configureAnalog(version: string, dryRun = false) {
	const packagePath = "node_modules/@analogjs/platform";
	mkdirSync(packagePath, { recursive: true });
	writeFileSync(
		`${packagePath}/package.json`,
		JSON.stringify({ name: "@analogjs/platform", version })
	);
	const projectPath = process.cwd();
	const context = createMockContext();
	const framework = new Analog({ id: "analog", name: "Analog" });
	const packageInfo = getFrameworkPackageInfo("analog", "wrangler");
	assert(packageInfo);
	framework.validateFrameworkVersion(projectPath, packageInfo, context);
	return framework.configure({
		target: "wrangler",
		projectPath,
		outputDir: projectPath,
		workerName: "analog-app",
		workerConfig: { name: "analog-app", compatibilityDate: "2026-01-01" },
		dryRun,
		packageManager: NpmPackageManager,
		isWorkspaceRoot: false,
		context,
	});
}

describe("Analog framework configure()", () => {
	runInTempDir();

	it("configures Nitro inside the Analog 2 plugin", ({ expect }) => {
		writeFileSync(
			"vite.config.js",
			`import analog from "@analogjs/platform";
export default { plugins: [analog({ nitro: { compressPublicAssets: true } })] };`
		);
		configureAnalog("2.0.0");
		const config = readFileSync("vite.config.js", "utf8");
		expect(config).toMatch(/analog\(\{\s*nitro: \{/);
		expect(config).toContain("compressPublicAssets: true");
		expect(config).toContain('preset: "cloudflare_module"');
		expect(config).toContain(`compatibilityDate: "${DEFAULT_COMPAT_DATE}"`);
	});

	it.for([
		["nitro", "nitro"],
		["analogNitro", "analogNitro"],
		["{ nitro as serverPlugin }", "serverPlugin"],
	])(
		"configures the standalone Analog 3 plugin with import %j",
		([importClause, pluginName], { expect }) => {
			writeFileSync(
				"vite.config.ts",
				`import analog from "@analogjs/platform";
import ${importClause} from "@analogjs/vite-plugin-nitro";
export default { plugins: [analog(), ${pluginName}({ preset: "node-server", compressPublicAssets: true })] };`
			);
			const result = configureAnalog("3.0.0");
			const config = readFileSync("vite.config.ts", "utf8");
			expect(config).toContain(`analog(), ${pluginName}({`);
			expect(config).toContain('preset: "cloudflare_module"');
			expect(config).not.toContain("node-server");
			expect(config).toContain("compressPublicAssets: true");
			expect(config).toContain(`compatibilityDate: "${DEFAULT_COMPAT_DATE}"`);
			expect(result.workerConfig?.entrypoint).toBe(
				"./dist/analog/server/index.mjs"
			);
		}
	);

	it("does not write a config that lacks the Analog 3 Nitro plugin", ({
		expect,
	}) => {
		const config = `import analog from "@analogjs/platform";
export default { plugins: [analog()] };`;
		writeFileSync("vite.config.ts", config);
		expect(() => configureAnalog("3.0.0")).toThrow(
			AutoConfigFrameworkConfigurationError
		);
		expect(readFileSync("vite.config.ts", "utf8")).toBe(config);
	});

	it.for([
		"analog({ ssr: false, prerender: { routes: [] } }), angular(), nitro({ static: true })",
		"nitro(), analog({ static: true }), angular()",
		"analog(), angular(), nitro({ static: false, analog: { static: true } })",
	])(
		"configures assets and SPA routing for %s in both setup modes",
		(plugins, { expect }) => {
			const config = `import analog from "@analogjs/platform";
import angular from "@analogjs/vite-plugin-angular";
import nitro from "@analogjs/vite-plugin-nitro";
export default { plugins: [${plugins}] };`;
			writeFileSync("vite.config.ts", config);
			const dryRun = configureAnalog("3.0.0", true);
			expect(readFileSync("vite.config.ts", "utf8")).toBe(config);
			expect(dryRun.workerConfig).toEqual({
				name: "analog-app",
				compatibilityDate: "2026-01-01",
				assets: { notFoundHandling: "single-page-application" },
			});
			expect(dryRun.buildConfig?.assetsDirectory).toBe("./dist/analog/public");
			expect(configureAnalog("3.0.0")).toEqual(dryRun);
			expect(readFileSync("vite.config.ts", "utf8")).toContain("static: true");
		}
	);

	it("keeps the Worker when nested Analog options turn off static mode", ({
		expect,
	}) => {
		writeFileSync(
			"vite.config.ts",
			`import analog from "@analogjs/platform";
import nitro from "@analogjs/vite-plugin-nitro";
export default { plugins: [analog(), nitro({ static: true, analog: { static: false } })] };`
		);
		expect(configureAnalog("3.0.0").workerConfig).toEqual({
			name: "analog-app",
			compatibilityDate: "2026-01-01",
			entrypoint: "./dist/analog/server/index.mjs",
			env: { ASSETS: { type: "assets" } },
		});
	});

	it("explains how to configure native Nitro without writing its config", ({
		expect,
	}) => {
		const config = `import { nitro } from "nitro/vite";
export default { plugins: [nitro()] };`;
		writeFileSync("vite.config.ts", config);
		expect(() => configureAnalog("3.0.0")).toThrow(
			"Wrangler setup cannot configure Analog's native Nitro 3 integration"
		);
		expect(readFileSync("vite.config.ts", "utf8")).toBe(config);
	});
});
