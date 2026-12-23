import { builtinModules } from "node:module";
import esbuild from "esbuild";
import { Response } from "miniflare";
import type { Vitest } from "vitest/node";

/** What the runner Worker needs to load the Worker under test with `createWorker()`. */
export interface CreateWorkerSource {
	mainModule: string;
	modules: Record<string, string>;
	compatibilityDate: string | undefined;
	compatibilityFlags: string[];
	/** Bindings the runner can hand to the loaded Worker as they are. */
	passthroughBindings: string[];
}

interface CreateWorkerSourceOptions {
	main: string | undefined;
	compatibilityDate: string | undefined;
	compatibilityFlags: string[];
	passthroughBindings: string[];
	defines: Record<string, string> | undefined;
}

// Worker Loader modules have to be provided up front, so `createWorker()`
// loads a bundle of `main` rather than going through Vite's module runner.
const nodeBuiltins = [
	...builtinModules,
	...builtinModules.map((name) => `node:${name}`),
];

/**
 * Bundles the Worker under test for `createWorker()`, rebuilding only after a
 * file Vite watches changes.
 *
 * @param ctx The Vitest instance, used to invalidate the bundle on file changes.
 * @param options The Worker's entrypoint and runtime settings.
 * @returns A function returning the current bundle.
 */
export function createWorkerSourceProvider(
	ctx: Vitest,
	options: CreateWorkerSourceOptions
): () => Promise<CreateWorkerSource> {
	const changes = getFileChangeCounter(ctx);
	let cached:
		| { changes: number; source: Promise<CreateWorkerSource> }
		| undefined;

	return () => {
		if (cached === undefined || cached.changes !== changes.value) {
			const source = bundleWorker(options).catch((error: unknown) => {
				cached = undefined;
				throw error;
			});
			cached = { changes: changes.value, source };
		}
		return cached.source;
	};
}

// Miniflare is rebuilt whenever options change, so watch for file changes once
// per Vitest instance rather than once per bundle provider.
const fileChangeCounters = new WeakMap<Vitest, { value: number }>();
function getFileChangeCounter(ctx: Vitest): { value: number } {
	let counter = fileChangeCounters.get(ctx);
	if (counter === undefined) {
		const newCounter = { value: 0 };
		const increment = () => newCounter.value++;
		ctx.vite.watcher.on("change", increment);
		ctx.vite.watcher.on("add", increment);
		ctx.vite.watcher.on("unlink", increment);
		fileChangeCounters.set(ctx, newCounter);
		counter = newCounter;
	}
	return counter;
}

async function bundleWorker(
	options: CreateWorkerSourceOptions
): Promise<CreateWorkerSource> {
	if (options.main === undefined) {
		throw new Error(
			"`createWorker()` needs the Worker's entrypoint. Set `main` or use a Worker configuration file."
		);
	}
	const result = await esbuild.build({
		entryPoints: { index: options.main },
		bundle: true,
		format: "esm",
		platform: "neutral",
		target: "esnext",
		conditions: ["workerd", "worker", "module", "browser"],
		mainFields: ["browser", "module", "main"],
		external: ["cloudflare:*", ...nodeBuiltins],
		define: options.defines,
		sourcemap: "inline",
		outdir: "/",
		write: false,
		logLevel: "silent",
	});
	const [output] = result.outputFiles;
	return {
		mainModule: "index.js",
		modules: { "index.js": output.text },
		compatibilityDate: options.compatibilityDate,
		compatibilityFlags: options.compatibilityFlags,
		passthroughBindings: options.passthroughBindings,
	};
}

/**
 * Handles the runner's `GET /create-worker` loopback request.
 *
 * @param getSource Returns the current bundle of the Worker under test.
 * @returns The bundle and the settings to load it with, as JSON.
 */
export async function handleCreateWorkerRequest(
	getSource: () => Promise<CreateWorkerSource>
): Promise<Response> {
	try {
		return Response.json(await getSource());
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return new Response(message, { status: 500 });
	}
}
