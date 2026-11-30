import { readFileSync, writeFileSync } from "node:fs";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { runFrameworkGenerator } from "frameworks/index";
import { describe, test, vi } from "vitest";
import analog from "../../templates/analog/c3";
import { createTestContext } from "./helpers";

vi.mock("frameworks/index", () => ({ runFrameworkGenerator: vi.fn() }));

vi.mock("helpers/compatDate", () => ({
	getWorkerdCompatibilityDate: () => "2026-11-24",
}));

describe("Analog Workers scaffolding", () => {
	test.for([["--server=nestjs"], ["--server", "nestjs"]])(
		"rejects %j before running the generator",
		async (additionalArgs, { expect }) => {
			const ctx = createTestContext();
			ctx.args.additionalArgs = additionalArgs;
			if (!analog.generate) {
				throw new Error("The Analog template must run a generator");
			}
			await expect(analog.generate(ctx)).rejects.toThrow(
				"C3 requires the Nitro server for Analog on Cloudflare Workers"
			);
			expect(runFrameworkGenerator).not.toHaveBeenCalled();
		}
	);

	test.for([
		["--template", "angular-v21"],
		["--template=angular-v21"],
		["-t", "angular-v21"],
		["-t=angular-v21"],
	])(
		"rejects unsupported starter %j before scaffolding",
		async (additionalArgs, { expect }) => {
			const ctx = createTestContext();
			ctx.args.additionalArgs = additionalArgs;
			if (!analog.generate) {
				throw new Error("The Analog template must run a generator");
			}
			await expect(analog.generate(ctx)).rejects.toThrow(
				"The Analog angular-v21 starter does not include the Nitro plugin required for Cloudflare Workers"
			);
			expect(runFrameworkGenerator).not.toHaveBeenCalled();
		}
	);

	test("leaves flags after the generator delimiter alone", async ({
		expect,
	}) => {
		const ctx = createTestContext();
		ctx.args.additionalArgs = [
			"--",
			"--server=nestjs",
			"--template=angular-v21",
		];
		if (!analog.generate) {
			throw new Error("The Analog template must run a generator");
		}
		await analog.generate(ctx);
		expect(runFrameworkGenerator).toHaveBeenCalledWith(
			ctx,
			expect.arrayContaining(["--template=latest"])
		);
	});

	test.for([
		["--template", "minimal"],
		["--template=minimal"],
		["-t", "minimal"],
		["-t=minimal"],
	])(
		"does not override the forwarded template %j",
		async (additionalArgs, { expect }) => {
			const ctx = createTestContext();
			ctx.args.additionalArgs = additionalArgs;
			if (!analog.generate) {
				throw new Error("The Analog template must run a generator");
			}
			await analog.generate(ctx);
			expect(runFrameworkGenerator).toHaveBeenLastCalledWith(
				ctx,
				expect.not.arrayContaining(["--template=latest"])
			);
		}
	);
});

async function configureAnalog(plugins: string) {
	const ctx = createTestContext();
	ctx.project.path = process.cwd();
	writeFileSync("tsconfig.json", "{}");
	writeFileSync(
		"wrangler.jsonc",
		JSON.stringify({
			main: "dist/analog/server/index.mjs",
			assets: { binding: "ASSETS", directory: "dist/analog/public" },
		})
	);
	writeFileSync(
		"vite.config.ts",
		`import analog from '@analogjs/platform';
import angular from '@analogjs/vite-plugin-angular';
import nitro from '@analogjs/vite-plugin-nitro';
import { defineConfig } from 'vite';

export default defineConfig(() => ({
	plugins: [${plugins}],
}));`
	);
	if (!analog.configure) {
		throw new Error("The Analog template must configure Nitro for Workers");
	}
	await analog.configure(ctx);
}

describe("Analog Workers configuration", () => {
	runInTempDir();

	test.for([
		"analog({ ssr: false }), angular(), nitro({ static: true })",
		"nitro(), analog({ static: true }), angular()",
		"analog(), angular(), nitro({ static: false, analog: { static: true } })",
	])(
		"configures assets and SPA routing for %s",
		async (plugins, { expect }) => {
			await configureAnalog(plugins);
			expect(JSON.parse(readFileSync("wrangler.jsonc", "utf8"))).toEqual({
				assets: {
					directory: "dist/analog/public",
					not_found_handling: "single-page-application",
				},
			});
		}
	);

	test("keeps the Worker when nested Analog options turn off static mode", async ({
		expect,
	}) => {
		await configureAnalog(
			"analog(), angular(), nitro({ static: true, analog: { static: false } })"
		);
		expect(JSON.parse(readFileSync("wrangler.jsonc", "utf8"))).toEqual({
			main: "dist/analog/server/index.mjs",
			assets: { binding: "ASSETS", directory: "dist/analog/public" },
		});
	});

	test.for([
		["nitro()", false],
		['nitro({ preset: "node-server", compressPublicAssets: true })', true],
	] as const)(
		"configures %s for Workers",
		async ([nitroCall, hasOptions], { expect }) => {
			await configureAnalog(`analog(), angular(), ${nitroCall}`);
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

	test.for([
		["analog(), angular()", "no nitro() call found in vite.config.ts"],
		[
			"analog(), angular(), nitro(sharedOptions)",
			"expected nitro() in vite.config.ts to receive an object literal or no arguments",
		],
	] as const)(
		"rejects unsupported plugins: %s",
		async ([plugins, message], { expect }) => {
			await expect(configureAnalog(plugins)).rejects.toThrow(message);
		}
	);
});
