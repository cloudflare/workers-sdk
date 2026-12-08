import { writeFileSync } from "node:fs";
import * as path from "node:path";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import ts from "typescript";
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
});

describe("generateTypes for JSON", () => {
	runInTempDir();

	it("infers bindings and live Durable Object namespaces from a JSON file", ({
		expect,
	}) => {
		const configPath = "cloudflare.config.json";
		writeFileSync(
			configPath,
			JSON.stringify({
				worker: {
					name: "example",
					compatibilityDate: "2026-11-01",
					env: {
						CACHE: { type: "kv" },
						DB: {
							type: "hyperdrive",
							id: "example-database",
							dev: {
								connectionString:
									"postgres://local-credentials@localhost/example",
							},
						},
						"example-data": {
							type: "json",
							value: { items: ["first", 2, null] },
						},
					},
					exports: {
						Counter: { type: "durable-object", storage: "sqlite" },
						Retired: { type: "durable-object", state: "deleted" },
					},
				},
			})
		);
		const source = generateTypes({
			configPath,
			outputPath: OUTPUT_PATH,
			packageName: "./public",
		});
		expect(source).not.toContain("local-credentials");
		expect(source).not.toContain('import("./cloudflare.config.json")');

		const file = path.resolve(
			import.meta.dirname,
			"../generated-json-config.ts"
		);
		const compilerOptions: ts.CompilerOptions = {
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			target: ts.ScriptTarget.ESNext,
			types: ["@cloudflare/workers-types/experimental"],
			strict: true,
			skipLibCheck: true,
		};
		const host = ts.createCompilerHost(compilerOptions);
		const canonicalFile = host.getCanonicalFileName(file);
		const program = ts.createProgram([file], compilerOptions, {
			...host,
			getCurrentDirectory: () => path.resolve(import.meta.dirname, "../.."),
			getSourceFile: (filename, languageVersion) =>
				host.getCanonicalFileName(path.normalize(filename)) === canonicalFile
					? ts.createSourceFile(
							filename,
							`${source}
					declare const env: Env;
					const cache: KVNamespace = env.CACHE;
					const data: { items: ["first", 2, null] } = env["example-data"];
					const namespace: Cloudflare.GlobalProps["durableNamespaces"] = "Counter";
					// @ts-expect-error Retired namespaces are excluded.
					const retired: Cloudflare.GlobalProps["durableNamespaces"] = "Retired";
				`,
							languageVersion
						)
					: host.getSourceFile(filename, languageVersion),
		});
		expect(
			ts
				.getPreEmitDiagnostics(program)
				.map((diagnostic) =>
					ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")
				)
		).toEqual([]);
	});
});
