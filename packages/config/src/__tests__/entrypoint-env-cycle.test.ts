import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, it } from "vitest";
import { generateTypes } from "../generate";

const require = createRequire(import.meta.url);
const srcDirectory = fileURLToPath(new URL("..", import.meta.url));
const workersTypes =
	require.resolve("@cloudflare/workers-types/experimental/index.d.ts");
const projectDirectory = mkdtempSync(path.join(tmpdir(), "config-env-cycle-"));

afterAll(() => {
	rmSync(projectDirectory, { recursive: true, force: true });
});

function write(fileName: string, contents: string) {
	const filePath = path.join(projectDirectory, fileName);
	mkdirSync(path.dirname(filePath), { recursive: true });
	writeFileSync(filePath, contents);
	return filePath;
}

it("checks a config whose entrypoint handlers read the `Env` inferred from that config", ({
	expect,
}) => {
	// The project that `cf init` generates: the entry module reads `env`, whose
	// type is inferred from the config that imports the entry module.
	const configPath = write(
		"cloudflare.config.ts",
		`
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "config-entrypoint-cycle",
		compatibilityDate: "2026-12-01",
		entrypoint,
		env: {
			WORLD: bindings.text("World"),
		},
	},
});
`
	);
	const entryPath = write(
		"src/index.ts",
		`
import { env } from "cloudflare:workers";

export default {
	fetch() {
		return new Response(\`Hello \${env.WORLD}!\`);
	},
} satisfies ExportedHandler;
`
	);
	const typesPath = write(
		".cloudflare/types/index.d.ts",
		generateTypes({
			configPath,
			outputPath: path.join(projectDirectory, ".cloudflare/types/index.d.ts"),
			packageName: "cf/config",
		})
	);

	const program = ts.createProgram({
		rootNames: [workersTypes, configPath, entryPath, typesPath],
		options: {
			target: ts.ScriptTarget.ES2022,
			lib: ["lib.es2022.d.ts"],
			module: ts.ModuleKind.Preserve,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			types: [],
			paths: { "cf/config": [path.join(srcDirectory, "public.ts")] },
			strict: true,
			noEmit: true,
			allowImportingTsExtensions: true,
			isolatedModules: true,
			verbatimModuleSyntax: true,
			skipLibCheck: true,
		},
	});
	const diagnostics = ts
		.getPreEmitDiagnostics(program)
		.filter((diagnostic) =>
			diagnostic.file?.fileName.startsWith(projectDirectory)
		)
		.map((diagnostic) => {
			const { line } = diagnostic.file
				? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start ?? 0)
				: { line: 0 };
			return `${path.relative(projectDirectory, diagnostic.file?.fileName ?? "")}(${line + 1}): TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`;
		});

	expect(diagnostics).toEqual([]);
});
