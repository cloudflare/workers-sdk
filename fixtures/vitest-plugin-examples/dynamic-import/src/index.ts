import { DurableObject } from "cloudflare:workers";
import { waitForEvaluationToStart } from "./abort-during-import/evaluation";

// Durable Object that uses dynamic import() in fetch handler.
// Regression test for https://github.com/cloudflare/workers-sdk/issues/5387
export class GreeterDO extends DurableObject {
	async fetch(request: Request): Promise<Response> {
		const { greet } = await import("./greeting");
		return new Response(greet("DO"));
	}
}

const abortDuringImportModules = {
	warm: () => import("./abort-during-import/warm"),
	cold: () => import("./abort-during-import/cold"),
	evaluating: () => import("./abort-during-import/evaluating"),
	reset: () => import("./abort-during-import/reset"),
	"abort-all": () => import("./abort-during-import/abort-all"),
};
export type AbortDuringImportModule = keyof typeof abortDuringImportModules;

// Durable Object that is aborted while one of its dynamic imports is in
// progress. Regression test for https://github.com/cloudflare/workers-sdk/issues/16785
export class ImporterDO extends DurableObject {
	async importModule(name: AbortDuringImportModule): Promise<string> {
		const { value } = await abortDuringImportModules[name]();
		return value;
	}

	// Starts importing `name` and returns while the import is in progress.
	startImport(name: AbortDuringImportModule): void {
		void abortDuringImportModules[name]().catch(() => {});
	}

	// Starts importing `name`, then aborts this object before the module has
	// been fetched.
	startImportAndAbort(name: AbortDuringImportModule): void {
		this.startImport(name);
		this.ctx.abort("aborted during an import");
	}

	// Starts importing `name`, then aborts this object while the module is
	// evaluating.
	async startImportAndAbortWhileEvaluating(
		name: AbortDuringImportModule
	): Promise<void> {
		this.startImport(name);
		await waitForEvaluationToStart(name);
		this.ctx.abort("aborted while a module was evaluating");
	}
}

export default {
	async fetch(
		request: Request,
		_env: unknown,
		_ctx: ExecutionContext
	): Promise<Response> {
		// Dynamic import inside a fetch handler — this is the pattern that
		// triggers the cross-DO I/O violation in vitest-plugin 0.13.x
		// when called via `exports.default.fetch()` in tests.
		// See: https://github.com/cloudflare/workers-sdk/issues/12924
		const { greet } = await import("./greeting");
		return new Response(greet("World"));
	},
} satisfies ExportedHandler;
