import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { describe, test } from "vitest";
import astroWorkers from "../../templates/astro/workers/c3";
import { createTestContext } from "./helpers";

describe("Astro Workers scripts", () => {
	runInTempDir();

	test.for([
		{
			configFile: "cloudflare.config.ts",
			deploy: "cf deploy",
			typegen: "cf workers types",
		},
		{
			configFile: "wrangler.jsonc",
			deploy: "astro build && wrangler deploy",
			typegen: "wrangler types",
		},
	])(
		"uses the CLI for $configFile",
		async ({ configFile, deploy, typegen }, { expect }) => {
			const ctx = createTestContext("astro-app");
			mkdirSync(ctx.project.path);
			writeFileSync(join(ctx.project.path, configFile), "");
			writeFileSync(join(ctx.project.path, "tsconfig.json"), "{}");

			const transform = astroWorkers.transformPackageJson;
			if (!transform) {
				throw new Error(
					"The Astro Workers template must transform package scripts"
				);
			}
			const result = await transform(
				{ name: "astro-app", version: "1.0.0" },
				ctx
			);
			expect(result.scripts).toEqual({
				deploy,
				preview: "astro build && astro preview",
				"cf-typegen": typegen,
			});
		}
	);
});
