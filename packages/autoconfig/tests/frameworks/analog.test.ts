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

	it.for(["nitro", "analogNitro"])(
		"configures the standalone Analog 3 plugin imported as %s",
		(pluginName, { expect }) => {
			writeFileSync(
				"vite.config.ts",
				`import analog from "@analogjs/platform";
import ${pluginName} from "@analogjs/vite-plugin-nitro";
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

	it("does not require a Vite config for dry runs", ({ expect }) => {
		expect(configureAnalog("3.0.0", true).buildConfig?.assetsDirectory).toBe(
			"./dist/analog/public"
		);
	});
});
