import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NpmPackageManager } from "@cloudflare/workers-utils";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { dedent } from "ts-dedent";
import { describe, it, vi } from "vitest";
import { Nuxt } from "../../src/frameworks/nuxt";
import { installCloudflareVitePlugin } from "../../src/frameworks/utils/vite-plugin";
import { createMockContext } from "../helpers/mock-context";

vi.mock("../../src/frameworks/utils/vite-plugin", () => ({
	installCloudflareVitePlugin: vi.fn(),
}));

/**
 * Configures the project in the current directory for cf.
 *
 * @param main The `main` of the project's Wrangler config, if it has one
 * @returns The configuration results
 */
function configureForCf(main?: string) {
	return new Nuxt({ id: "nuxt", name: "Nuxt" }).configure({
		target: "cf",
		projectPath: process.cwd(),
		outputDir: "dist",
		workerName: "my-nuxt-app",
		wranglerConfig:
			main === undefined
				? undefined
				: { main, configPath: resolve("wrangler.jsonc") },
		dryRun: false,
		packageManager: NpmPackageManager,
		isWorkspaceRoot: false,
		context: createMockContext(),
	});
}

/**
 * Finds the static site of the project in the current directory.
 *
 * @param target The configuration target
 * @param wranglerMain The `main` of the project's Wrangler config, if it has one
 * @returns The static site, if the project builds one
 */
function findStaticSite(target: "cf" | "wrangler", wranglerMain?: string) {
	return new Nuxt({ id: "nuxt", name: "Nuxt" }).findStaticSite(process.cwd(), {
		target,
		packageJson: undefined,
		configured: false,
		wranglerMain,
	});
}

describe("Nuxt", () => {
	runInTempDir();

	it("sets up the Vite server builder with the Cloudflare Vite plugin when configuring for cf", async ({
		expect,
	}) => {
		// The nuxt.config.ts and tsconfig.json of the Nuxt 4 minimal template
		await seed({
			"tsconfig.json": dedent`
				{
				  // https://nuxt.com/docs/guide/concepts/typescript
				  "files": [],
				  "references": [
				    {
				      "path": "./.nuxt/tsconfig.app.json"
				    },
				    {
				      "path": "./.nuxt/tsconfig.server.json"
				    },
				    {
				      "path": "./.nuxt/tsconfig.shared.json"
				    },
				    {
				      "path": "./.nuxt/tsconfig.node.json"
				    }
				  ]
				}
			`,
			"nuxt.config.ts": dedent`
				// https://nuxt.com/docs/api/configuration/nuxt-config
				export default defineNuxtConfig({
				  compatibilityDate: '2025-07-15',
				  devtools: { enabled: true }
				})
			`,
		});

		const result = await configureForCf();

		expect(result).toEqual({
			buildTool: "vite",
			entrypoint: "#server-entry",
		});
		expect(installCloudflareVitePlugin).toHaveBeenCalledWith(
			expect.objectContaining({ version: "^2.0.0" })
		);
		expect(readFileSync("tsconfig.json", "utf8")).toMatchInlineSnapshot(`
			"{
			  // https://nuxt.com/docs/guide/concepts/typescript
			  "files": [],
			  "references": [
			    {
			      "path": "./.nuxt/tsconfig.app.json"
			    },
			    {
			      "path": "./.nuxt/tsconfig.shared.json"
			    },
			    {
			      "path": "./.nuxt/tsconfig.node.json"
			    }
			  ]
			}"
		`);
		expect(readFileSync("nuxt.config.ts", "utf8")).toMatchInlineSnapshot(`
			"import { cloudflare } from "@cloudflare/vite-plugin";
			// https://nuxt.com/docs/api/configuration/nuxt-config
			export default defineNuxtConfig({
			  compatibilityDate: '2025-07-15',
			  devtools: { enabled: true },

			  vite: {
			    plugins: [cloudflare()]
			  },

			  server: {
			    builder: "vite"
			  }
			})"
		`);
	});

	it("serves the app from static assets when nuxt.config.ts sets ssr: false", async ({
		expect,
	}) => {
		await seed({
			"nuxt.config.ts": dedent`
				export default defineNuxtConfig({
				  ssr: false,
				})
			`,
		});

		const result = await configureForCf();

		expect(result).toEqual({
			buildTool: "vite",
			entrypoint: null,
			assets: { notFoundHandling: "single-page-application" },
		});
	});

	it.for([
		{ ssr: true, results: { entrypoint: "#server-entry" } },
		{
			ssr: false,
			results: {
				entrypoint: null,
				assets: { notFoundHandling: "single-page-application" },
			},
		},
	])(
		"replaces the Nitro server entrypoint of a Wrangler config (ssr: $ssr)",
		async ({ ssr, results }, { expect }) => {
			await seed({
				"nuxt.config.ts": `export default defineNuxtConfig({ ssr: ${ssr} })`,
			});

			await expect(
				configureForCf("./.output/server/index.mjs")
			).resolves.toEqual({
				buildTool: "vite",
				...results,
			});
		}
	);

	it.for([true, false])(
		"keeps a custom Worker entrypoint of a Wrangler config, with a TODO (ssr: %s)",
		async (ssr, { expect }) => {
			await seed({
				"nuxt.config.ts": `export default defineNuxtConfig({ ssr: ${ssr} })`,
			});

			const result = await configureForCf("./worker.ts");

			expect(result.entrypoint).toBe("./worker.ts");
			expect(result.followUps).toEqual([
				expect.objectContaining({
					blocking: true,
					code: "custom-entrypoint",
					sourcePath: "main",
				}),
			]);
		}
	);

	it.for([undefined, "./.output/server/index.mjs"])(
		"deploys an app that sets ssr: false as a static single-page app on cf (Wrangler main: %s)",
		async (wranglerMain, { expect }) => {
			await seed({
				"nuxt.config.ts": "export default defineNuxtConfig({ ssr: false })",
			});

			expect(findStaticSite("cf", wranglerMain)).toEqual({
				outputDir: ".output/public",
				buildCommand: "nuxt generate",
			});
			expect(
				new Nuxt({ id: "nuxt", name: "Nuxt" }).configureStaticSite({
					target: "cf",
					projectPath: process.cwd(),
					outputDir: ".output/public",
					buildCommand: "nuxt generate",
					workerName: "my-nuxt-app",
					dryRun: false,
					packageManager: NpmPackageManager,
					isWorkspaceRoot: false,
					context: createMockContext(),
				})
			).toEqual({
				buildTool: undefined,
				entrypoint: null,
				assets: {
					directory: ".output/public",
					notFoundHandling: "single-page-application",
				},
				optionalCloudflareConfig: false,
				packageJsonScriptsOverrides: {
					deploy: "nuxt generate && cf deploy .output/public",
				},
			});
		}
	);

	it.for<{
		label: string;
		target: "cf" | "wrangler";
		files?: Record<string, string>;
		wranglerMain?: string;
	}>([
		{ label: "on Wrangler", target: "wrangler" },
		{
			label: "with server routes",
			target: "cf",
			files: {
				"server/api/hello.ts":
					"export default defineEventHandler(() => 'hello')",
			},
		},
		{
			label: "with a custom Worker",
			target: "cf",
			wranglerMain: "./worker.ts",
		},
	])(
		"doesn't deploy an app that sets ssr: false as a static site $label",
		async ({ target, files, wranglerMain }, { expect }) => {
			await seed({
				"nuxt.config.ts": "export default defineNuxtConfig({ ssr: false })",
				...files,
			});

			expect(findStaticSite(target, wranglerMain)).toBeUndefined();
		}
	);

	it("edits a JavaScript Nuxt config when configuring for cf", async ({
		expect,
	}) => {
		await seed({
			"nuxt.config.mjs": dedent`
				export default defineNuxtConfig({
				  ssr: false,
				})
			`,
		});

		const result = await configureForCf();

		expect(result).toEqual({
			buildTool: "vite",
			entrypoint: null,
			assets: { notFoundHandling: "single-page-application" },
		});
		expect(readFileSync("nuxt.config.mjs", "utf8")).toMatchInlineSnapshot(`
			"import { cloudflare } from "@cloudflare/vite-plugin";
			export default defineNuxtConfig({
			  ssr: false,

			  vite: {
			    plugins: [cloudflare()]
			  },

			  server: {
			    builder: "vite"
			  }
			})"
		`);
	});

	it("explains how to set up a Nuxt config that isn't an object literal before installing anything", async ({
		expect,
	}) => {
		await seed({
			"nuxt.config.ts": dedent`
				import { sharedConfig } from "./shared-config";
				export default defineNuxtConfig(sharedConfig)
			`,
		});

		await expect(configureForCf()).rejects.toThrowErrorMatchingInlineSnapshot(
			`
			[Error: Autoconfig can't edit nuxt.config.ts, because it doesn't pass an object literal to \`defineNuxtConfig()\`. To set up Nuxt for cf by hand:
			- add \`cloudflare()\` from \`@cloudflare/vite-plugin\` to \`vite.plugins\`
			- set \`server.builder\` to \`"vite"\`
			- remove the \`./.nuxt/tsconfig.server.json\` reference from tsconfig.json
			- create a cloudflare.config.ts whose Worker sets \`name\`, \`compatibilityDate\` and \`entrypoint: "#server-entry"\`, or \`assets.notFoundHandling: "single-page-application"\` instead of \`entrypoint\` if the app sets \`ssr: false\`]
		`
		);
		expect(installCloudflareVitePlugin).not.toHaveBeenCalled();
	});

	it("doesn't count a defineNuxtConfig() call inside a config that isn't an object literal", async ({
		expect,
	}) => {
		await seed({
			"nuxt.config.ts": dedent`
				import { sharedConfig } from "./shared-config";
				export default defineNuxtConfig(process.env.USE_MOCKS ? defineNuxtConfig({}) : sharedConfig)
			`,
		});

		await expect(configureForCf()).rejects.toThrow(
			"Autoconfig can't edit nuxt.config.ts"
		);
		expect(installCloudflareVitePlugin).not.toHaveBeenCalled();
	});

	it("doesn't add the Cloudflare Vite plugin twice", async ({ expect }) => {
		await seed({
			"nuxt.config.ts": dedent`
				import { cloudflare } from "@cloudflare/vite-plugin";
				export default defineNuxtConfig({
				  vite: { plugins: [cloudflare()] },
				})
			`,
		});

		await configureForCf();

		expect(readFileSync("nuxt.config.ts", "utf8")).toMatchInlineSnapshot(`
			"import { cloudflare } from "@cloudflare/vite-plugin";
			export default defineNuxtConfig({
			  vite: { plugins: [cloudflare()] },

			  server: {
			    builder: "vite"
			  }
			})"
		`);
	});

	it("stops before installing anything when the project has server routes, middleware or plugins", async ({
		expect,
	}) => {
		await seed({
			"nuxt.config.ts": dedent`
				export default defineNuxtConfig({})
			`,
			"server/api/hello.ts": "export default defineEventHandler(() => 'hello')",
			"server/middleware/auth.ts":
				"export default defineEventHandler(() => {})",
			"server/plugins/auth.ts": "export default defineNitroPlugin(() => {})",
		});

		await expect(configureForCf()).rejects.toThrowErrorMatchingInlineSnapshot(
			`[Error: This project has \`server/api\`, \`server/middleware\`, and \`server/plugins\`, but Nuxt's Vite server builder, which cf uses, doesn't support \`server/\` routes, middleware or plugins. Keep using Wrangler for this project.]`
		);
		expect(installCloudflareVitePlugin).not.toHaveBeenCalled();
	});
});
