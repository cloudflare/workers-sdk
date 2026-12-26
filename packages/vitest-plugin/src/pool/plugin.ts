import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { warnLegacyPoolOptions } from "./config";
import { beginContainerConfiguration } from "./containers";
import { realPackagePath } from "./helpers";
import { cloudflarePool } from "./pool";
import type { WorkersPoolOptions } from "./config";
import type { ProvidedContext } from "vitest";
import type { Vite, VitestPluginContext } from "vitest/node";

type ProvidedContextKeys = keyof ProvidedContext & string;
declare const explicitInjectTypeArgumentRequired: unique symbol;
type ExplicitInjectTypeArgumentRequired = {
	readonly [explicitInjectTypeArgumentRequired]: never;
};
type WorkerPoolOptionsContextInject = [ProvidedContextKeys] extends [never]
	? <T = unknown>(key: string) => T
	: {
			<K extends ProvidedContextKeys>(key: K): ProvidedContext[K];
			<T = ExplicitInjectTypeArgumentRequired>(
				key: string &
					(T extends ExplicitInjectTypeArgumentRequired ? never : unknown)
			): T;
		};

const cloudflareTestPath = path.resolve(
	import.meta.dirname,
	"../worker/lib/cloudflare/test.mjs"
);

export interface WorkerPoolOptionsContext {
	/**
	 * Access values provided by `globalSetup()` (e.g. ports of servers started
	 * during setup) for use in Miniflare options (e.g. bindings, upstream,
	 * hyperdrives, ...).
	 *
	 * Known `ProvidedContext` keys preserve Vitest's inference and key checking
	 * when the consuming project's augmentation is visible. Use an explicit type
	 * argument for keys provided at runtime but not declared in `ProvidedContext`.
	 * If pnpm resolves a separate Vitest copy and the keys collapse to `never`,
	 * fall back to the wider inject signature instead.
	 */
	inject: WorkerPoolOptionsContextInject;
}

function ensureArrayIncludes<T>(array: T[], items: T[]) {
	for (const item of items) {
		if (!array.includes(item)) {
			array.push(item);
		}
	}
}

function ensureArrayExcludes<T>(array: T[], items: T[]) {
	for (let i = 0; i < array.length; i++) {
		if (items.includes(array[i])) {
			array.splice(i, 1);
			i--;
		}
	}
}

const requiredConditions = ["workerd", "worker", "module", "browser"];
const requiredMainFields = ["browser", "module", "jsnext:main", "jsnext"];

export function cloudflareTest(
	options:
		| WorkersPoolOptions
		| ((
				ctx: WorkerPoolOptionsContext
		  ) => Promise<WorkersPoolOptions> | WorkersPoolOptions)
): Vite.Plugin {
	let cloudflareTestId = "\0cloudflare:test";
	let main: string | undefined;
	return {
		name: "@cloudflare/vitest-plugin",
		api: {
			setMain(newMain: string) {
				main = newMain;
			},
		},
		configureVitest(context: VitestPluginContext) {
			warnLegacyPoolOptions(context.project.config);
			// Keep the ID project-specific so changes to one main don't rerun other
			// projects, but stable across sessions so cached imports still resolve.
			const projectId = crypto
				.createHash("sha256")
				.update(
					JSON.stringify([context.project.config.root, context.project.name])
				)
				.digest("hex");
			cloudflareTestId = `\0cloudflare:test-${projectId}`;
			beginContainerConfiguration(context.project.vitest);
			context.project.config.poolRunner = cloudflarePool(options);
			context.project.config.pool = "cloudflare-pool";
			context.project.config.snapshotEnvironment = "cloudflare:snapshot";
		},
		// Run after `vitest:project` plugin:
		// https://github.com/vitest-dev/vitest/blob/v4.0.18/packages/vitest/src/node/plugins/workspace.ts#L122
		config(config) {
			config.resolve ??= {};
			config.resolve.conditions ??= [];
			config.resolve.mainFields ??= [];
			config.ssr ??= {};

			config.test ??= {};
			config.test.server ??= {};
			config.test.server.deps ??= {};

			// See https://vitest.dev/config/server.html#inline
			// Without this Vitest delegates to native import() for external deps in node_modules
			config.test.server.deps.inline = true;

			// Remove "node" condition added by the `vitest:project` plugin. We're
			// running tests inside `workerd`, not Node.js, so "node" isn't needed.
			ensureArrayExcludes(config.resolve.conditions, ["node"]);

			// Use the same resolve conditions as `wrangler`, minus "import" as this
			// breaks Vite's `require()` resolve
			ensureArrayIncludes(config.resolve.conditions, requiredConditions);

			// Vitest sets this to an empty array if unset, so restore Vite defaults:
			// https://github.com/vitest-dev/vitest/blob/v4.0.18/packages/vitest/src/node/plugins/utils.ts#L121
			ensureArrayIncludes(config.resolve.mainFields, requiredMainFields);

			// Apply `package.json` `browser` field remapping in SSR mode:
			// https://github.com/vitejs/vite/blob/v5.1.4/packages/vite/src/node/plugins/resolve.ts#L175
			config.ssr.target = "webworker";
		},
		resolveId: {
			order: "pre",
			async handler(id, importer, resolveOptions) {
				if (id === "cloudflare:test" || id.startsWith("\0cloudflare:test-")) {
					// Remap IDs from other projects sharing the cache or older sessions.
					// Vitest invalidates cached importers when resolved dependencies change.
					return cloudflareTestId;
				}
				if (!this.environment.config.resolve.preserveSymlinks) {
					return;
				}
				// `this.resolve()` drops `kind`, so a `require()` of a dual-format package
				// would load its `import` entry. `viteResolve()` in the module fallback maps these.
				if (resolveOptions.kind === "require-call") {
					return;
				}
				const resolved = await this.resolve(id, importer, {
					...resolveOptions,
					skipSelf: true,
				});
				if (resolved === null || resolved.external) {
					return resolved;
				}
				return { ...resolved, id: realPackagePath(resolved.id) };
			},
		},
		async load(id) {
			if (id === cloudflareTestId) {
				let contents = await fs.readFile(cloudflareTestPath, "utf8");

				if (main !== undefined) {
					// Inject a side-effect only import of the main entry-point into the test so that Vitest
					// knows to re-run tests when the Worker is modified.
					contents += `import ${JSON.stringify(main)};`;
				}
				return contents;
			}
		},
	};
}
