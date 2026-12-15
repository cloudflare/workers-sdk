import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import {
	mockConsoleMethods,
	runInTempDir,
} from "@cloudflare/workers-utils/test-helpers";
import { describe, it } from "vitest";
import {
	checkIfViteConfigUsesCloudflarePlugin,
	configureViteConfig,
	hasViteConfig,
	transformViteConfig,
} from "../src/frameworks/utils/vite-config";
import { createMockContext } from "./helpers/mock-context";

describe("vite-config utils", () => {
	runInTempDir();
	const std = mockConsoleMethods();
	const context = createMockContext();

	describe("checkIfViteConfigUsesCloudflarePlugin", () => {
		it.for(["plugins", '"plugins"', '["plugins"]'])(
			"detects the final %s array after a spread in JavaScript config",
			async (key, { expect }) => {
				await writeFile(
					"vite.config.js",
					`import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

const shared = { plugins: [] };
export default defineConfig({
  plugins: [],
  ...shared,
  ${key}: [cloudflare()]
});
`
				);

				expect(checkIfViteConfigUsesCloudflarePlugin(".", context)).toBe(true);
			}
		);

		it.for(["js", "ts"])(
			"does not detect a plugin that a later spread can override in %s config",
			async (extension, { expect }) => {
				const filePath = `vite.config.${extension}`;
				const content = `import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";

const shared = { plugins: [react()] };
export default defineConfig({
  plugins: [cloudflare()],
  ...shared
});
`;
				await writeFile(filePath, content);

				expect(checkIfViteConfigUsesCloudflarePlugin(".", context)).toBe(false);
				expect(readFileSync(filePath, "utf8")).toBe(content);
			}
		);

		it.for(["\n", "\r\n"])(
			"preserves the config file with %j line endings",
			async (lineEnding, { expect }) => {
				const content = [
					'import { defineConfig } from "vite";',
					'import { cloudflare } from "@cloudflare/vite-plugin";',
					"export default defineConfig({ plugins: [cloudflare()] });",
					"",
				].join(lineEnding);
				await writeFile("vite.config.ts", content);

				expect(checkIfViteConfigUsesCloudflarePlugin(".", context)).toBe(true);
				expect(readFileSync("vite.config.ts", "utf8")).toBe(content);
			}
		);

		it.for([
			["js", "mjs"],
			["mjs", "ts"],
			["ts", "cjs"],
			["cjs", "mts"],
			["mts", "cts"],
		])(
			"uses Vite's file precedence for .%s before .%s",
			async ([first, second], { expect }) => {
				const enabled =
					"import { defineConfig } from 'vite'; import { cloudflare } from '@cloudflare/vite-plugin'; export default defineConfig({ plugins: [cloudflare()] });";
				const disabled = "export default { plugins: [] };";
				await writeFile(`vite.config.${first}`, enabled);
				await writeFile(`vite.config.${second}`, disabled);
				expect(checkIfViteConfigUsesCloudflarePlugin(".", context)).toBe(true);
				await writeFile(`vite.config.${first}`, disabled);
				await writeFile(`vite.config.${second}`, enabled);
				expect(checkIfViteConfigUsesCloudflarePlugin(".", context)).toBe(false);
			}
		);

		it("should detect cloudflare plugin in function-based defineConfig", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`
import { defineConfig } from 'vite';
import { cloudflare } from '@cloudflare/vite-plugin';

export default defineConfig(() => ({
  plugins: [cloudflare()]
}));
`
			);

			const result = checkIfViteConfigUsesCloudflarePlugin(".", context);
			expect(result).toBe(true);
		});

		it("should return false for function-based defineConfig without cloudflare plugin", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`
import { defineConfig } from 'vite';

export default defineConfig(() => ({
  plugins: []
}));
`
			);

			const result = checkIfViteConfigUsesCloudflarePlugin(".", context);
			expect(result).toBe(false);
		});

		it("should handle vite config without plugins array", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`
import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 3000 }
});
`
			);

			const result = checkIfViteConfigUsesCloudflarePlugin(".", context);
			expect(result).toBe(false);
			expect(std.debug).toContain(
				"Vite config does not have a valid plugins array"
			);
		});

		it("should detect cloudflare plugin correctly", async ({ expect }) => {
			await writeFile(
				"vite.config.ts",
				`
import { defineConfig } from 'vite';
import { cloudflare } from '@cloudflare/vite-plugin';

export default defineConfig({
  plugins: [cloudflare()]
});
`
			);

			const result = checkIfViteConfigUsesCloudflarePlugin(".", context);
			expect(result).toBe(true);
		});
	});

	describe("lazyPlugins", () => {
		const file = "vite.config.ts";
		const imports = 'import { defineConfig, lazyPlugins } from "vite-plus";\n';
		const pluginImport = (bindings: string) =>
			`import { ${bindings} } from "@cloudflare/vite-plugin";\n`;
		const cloudflare = pluginImport("cloudflare");
		const config = (plugins: string) =>
			`export default defineConfig({ plugins: ${plugins} });\n`;
		const setup = () => configureViteConfig(".", true, "wrangler");
		const setupSsr = () =>
			transformViteConfig(".", { viteEnvironmentName: "ssr" });

		it.for([
			["lazyPlugins(() => [react()])", "lazyPlugins"],
			["lazyPlugins(async () => [await react()])", "lazyPlugins"],
			["defer(() => [react()])", "lazyPlugins as defer"],
		])(
			"inserts and detects the Cloudflare plugin in %s with import %s",
			async ([wrapper, imported], { expect }) => {
				await writeFile(
					file,
					'import react from "@vitejs/plugin-react";\n' +
						imports.replace("lazyPlugins", imported) +
						config(wrapper)
				);

				setup();
				const edited = readFileSync(file, "utf8");
				expect(edited).toContain(cloudflare.trim());
				expect(edited).toContain(wrapper.replace("])", ", cloudflare()])"));
				expect(checkIfViteConfigUsesCloudflarePlugin(".")).toBe(true);
			}
		);

		it("adds and detects the Cloudflare plugin in a const-exported lazyPlugins config", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`import { defineConfig, lazyPlugins } from "vite-plus";
import react from "@vitejs/plugin-react";

const config = defineConfig({ plugins: lazyPlugins(() => [react()]) });
export default config;
`
			);

			expect(checkIfViteConfigUsesCloudflarePlugin(".")).toBe(false);
			configureViteConfig(".", true, "wrangler");
			const edited = readFileSync("vite.config.ts", "utf8");
			expect(edited).toContain(
				"const config = defineConfig({ plugins: lazyPlugins(() => [react(), cloudflare()]) });"
			);
			expect(edited).toContain("export default config;");
			expect(checkIfViteConfigUsesCloudflarePlugin(".")).toBe(true);
		});

		it("skips lazyPlugins when the config const is also a named export", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`import { defineConfig, lazyPlugins } from "vite-plus";
import { cloudflare } from "@cloudflare/vite-plugin";

const config = defineConfig({ plugins: lazyPlugins(() => [cloudflare()]) });
export { config };
export default config;
`
			);

			expect(checkIfViteConfigUsesCloudflarePlugin(".")).toBe(false);
		});

		it("adds the SSR environment option to a lazy array", async ({
			expect,
		}) => {
			await writeFile(file, imports + config("lazyPlugins(() => [])"));
			setupSsr();
			expect(readFileSync(file, "utf8")).toMatch(
				/lazyPlugins\(\(\) => \[cloudflare\(\{\s*viteEnvironment: \{\s*name: "ssr"/
			);
		});

		it("configures the default export when a named lazy config calls cloudflare", async ({
			expect,
		}) => {
			const named =
				"export const other = defineConfig({ plugins: lazyPlugins(() => [cloudflare()]) });\n";
			await writeFile(file, imports + cloudflare + named + config("[]"));
			expect(checkIfViteConfigUsesCloudflarePlugin(".")).toBe(false);
			setup();
			expect(readFileSync(file, "utf8")).toBe(
				imports + cloudflare + named + config("[cloudflare()]")
			);
		});

		it("reports multiple returns even when a lazy array calls cloudflare", async ({
			expect,
		}) => {
			const source = `${imports}${cloudflare}export default defineConfig(({ mode }) => {
  if (mode === "test") return { plugins: lazyPlugins(() => []) };
  return { plugins: lazyPlugins(() => [cloudflare()]) };
});\n`;
			await writeFile(file, source);
			expect(checkIfViteConfigUsesCloudflarePlugin(".")).toBe(false);
			expect(setup).toThrow("the config callback has multiple return paths");
			expect(readFileSync(file, "utf8")).toBe(source);
		});

		it.for([
			[
				"awaited local netlify()",
				'const netlify = async () => ({ name: "local-preview" });',
				"[await netlify()]",
				setup,
			],
			[
				"Cloudflare aliased to netlify",
				pluginImport("cloudflare as netlify"),
				"[]",
			],
			[
				"netlify alias with a canonical import",
				pluginImport("cloudflare as netlify, cloudflare"),
				"[netlify()]",
			],
			[
				"two Cloudflare aliases",
				pluginImport("cloudflare as first, cloudflare as cf"),
				"[cf()]",
			],
			[
				"alias followed by a canonical import",
				pluginImport("cloudflare as first, cloudflare"),
				"[cloudflare()]",
			],
			[
				"awaited Cloudflare alias",
				pluginImport("cloudflare as cf"),
				"[await cf()]",
			],
		] as const)(
			"edits and detects %s the same way in either array",
			async ([, prelude, array, edit = setupSsr], { expect }) => {
				const results = [];
				for (const plugins of [array, `lazyPlugins(async () => ${array})`]) {
					await writeFile(file, imports + prelude + "\n" + config(plugins));
					const before = checkIfViteConfigUsesCloudflarePlugin(".");
					edit();
					results.push({
						before,
						after: checkIfViteConfigUsesCloudflarePlugin("."),
						code: readFileSync(file, "utf8").replace(
							/lazyPlugins\(async \(\) => (\[.*\])\)/s,
							"$1"
						),
					});
				}
				expect(results[1]).toEqual(results[0]);
			}
		);
	});

	describe("transformViteConfig", () => {
		it.for(["js", "ts"])(
			"uses an idempotent dynamic import for a typeless package's .%s config",
			async (extension, { expect }) => {
				const file = `vite.config.${extension}`;
				const manifest = '{"name":"vite-app"}\n';
				await writeFile("package.json", manifest);
				await writeFile(
					file,
					'import { defineConfig } from "vite"; export default defineConfig({ plugins: [] });'
				);
				transformViteConfig(".", { target: "cf", viteEnvironmentName: "ssr" });
				const config = readFileSync(file, "utf8");
				expect(config).toContain('import("@cloudflare/vite-plugin").then(');
				expect(config).toContain('name: "ssr"');
				expect(checkIfViteConfigUsesCloudflarePlugin(".")).toBe(true);
				transformViteConfig(".", { target: "cf", viteEnvironmentName: "ssr" });
				expect(readFileSync(file, "utf8")).toBe(config);
				expect(readFileSync("package.json", "utf8")).toBe(manifest);
			}
		);

		it("keeps the static plugin import for an ESM package", async ({
			expect,
		}) => {
			await writeFile("package.json", '{"type":"module"}');
			await writeFile(
				"vite.config.ts",
				'import { defineConfig } from "vite"; export default defineConfig({ plugins: [] });'
			);
			transformViteConfig(".", { target: "cf" });
			expect(readFileSync("vite.config.ts", "utf8")).toContain(
				'import { cloudflare } from "@cloudflare/vite-plugin"'
			);
		});

		it.for([undefined, "module"])(
			"reuses an existing static plugin import (package type: %s)",
			async (type, { expect }) => {
				const config = `import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
export default defineConfig({ plugins: [] });
`;
				await writeFile(
					"package.json",
					JSON.stringify({ name: "vite-app", type })
				);
				await writeFile("vite.config.ts", config);

				transformViteConfig(".", { target: "cf" });

				const result = readFileSync("vite.config.ts", "utf8");
				expect(result).toBe(
					config.replace("plugins: []", "plugins: [cloudflare()]")
				);
				transformViteConfig(".", { target: "cf" });
				expect(readFileSync("vite.config.ts", "utf8")).toBe(result);
			}
		);

		it.for(["cjs", "cts"])(
			"does not insert ESM imports into a .%s file even with ESM syntax",
			async (extension, { expect }) => {
				const filePath = `vite.config.${extension}`;
				const content =
					"import { defineConfig } from 'vite'; export default defineConfig({ plugins: [] });";
				await writeFile(filePath, content);
				expect(() => transformViteConfig(".")).toThrow(
					"Cannot automatically modify a CommonJS Vite configuration"
				);
				expect(readFileSync(filePath, "utf8")).toBe(content);
			}
		);

		it.for(["export type Config = {};", "export const helper = true;"])(
			"rejects CommonJS exports alongside TypeScript exports: %s",
			async (namedExport, { expect }) => {
				const content = `${namedExport} const { defineConfig } = require('vite'); module.exports = defineConfig({ plugins: [] });`;
				await writeFile("vite.config.cts", content);
				expect(() => transformViteConfig(".")).toThrow(
					"Cannot automatically modify a CommonJS Vite configuration"
				);
				expect(readFileSync("vite.config.cts", "utf8")).toBe(content);
			}
		);

		it.for(["cjs", "cts"])(
			"detects .%s configurations without rewriting CommonJS",
			async (extension, { expect }) => {
				const filePath = `vite.config.${extension}`;
				const content =
					"const { defineConfig } = require('vite'); module.exports = defineConfig({ plugins: [] });";
				await writeFile(filePath, content);
				expect(hasViteConfig(".")).toBe(true);
				expect(() => transformViteConfig(".")).toThrow(
					"Cannot automatically modify a CommonJS Vite configuration"
				);
				expect(readFileSync(filePath, "utf8")).toBe(content);
			}
		);

		it.for([
			"[overrideKey]: shared.plugins",
			"get plugins() { return shared.plugins; }",
		])("rejects a later plugins override: %s", async (override, { expect }) => {
			const content = `import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

const overrideKey = "plugins";
const shared = { plugins: [] };
export default defineConfig({
  "plugins": [cloudflare()],
  ${override}
});
`;
			await writeFile("vite.config.js", content);

			expect(checkIfViteConfigUsesCloudflarePlugin(".", context)).toBe(false);
			expect(() => transformViteConfig(".")).toThrow(
				/Cannot modify Vite config: a later property may override the plugins array/
			);
			expect(readFileSync("vite.config.js", "utf8")).toBe(content);
		});

		it.for(["1", '"server"', '["server"]'])(
			"allows an unrelated static %s property after plugins",
			async (key, { expect }) => {
				await writeFile(
					"vite.config.js",
					`import { defineConfig } from "vite";

export default defineConfig({
  plugins: [],
  ${key}: {}
});
`
				);

				transformViteConfig(".");

				expect(readFileSync("vite.config.js", "utf8")).toContain(
					"plugins: [cloudflare()]"
				);
			}
		);

		it.for(["plugins", '"plugins"', '["plugins"]'])(
			"updates the final %s array after a spread in JavaScript config",
			async (key, { expect }) => {
				await writeFile(
					"vite.config.js",
					`import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const shared = { plugins: [] };
export default defineConfig({
  plugins: [],
  ...shared,
  ${key}: [react()]
});
`
				);

				transformViteConfig(".");

				const result = readFileSync("vite.config.js", "utf8");
				expect(result).toContain(`${key}: [react(), cloudflare()]`);
				expect(checkIfViteConfigUsesCloudflarePlugin(".", context)).toBe(true);
			}
		);

		it.for(["js", "ts"])(
			"leaves %s config unchanged when a later spread can override plugins",
			async (extension, { expect }) => {
				const filePath = `vite.config.${extension}`;
				const content = `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const shared = { plugins: [react()] };
export default defineConfig({
  plugins: [],
  ...shared
});
`;
				await writeFile(filePath, content);

				expect(() => transformViteConfig(".")).toThrow(
					/Cannot modify Vite config: a later property may override the plugins array/
				);
				expect(readFileSync(filePath, "utf8")).toBe(content);
			}
		);

		it.for(["js", "ts"])(
			"adds the plugin to %s config when the plugins array follows object spreads",
			async (extension, { expect }) => {
				const filePath = `vite.config.${extension}`;
				await writeFile(
					filePath,
					`import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const shared = { plugins: [] };
export default defineConfig({
  ...shared,
  plugins: [react()]
});
`
				);

				transformViteConfig(".");

				expect(readFileSync(filePath, "utf8")).toMatch(
					/\.\.\.shared,\s+plugins: \[react\(\), cloudflare\(\)\]/
				);
				expect(checkIfViteConfigUsesCloudflarePlugin(".", context)).toBe(true);
			}
		);

		it("should successfully transform function-based defineConfig with arrow expression body", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`
import { defineConfig } from 'vite';

export default defineConfig(() => ({
  plugins: []
}));
`
			);

			expect(() => transformViteConfig(".")).not.toThrow();
			const result = readFileSync("vite.config.ts", "utf-8");
			expect(result).toContain(
				'import { cloudflare } from "@cloudflare/vite-plugin"'
			);
			expect(result).toContain("cloudflare()");
		});

		it("should successfully transform function-based defineConfig with destructured params", async ({
			expect,
		}) => {
			// This is the exact pattern from the React Router node-postgres template
			await writeFile(
				"vite.config.ts",
				`
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig(({ isSsrBuild }) => ({
  build: {
    rollupOptions: isSsrBuild
      ? {
          input: "./server/app.ts",
        }
      : undefined,
  },
  plugins: [tailwindcss(), reactRouter(), tsconfigPaths()],
}));
`
			);

			expect(() => transformViteConfig(".")).not.toThrow();
			const result = readFileSync("vite.config.ts", "utf-8");
			expect(result).toContain(
				'import { cloudflare } from "@cloudflare/vite-plugin"'
			);
			expect(result).toContain("cloudflare()");
			// The existing plugins should be preserved
			expect(result).toContain("tailwindcss()");
			expect(result).toContain("reactRouter()");
			expect(result).toContain("tsconfigPaths()");
			// The function structure should be preserved
			expect(result).toContain("isSsrBuild");
		});

		it("should successfully transform function-based defineConfig with block body", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`
import { defineConfig } from 'vite';

export default defineConfig(() => {
  return {
    plugins: []
  };
});
`
			);

			expect(() => transformViteConfig(".")).not.toThrow();
			const result = readFileSync("vite.config.ts", "utf-8");
			expect(result).toContain(
				'import { cloudflare } from "@cloudflare/vite-plugin"'
			);
			expect(result).toContain("cloudflare()");
		});

		it("should successfully transform function expression defineConfig", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`
import { defineConfig } from 'vite';

export default defineConfig(function() {
  return {
    plugins: []
  };
});
`
			);

			expect(() => transformViteConfig(".")).not.toThrow();
			const result = readFileSync("vite.config.ts", "utf-8");
			expect(result).toContain(
				'import { cloudflare } from "@cloudflare/vite-plugin"'
			);
			expect(result).toContain("cloudflare()");
		});

		it("should pass viteEnvironmentName option with function-based config", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`
import { defineConfig } from 'vite';

export default defineConfig(() => ({
  plugins: []
}));
`
			);

			expect(() =>
				transformViteConfig(".", { viteEnvironmentName: "ssr" })
			).not.toThrow();
			const result = readFileSync("vite.config.ts", "utf-8");
			expect(result).toContain("viteEnvironment");
			expect(result).toContain('"ssr"');
		});

		it("should remove incompatible plugins from function-based config", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`
import { defineConfig } from 'vite';
import { nitro, keepMe } from 'nitro/vite';

export default defineConfig(() => ({
  plugins: [nitro(), keepMe(), someOther()]
}));
`
			);

			transformViteConfig(".");
			const result = readFileSync("vite.config.ts", "utf-8");
			expect(result).not.toContain("nitro()");
			expect(result).toContain("import { keepMe } from 'nitro/vite'");
			expect(result).toContain("keepMe()");
			expect(result).toContain("someOther()");
			expect(result).toContain("cloudflare()");
		});

		it("should preserve incompatible plugin imports that are still referenced", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`
import { defineConfig } from 'vite';
import { nitro, nitro as nitroPlugin } from 'nitro/vite';

export default defineConfig({
  nitroOptions: nitro,
  plugins: [nitro(), enabled ? nitro() : undefined, nitroPlugin()]
});
`
			);

			transformViteConfig(".");
			const result = readFileSync("vite.config.ts", "utf-8");
			expect(result.match(/nitro\(\)/g)).toHaveLength(1);
			expect(result).toContain("enabled ? nitro() : undefined");
			expect(result).toContain("nitroPlugin()");
			expect(result).toContain("from 'nitro/vite'");
			expect(result).toContain("nitroOptions: nitro");
		});

		it("should throw UserError when plugins array is missing", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`
import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 3000 }
});
`
			);

			expect(() => transformViteConfig(".")).toThrow(
				/Cannot modify Vite config: could not find a valid plugins array/
			);
		});

		it("should throw UserError when plugins array is missing in function-based config", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`
import { defineConfig } from 'vite';

export default defineConfig(() => ({
  server: { port: 3000 }
}));
`
			);

			expect(() => transformViteConfig(".")).toThrow(
				/Cannot modify Vite config: could not find a valid plugins array/
			);
		});

		it("should successfully transform valid vite config", async ({
			expect,
		}) => {
			await writeFile(
				"vite.config.ts",
				`
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: []
});
`
			);

			expect(() => transformViteConfig(".")).not.toThrow();
		});
	});
});
