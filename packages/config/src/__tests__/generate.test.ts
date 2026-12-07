import * as path from "node:path";
import { describe, it } from "vitest";
import { generateTypes } from "../generate";

// The config and generated file share a directory unless a test says otherwise.
const OUTPUT_PATH = "index.d.ts";

describe("generateTypes", () => {
	it("defaults the package import to @cloudflare/config", ({ expect }) => {
		const out = generateTypes({
			configPath: "./cloudflare.config.ts",
			outputPath: OUTPUT_PATH,
		});
		expect(out).toContain(`import("@cloudflare/config").UnwrapConfig`);
		expect(out).toContain(`import("./cloudflare.config").default`);
		expect(out).toContain(
			`type __WorkerConfig = import("@cloudflare/config").UnwrapConfig<__Config["worker"]>;`
		);
	});

	it("accepts a custom packageName", ({ expect }) => {
		const out = generateTypes({
			configPath: "./cloudflare.config.ts",
			outputPath: OUTPUT_PATH,
			packageName: "cf/config",
		});
		expect(out).toContain(`import("cf/config").UnwrapConfig`);
		expect(out).not.toContain(`import("@cloudflare/config")`);
	});

	it("strips .ts/.js/.mts/.mjs extensions from the config import path", ({
		expect,
	}) => {
		for (const ext of ["ts", "js", "mts", "mjs"]) {
			const out = generateTypes({
				configPath: `./cloudflare.config.${ext}`,
				outputPath: OUTPUT_PATH,
			});
			expect(out).toContain(`import("./cloudflare.config").default`);
		}
	});

	it("imports the config relative to the generated file", ({ expect }) => {
		const root = path.resolve("project");
		const out = generateTypes({
			configPath: path.join(root, "cloudflare.config.ts"),
			outputPath: path.join(root, ".cloudflare", "types", "index.d.ts"),
		});
		expect(out).toContain(`import("../../cloudflare.config").default`);
	});

	it("resolves relative paths from the current directory", ({ expect }) => {
		const out = generateTypes({
			configPath: path.join("app", "cloudflare.config.ts"),
			outputPath: path.join(".cloudflare", "types", "index.d.ts"),
		});
		expect(out).toContain(`import("../../app/cloudflare.config").default`);
	});

	it("makes paths into dot-directories explicitly relative", ({ expect }) => {
		const root = path.resolve("project");
		const out = generateTypes({
			configPath: path.join(root, ".config", "cloudflare.config.ts"),
			outputPath: path.join(root, "index.d.ts"),
		});
		expect(out).toContain(`import("./.config/cloudflare.config").default`);
	});

	it("calculates the inferred env in a type alias before the interface extension", ({
		expect,
	}) => {
		const out = generateTypes({
			configPath: "./cloudflare.config.ts",
			outputPath: OUTPUT_PATH,
		});
		expect(out).toContain(
			`type __Env = import("@cloudflare/config").InferEnv<__WorkerConfig>;`
		);
		expect(out).toContain(`interface Env extends __Env {}`);
	});

	it("emits a global script (no top-level import/export, no declare global)", ({
		expect,
	}) => {
		const out = generateTypes({
			configPath: "./cloudflare.config.ts",
			outputPath: OUTPUT_PATH,
		});
		// No top-level `import`/`export` statements — otherwise the file becomes a
		// module and appended runtime types (ambient globals) would be scoped.
		for (const line of out.split("\n")) {
			expect(line).not.toMatch(/^\s*import\s/);
			expect(line).not.toMatch(/^\s*export\s/);
		}
		expect(out).not.toContain("declare global");
	});

	it("declares no per-Worker modules by default", ({ expect }) => {
		const out = generateTypes({ configPath: "./cloudflare.config.ts" });
		expect(out).not.toContain("cloudflare:workers/");
	});

	it("declares a per-Worker module for each Worker in workerModules", ({
		expect,
	}) => {
		const out = generateTypes({
			configPath: "./cloudflare.config.ts",
			packageName: "cf/config",
			workerModules: {
				configWorkerName: "worker-a",
				otherWorkers: [
					{
						name: "worker-b",
						env: { GREETING: { type: "text", value: "hi" } },
					},
				],
			},
		});
		expect(out.slice(out.indexOf(`declare module "cloudflare:workers/`)))
			.toMatchInlineSnapshot(`
			"declare module "cloudflare:workers/worker-a" {
				// Keeps the helper type below from being exported
				export {};
				type __WorkerEnv = __Env;
				export const env: __WorkerEnv;
				export abstract class WorkerEntrypoint<Env = __WorkerEnv, Props = {}> extends CloudflareWorkersModule.WorkerEntrypoint<Env, Props> {}
				export abstract class DurableObject<Env = __WorkerEnv, Props = {}> extends CloudflareWorkersModule.DurableObject<Env, Props> {}
			}
			declare module "cloudflare:workers/worker-b" {
				// Keeps the helper type below from being exported
				export {};
				type __WorkerEnv = import("cf/config").InferEnv<{ env: {"GREETING":{"type":"text","value":"hi"}} }>;
				export const env: __WorkerEnv;
				export abstract class WorkerEntrypoint<Env = __WorkerEnv, Props = {}> extends CloudflareWorkersModule.WorkerEntrypoint<Env, Props> {}
				export abstract class DurableObject<Env = __WorkerEnv, Props = {}> extends CloudflareWorkersModule.DurableObject<Env, Props> {}
			}"
		`);
	});
});
