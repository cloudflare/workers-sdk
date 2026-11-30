import { fileURLToPath } from "node:url";
import ts from "typescript";
import { it } from "vitest";

const source = `
import { defineConfig, defineContainer, defineWorker } from "../definition";

defineConfig({
	worker: {
		name: "inline-worker",
		compatibilityDate: "2026-09-25",
		env: { MESSAGE: { type: "text", value: "inline-message" } },
		exports: { Counter: { type: "durable-object", storage: "sqlite" } },
	},
	containers: [
		{
			name: "inline-container",
			image: { dockerfile: "./inline.Dockerfile" },
		},
	],
});

defineWorker({
	name: "standalone-worker",
	compatibilityDate: "2026-09-25",
});

defineContainer({
	name: "standalone-container",
	image: { dockerfile: "./Dockerfile" },
});

defineConfig(() => ({
	worker: { name: "factory-worker", compatibilityDate: "2026-09-26" },
}));

defineConfig(async () => ({
	worker: { name: "async-factory-worker", compatibilityDate: "2026-09-27" },
}));

defineConfig({
	worker: async () => ({
		name: "nested-async-worker",
		compatibilityDate: "2026-09-28",
	}),
});

defineWorker(async () => ({
	name: "async-standalone-worker",
	compatibilityDate: "2026-09-29",
}));
`;
const testFilePath = fileURLToPath(
	new URL("inline-worker-jsdoc.ts", import.meta.url)
);
const canonicalize = (fileName: string) =>
	ts.sys.useCaseSensitiveFileNames ? fileName : fileName.toLowerCase();
const canonicalTestFilePath = canonicalize(ts.sys.resolvePath(testFilePath));

it("preserves JSDoc for define helper fields", ({ expect }) => {
	const host: ts.LanguageServiceHost = {
		...ts.sys,
		getCompilationSettings: () => ({
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			strict: true,
			target: ts.ScriptTarget.ESNext,
		}),
		getDefaultLibFileName: ts.getDefaultLibFilePath,
		getScriptFileNames: () => [testFilePath],
		getScriptSnapshot: (fileName) => {
			const contents =
				canonicalize(ts.sys.resolvePath(fileName)) === canonicalTestFilePath
					? source
					: ts.sys.readFile(fileName);
			return contents === undefined
				? undefined
				: ts.ScriptSnapshot.fromString(contents);
		},
		getScriptVersion: () => "0",
		useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
	};
	const languageService = ts.createLanguageService(host);

	try {
		expect(languageService.getSemanticDiagnostics(testFilePath)).toEqual([]);

		for (const [marker, expectedDocumentation] of [
			['name: "inline-worker"', "The name of your Worker."],
			[
				'compatibilityDate: "2026-09-25"',
				"which version of the Workers runtime is used.",
			],
			[
				'value: "inline-message"',
				"The string value made available to the Worker.",
			],
			['storage: "sqlite"', "Selects the SQLite-backed storage engine"],
			['name: "inline-container"', "Name of the application."],
			[
				'image: { dockerfile: "./inline.Dockerfile" }',
				"The image to build or deploy.",
			],
			['dockerfile: "./inline.Dockerfile"', "The path to a Dockerfile."],
			['name: "standalone-worker"', "The name of your Worker."],
			['name: "standalone-container"', "Name of the application."],
			[
				'image: { dockerfile: "./Dockerfile" }',
				"The image to build or deploy.",
			],
			['dockerfile: "./Dockerfile"', "The path to a Dockerfile."],
			['name: "factory-worker"', "The name of your Worker."],
			['name: "async-factory-worker"', "The name of your Worker."],
			['name: "nested-async-worker"', "The name of your Worker."],
			['name: "async-standalone-worker"', "The name of your Worker."],
		] as const) {
			const info = languageService.getQuickInfoAtPosition(
				testFilePath,
				source.indexOf(marker)
			);
			expect(ts.displayPartsToString(info?.documentation), marker).toContain(
				expectedDocumentation
			);
		}
	} finally {
		languageService.dispose();
	}
}, 10_000);
