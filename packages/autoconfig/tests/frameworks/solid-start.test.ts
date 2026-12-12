import { readFileSync } from "node:fs";
import { NpmPackageManager } from "@cloudflare/workers-utils";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { dedent } from "ts-dedent";
import { describe, it, vi } from "vitest";
import { SolidStart } from "../../src/frameworks/solid-start";
import { installCloudflareVitePlugin } from "../../src/frameworks/utils/vite-plugin";
import { createMockContext } from "../helpers/mock-context";
import type { AutoConfigContext } from "../../src/context";
import type { WorkerConfig } from "@cloudflare/config";

vi.mock("../../src/frameworks/utils/vite-plugin", () => ({
	installCloudflareVitePlugin: vi.fn(),
}));

/**
 * Configures the project in the current directory for cf.
 *
 * @param context The autoconfig context
 * @param version The installed SolidStart version
 * @param workerConfig The Worker settings setup starts from
 * @returns The configuration results
 */
function configureForCf(
	context: AutoConfigContext,
	version: string,
	workerConfig: WorkerConfig = {
		name: "my-solid-start-app",
		compatibilityDate: "2026-01-01",
	}
) {
	const framework = new SolidStart({ id: "solid-start", name: "Solid Start" });
	vi.spyOn(framework, "frameworkVersion", "get").mockReturnValue(version);
	return framework.configure({
		target: "cf",
		projectPath: process.cwd(),
		outputDir: "dist",
		workerName: "my-solid-start-app",
		workerConfig,
		dryRun: false,
		packageManager: NpmPackageManager,
		isWorkspaceRoot: false,
		context,
	});
}

describe("SolidStart", () => {
	runInTempDir();

	it("replaces the Nitro server entrypoint of a migrated Wrangler config", async ({
		expect,
	}) => {
		await seed({
			"package.json": '{"type":"module"}',
			"vite.config.ts": dedent`
				import { defineConfig } from "vite";
				import { solidStart } from "@solidjs/start/config";

				export default defineConfig({ plugins: [solidStart()] });
			`,
		});

		const result = await configureForCf(createMockContext(), "2.0.0", {
			name: "my-solid-start-app",
			compatibilityDate: "2026-01-01",
			compatibilityFlags: ["nodejs_compat"],
			entrypoint: "./.output/server/index.mjs",
		});

		expect(result.workerConfig).toEqual({
			name: "my-solid-start-app",
			compatibilityDate: "2026-01-01",
			compatibilityFlags: ["nodejs_compat"],
			entrypoint: "@solidjs/start/server/entry",
		});
	});

	it("replaces Nitro with the Cloudflare Vite plugin when configuring for cf", async ({
		expect,
	}) => {
		// The vite.config.ts of the SolidStart 2 basic template
		await seed({
			"package.json": '{"type":"module"}',
			"vite.config.ts": dedent`
				import { defineConfig } from "vite";
				import { nitro } from "nitro/vite";

				import { solidStart } from "@solidjs/start/config";

				export default defineConfig({
				  plugins: [solidStart(),
				    nitro()
				  ]
				});
			`,
		});

		const result = await configureForCf(createMockContext(), "2.0.0");

		expect(result).toEqual({
			buildTool: "vite",
			workerConfig: {
				name: "my-solid-start-app",
				compatibilityDate: "2026-01-01",
				entrypoint: "@solidjs/start/server/entry",
			},
		});
		// `cloudflare()` relies on plugin v2 defaulting to the `ssr` environment
		expect(installCloudflareVitePlugin).toHaveBeenCalledWith(
			expect.objectContaining({ version: "^2.0.0" })
		);
		expect(readFileSync("vite.config.ts", "utf8")).toMatchInlineSnapshot(`
			"import { defineConfig } from "vite";
			import { solidStart } from "@solidjs/start/config";

			import { cloudflare } from "@cloudflare/vite-plugin";

			export default defineConfig({
			  plugins: [solidStart(),
			    cloudflare()
			  ],

			  environments: {
			    ssr: {
			      optimizeDeps: {
			        exclude: ["@solidjs/start"]
			      }
			    }
			  }
			});"
		`);
	});

	it("asks for the exclude by hand when the Vite config already has environments", async ({
		expect,
	}) => {
		await seed({
			"vite.config.js": dedent`
				import { defineConfig } from "vite";
				import { nitro } from "nitro/vite";
				import { solidStart } from "@solidjs/start/config";

				export default defineConfig({
				  plugins: [solidStart(), nitro()],
				  environments: { ssr: { optimizeDeps: { exclude: ["foo"] } } },
				});
			`,
		});
		const context = createMockContext();

		await configureForCf(context, "2.0.0");

		expect(context.logger.warn).toHaveBeenCalledWith(
			expect.stringContaining("`environments.ssr.optimizeDeps.exclude`")
		);
		const viteConfig = readFileSync("vite.config.js", "utf8");
		expect(viteConfig.match(/environments/g)).toHaveLength(1);
		expect(viteConfig).toContain('exclude: ["foo"]');
	});

	it("leaves server pre-bundling to SolidStart from 2.2.3", async ({
		expect,
	}) => {
		await seed({
			"package.json": '{"type":"module"}',
			"vite.config.ts": dedent`
				import { defineConfig } from "vite";
				import { nitro } from "nitro/vite";
				import { solidStart } from "@solidjs/start/config";

				export default defineConfig({
				  plugins: [solidStart(), nitro()],
				});
			`,
		});

		await configureForCf(createMockContext(), "2.2.3");

		expect(readFileSync("vite.config.ts", "utf8")).toMatchInlineSnapshot(`
			"import { defineConfig } from "vite";
			import { solidStart } from "@solidjs/start/config";
			import { cloudflare } from "@cloudflare/vite-plugin";

			export default defineConfig({
			  plugins: [solidStart(), cloudflare()],
			});"
		`);
	});
});
