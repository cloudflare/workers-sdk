import { fileURLToPath } from "node:url";
import ts from "typescript";
import { it } from "vitest";

const source = `
import { DurableObject } from "cloudflare:workers";
import { bindings } from "../bindings";
import { defineWorker } from "../definition";
import { exports as workerExports } from "../exports";
import type { InferEnv, UnwrapConfig } from "../inference";

class Counter extends DurableObject {
	increment(): number {
		return 1;
	}
}

class Chat extends DurableObject {
	post(text: string): string {
		return text;
	}
}

const server = defineWorker({
	name: "do-server",
	compatibilityDate: "2026-09-02",
	entrypoint: {
		default: { fetch: () => new Response() },
		Counter,
		Chat,
	},
	exports: {
		Counter: workerExports.durableObject({ storage: "sqlite" }),
		Chat: workerExports.durableObject({ storage: "sqlite" }),
	},
});

const client = defineWorker({
	name: "do-client",
	compatibilityDate: "2026-09-02",
	env: {
		COUNTER: bindings.durableObject({ worker: server, exportName: "Counter" }),
		CHAT: bindings.durableObject({ worker: server, exportName: "Chat" }),
	},
});

declare const env: InferEnv<UnwrapConfig<typeof client>>;

const counter: DurableObjectNamespace<Counter> = env.COUNTER;
const chat: DurableObjectNamespace<Chat> = env.CHAT;
const incremented: Promise<number> = env.COUNTER.getByName("a").increment();
const posted: Promise<string> = env.CHAT.getByName("a").post("hello");
export { counter, chat, incremented, posted };
`;

const testFilePath = fileURLToPath(
	new URL("durable-object-binding-types-source.ts", import.meta.url)
);
const canonicalize = (fileName: string) =>
	ts.sys.useCaseSensitiveFileNames ? fileName : fileName.toLowerCase();
const canonicalTestFilePath = canonicalize(ts.sys.resolvePath(testFilePath));

it("types a Durable Object binding to another Worker by its exportName", ({
	expect,
}) => {
	const host: ts.LanguageServiceHost = {
		...ts.sys,
		getCompilationSettings: () => ({
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			strict: true,
			target: ts.ScriptTarget.ESNext,
			types: ["@cloudflare/workers-types/experimental"],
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
		const diagnostics = languageService
			.getSemanticDiagnostics(testFilePath)
			.map((diagnostic) =>
				ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")
			);
		expect(diagnostics).toEqual([]);
	} finally {
		languageService.dispose();
	}
}, 30_000);
