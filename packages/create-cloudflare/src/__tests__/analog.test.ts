import { readFileSync, writeFileSync } from "node:fs";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { describe, test, vi } from "vitest";
import analog from "../../templates/analog/c3";
import { createTestContext } from "./helpers";

vi.mock("helpers/compatDate", () => ({
	getWorkerdCompatibilityDate: () => "2026-11-24",
}));

describe("Analog Workers configuration", () => {
	runInTempDir();

	test.for([
		["nitro()", false],
		['nitro({ preset: "node-server", compressPublicAssets: true })', true],
	] as const)(
		"configures %s for Workers",
		async ([nitroCall, hasOptions], { expect }) => {
			const ctx = createTestContext();
			ctx.project.path = process.cwd();
			writeFileSync("tsconfig.json", "{}");
			writeFileSync(
				"vite.config.ts",
				`import analog from '@analogjs/platform';
import angular from '@analogjs/vite-plugin-angular';
import nitro from '@analogjs/vite-plugin-nitro';
import { defineConfig } from 'vite';

export default defineConfig(() => ({
	plugins: [analog(), angular(), ${nitroCall}],
}));`
			);

			if (!analog.configure) {
				throw new Error("The Analog template must configure Nitro for Workers");
			}
			await analog.configure(ctx);

			const config = readFileSync("vite.config.ts", "utf8");
			expect(config).toMatch(
				/analog\(\),\s*angular\(\),\s*nitro\(\{[^}]*preset: ["']cloudflare_module["'][^}]*compatibilityDate: ["']2026-11-24["']/
			);
			if (hasOptions) {
				expect(config).toContain("compressPublicAssets: true");
				expect(config).not.toContain("node-server");
			}
		}
	);
});
