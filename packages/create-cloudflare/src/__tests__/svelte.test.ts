import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { getFrameworkCli, runFrameworkGenerator } from "frameworks/index";
import { detectPackageManager } from "helpers/packageManagers";
import { describe, test, vi } from "vitest";
import svelteWorkers from "../../templates/svelte/c3";
import { CF_TYPES_PATH } from "../cf/config";
import { createTestContext } from "./helpers";

vi.mock("@cloudflare/cli-shared-helpers/command");
vi.mock("frameworks/index", async (importOriginal) => ({
	...(await importOriginal<typeof import("frameworks/index")>()),
	runFrameworkGenerator: vi.fn(),
}));
vi.mock("helpers/compatDate", () => ({
	getWorkerdCompatibilityDate: () => "2026-12-01",
}));

function createContext() {
	const ctx = createTestContext();
	ctx.project.path = process.cwd();
	ctx.template = svelteWorkers;
	return ctx;
}

describe("SvelteKit generation", () => {
	runInTempDir();

	test("adds the native Cloudflare adapter before installing dependencies", async ({
		expect,
	}) => {
		const ctx = createContext();
		await svelteWorkers.generate?.(ctx);
		expect(runFrameworkGenerator).toHaveBeenCalledExactlyOnceWith(ctx, [
			"create",
			ctx.project.name,
		]);
		expect(runCommand).toHaveBeenCalledExactlyOnceWith(
			[
				...detectPackageManager().dlx,
				getFrameworkCli(ctx),
				"add",
				"--no-install",
				"--no-git-check",
				"sveltekit-adapter=adapter:cloudflare",
			],
			{ cwd: ctx.project.path }
		);
		expect(runCommand).toHaveBeenCalledAfter(vi.mocked(runFrameworkGenerator));
		const config = readFileSync("cloudflare.config.ts", "utf8");
		expect(config).toContain('name: "test"');
		expect(config).toContain('compatibilityDate: "2026-12-01"');
		expect(readFileSync(".gitignore", "utf8")).toContain(".cloudflare");
		expect(existsSync("wrangler.jsonc")).toBe(false);
		expect(svelteWorkers.typesPath).toBe(CF_TYPES_PATH);
	});

	test("preserves Cloudflare configuration created by the Svelte CLI", async ({
		expect,
	}) => {
		const source = 'export default { worker: { name: "existing", env: {} } };';
		writeFileSync("cloudflare.config.ts", source);
		await svelteWorkers.generate?.(createContext());
		expect(readFileSync("cloudflare.config.ts", "utf8")).toBe(source);
	});
});

describe("SvelteKit Workers scripts", () => {
	runInTempDir();

	test.for([
		{ language: "ts", usesCf: true },
		{ language: "js", usesCf: true },
		{ language: "ts", usesCf: false },
		{ language: "js", usesCf: false },
	])(
		"generates scripts for $language with cf=$usesCf",
		async ({ language, usesCf }, { expect }) => {
			const ctx = createContext();
			if (language === "ts") {
				writeFileSync(join(ctx.project.path, "tsconfig.json"), "{}");
			}
			if (usesCf) {
				writeFileSync("cloudflare.config.ts", "export default {};");
			}
			const transform = svelteWorkers.transformPackageJson;
			if (!transform) {
				throw new Error(
					"The SvelteKit template must transform package scripts"
				);
			}
			const result = await transform(
				{ name: "svelte-app", version: "1.0.0" },
				ctx
			);
			expect(result.scripts).toMatchObject({
				preview: expect.stringContaining(
					`run build && ${usesCf ? "vite preview" : "wrangler dev"}`
				),
				deploy: usesCf
					? "cf deploy"
					: expect.stringContaining("run build && wrangler deploy"),
			});
			if (language === "ts") {
				expect(result.scripts).toHaveProperty(
					"cf-typegen",
					usesCf
						? "cf workers types"
						: "wrangler types --include-main-module=false ./src/worker-configuration.d.ts"
				);
			} else {
				expect(result.scripts).not.toHaveProperty("cf-typegen");
			}
		}
	);
});
