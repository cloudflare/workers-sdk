import { readFileSync } from "node:fs";
import * as cliPackages from "@cloudflare/cli-shared-helpers/packages";
import { NpmPackageManager } from "@cloudflare/workers-utils";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { dedent } from "ts-dedent";
import { beforeEach, describe, it, vi } from "vitest";
import { SvelteKit } from "../../src/frameworks/sveltekit";
import { createMockContext } from "../helpers/mock-context";
import type { AutoConfigContext } from "../../src/context";

/**
 * Configures the project in the current directory for cf.
 *
 * @param context The autoconfig context
 * @returns The configuration results
 */
function configureForCf(context: AutoConfigContext) {
	return new SvelteKit({ id: "svelte-kit", name: "SvelteKit" }).configure({
		target: "cf",
		projectPath: process.cwd(),
		outputDir: ".svelte-kit",
		workerName: "my-sveltekit-app",
		dryRun: false,
		packageManager: NpmPackageManager,
		isWorkspaceRoot: false,
		context,
	});
}

describe("SvelteKit", () => {
	runInTempDir();

	beforeEach(() => {
		vi.spyOn(cliPackages, "installPackages").mockImplementation(async () => {});
	});

	it("switches to the Cloudflare adapter when configuring for cf", async ({
		expect,
	}) => {
		// The vite.config.ts of the `sv create` minimal template
		await seed({
			"vite.config.ts": dedent`
				import adapter from '@sveltejs/adapter-auto';
				import { sveltekit } from '@sveltejs/kit/vite';
				import { defineConfig } from 'vite';

				export default defineConfig({
					plugins: [
						sveltekit({
							adapter: adapter()
						})
					]
				});
			`,
		});

		const result = await configureForCf(createMockContext());

		expect(result).toEqual({ buildTool: "vite", workerConfig: {} });
		expect(cliPackages.installPackages).toHaveBeenCalledWith(
			"npm",
			["@sveltejs/adapter-cloudflare@^10.0.0"],
			expect.objectContaining({ dev: true })
		);
		expect(readFileSync("vite.config.ts", "utf8")).toMatchInlineSnapshot(`
			"import adapter from "@sveltejs/adapter-cloudflare";
			import { sveltekit } from '@sveltejs/kit/vite';
			import { defineConfig } from 'vite';

			export default defineConfig({
				plugins: [
					sveltekit({
						adapter: adapter()
					})
				]
			});"
		`);
	});

	it("drops the options of earlier Cloudflare adapters that adapter 10 rejects", async ({
		expect,
	}) => {
		await seed({
			"vite.config.ts": dedent`
				import adapter from '@sveltejs/adapter-cloudflare';
				import { sveltekit } from '@sveltejs/kit/vite';
				import { defineConfig } from 'vite';

				export default defineConfig({
					plugins: [
						sveltekit({
							adapter: adapter({
								config: 'wrangler.jsonc',
								platformProxy: { persist: false },
								worker: false
							})
						})
					]
				});
			`,
		});

		await configureForCf(createMockContext());

		expect(readFileSync("vite.config.ts", "utf8")).toMatchInlineSnapshot(`
			"import adapter from '@sveltejs/adapter-cloudflare';
			import { sveltekit } from '@sveltejs/kit/vite';
			import { defineConfig } from 'vite';

			export default defineConfig({
				plugins: [
					sveltekit({
						adapter: adapter({
			                worker: false
			            })
					})
				]
			});"
		`);
	});

	it("asks for the adapter by hand when the Vite config imports none", async ({
		expect,
	}) => {
		const viteConfig = dedent`
			import { sveltekit } from '@sveltejs/kit/vite';
			import { defineConfig } from 'vite';

			export default defineConfig({ plugins: [sveltekit()] });
		`;
		await seed({ "vite.config.ts": viteConfig });
		const context = createMockContext();

		await configureForCf(context);

		expect(context.logger.warn).toHaveBeenCalledWith(
			expect.stringContaining('"@sveltejs/adapter-cloudflare"')
		);
		expect(readFileSync("vite.config.ts", "utf8")).toBe(viteConfig);
	});
});
