import fs from "node:fs/promises";
import { builtinModules, createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Response } from "miniflare";
import type { TestProject, Vite, Vitest } from "vitest/node";

/** A binding the runner replaces with a stand-in in the loaded Worker. */
export type StandIn =
	| { type: "durable-object"; className: string }
	| { type: "workflow" }
	| { type: "binding" }
	| { type: "d1" }
	| { type: "r2" }
	| { type: "hyperdrive" };

/** What the runner Worker needs to load the Worker under test with `createWorker()`. */
export interface CreateWorkerSource {
	mainModule: string;
	modules: Record<string, string>;
	compatibilityDate: string | undefined;
	compatibilityFlags: string[];
	/** Bindings the runner can hand to the loaded Worker as they are. */
	passthroughBindings: string[];
	/** Bindings the loaded Worker gets stand-ins for, routed back to the runner. */
	standIns: Record<string, StandIn>;
}

interface CreateWorkerSourceOptions {
	main: string | undefined;
	project: TestProject;
	compatibilityDate: string | undefined;
	compatibilityFlags: string[];
	passthroughBindings: string[];
	standIns: Record<string, StandIn>;
	defines: Record<string, string> | undefined;
}

// Wraps the Worker's exports inside the loaded Worker (see `loaded-worker.ts`)
const loadedWorkerRuntimePath = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"../worker/loaded-worker.mjs"
);

// Worker Loader modules have to be provided up front, and a loaded Worker can't
// evaluate modules from Vite's module runner (that needs an unsafe eval
// binding). So `createWorker()` loads a Vite build of `main` instead.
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
			const source = buildWorker(ctx, options).catch((error: unknown) => {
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

type ViteBuild = typeof Vite.build;

/** Imports the copy of Vite that Vitest itself uses. */
async function importVite(ctx: Vitest): Promise<{ build: ViteBuild }> {
	const require = createRequire(path.join(ctx.distPath, "index.js"));
	return import(pathToFileURL(require.resolve("vite")).href);
}

async function buildWorker(
	ctx: Vitest,
	options: CreateWorkerSourceOptions
): Promise<CreateWorkerSource> {
	if (options.main === undefined) {
		throw new Error(
			"`createWorker()` needs the Worker's entrypoint. Set `main` or use a Worker configuration file."
		);
	}
	const { build } = await importVite(ctx);
	const viteConfig = options.project.vite.config;
	// Build with the project's own Vite config, so its plugins, aliases and
	// defines apply to the Worker as they do to the tests.
	const result = await build({
		configFile: viteConfig.configFile ?? false,
		root: viteConfig.root,
		mode: viteConfig.mode,
		logLevel: "warn",
		define: options.defines,
		ssr: {
			target: "webworker",
			noExternal: true,
			resolve: {
				conditions: ["workerd", "worker", "module", "browser"],
				externalConditions: ["workerd", "worker", "module", "browser"],
			},
		},
		build: {
			ssr: options.main,
			write: false,
			minify: false,
			sourcemap: "inline",
			copyPublicDir: false,
			emptyOutDir: false,
			rolldownOptions: {
				external: [/^cloudflare:/, ...nodeBuiltins],
				output: { format: "es", entryFileNames: "worker.js" },
			},
		},
	});
	const outputs = Array.isArray(result) ? result : [result];
	const modules: Record<string, string> = {};
	let entryExports: string[] | undefined;
	for (const output of outputs) {
		if (!("output" in output)) {
			continue;
		}
		for (const chunk of output.output) {
			if (chunk.type === "chunk") {
				modules[chunk.fileName] = chunk.code;
				if (chunk.isEntry) {
					entryExports = chunk.exports;
				}
			}
		}
	}
	if (entryExports === undefined) {
		throw new Error(`Vite didn't produce an entry module for ${options.main}`);
	}
	// The main module re-exports the Worker's exports, wrapped so they see the
	// runner's stand-ins
	modules["loaded-worker.js"] = await fs.readFile(
		loadedWorkerRuntimePath,
		"utf8"
	);
	modules["index.js"] = [
		'import * as worker from "./worker.js";',
		'import { wrapExport } from "./loaded-worker.js";',
		'export { __VITEST_POOL_WORKERS_LOADED_WORKER } from "./loaded-worker.js";',
		...entryExports.map(
			(name, index) =>
				`const export${index} = wrapExport(worker[${JSON.stringify(name)}], ${JSON.stringify(name)});\nexport { export${index} as ${JSON.stringify(name)} };`
		),
	].join("\n");
	return {
		mainModule: "index.js",
		modules,
		compatibilityDate: options.compatibilityDate,
		compatibilityFlags: options.compatibilityFlags,
		passthroughBindings: options.passthroughBindings,
		standIns: options.standIns,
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
