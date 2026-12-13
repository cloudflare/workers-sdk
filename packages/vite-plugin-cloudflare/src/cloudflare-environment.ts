import assert from "node:assert";
import { nonPrefixedNodeModules } from "@cloudflare/unenv-preset";
import { isObservabilityEnabled } from "@cloudflare/workers-utils/config";
import * as vite from "vite";
import { nodeBuiltinsRE } from "./nodejs-compat";
import { additionalModuleRE } from "./plugins/additional-modules";
import {
	ENVIRONMENT_NAME_HEADER,
	GET_EXPORT_TYPES_PATH,
	INIT_PATH,
	IS_ENTRY_WORKER_HEADER,
	IS_PARENT_ENVIRONMENT_HEADER,
	UNKNOWN_HOST,
	VIRTUAL_WORKER_ENTRY,
	WORKER_ENTRY_PATH_HEADER,
} from "./shared";
import { debuglog, getOutputDirectory, isRolldown } from "./utils";
import type { ExportTypes } from "./export-types";
import type {
	ResolvedWorkerConfig,
	WorkersResolvedConfig,
} from "./plugin-config";
import type { MessageEvent, Miniflare, WebSocket } from "miniflare";
import type { FetchFunctionOptions } from "vite/module-runner";

export const MAIN_ENTRY_NAME = "index";

interface WebSocketContainer {
	webSocket?: WebSocket;
	messageBuffers?: string[];
}

const webSocketUndefinedError = "The WebSocket is undefined";

function createHotChannel(
	webSocketContainer: WebSocketContainer
): vite.HotChannel {
	const listenersMap = new Map<string, Set<vite.HotChannelListener>>();

	const client: vite.HotChannelClient = {
		send(payload) {
			const webSocket = webSocketContainer.webSocket;
			assert(webSocket, webSocketUndefinedError);

			webSocket.send(JSON.stringify(payload));
		},
	};

	function onMessage(event: MessageEvent) {
		const payload = JSON.parse(event.data.toString()) as vite.CustomPayload;
		const listeners = listenersMap.get(payload.event) ?? new Set();

		for (const listener of listeners) {
			listener(payload.data, client);
		}
	}

	return {
		send(payload) {
			const webSocket = webSocketContainer.webSocket;
			const message = JSON.stringify(payload);

			if (!webSocket) {
				webSocketContainer.messageBuffers ??= [];
				webSocketContainer.messageBuffers.push(message);
				return;
			}

			webSocket.send(message);
		},
		on(event: string, listener: vite.HotChannelListener) {
			const listeners = listenersMap.get(event) ?? new Set();

			listeners.add(listener);
			listenersMap.set(event, listeners);
		},
		off(event: string, listener: vite.HotChannelListener) {
			listenersMap.get(event)?.delete(listener);
		},
		listen() {
			const webSocket = webSocketContainer.webSocket;
			assert(webSocket, webSocketUndefinedError);

			webSocket.addEventListener("message", onMessage);
		},
		close() {
			const webSocket = webSocketContainer.webSocket;
			assert(webSocket, webSocketUndefinedError);

			webSocket.removeEventListener("message", onMessage);
		},
	};
}

export class CloudflareDevEnvironment extends vite.DevEnvironment {
	#webSocketContainer: WebSocketContainer;

	constructor(name: string, config: vite.ResolvedConfig) {
		// It would be good if we could avoid passing this object around and mutating it
		const webSocketContainer: WebSocketContainer = {};
		super(name, config, {
			hot: true,
			transport: createHotChannel(webSocketContainer),
		});
		this.#webSocketContainer = webSocketContainer;
	}

	async initRunner(
		miniflare: Miniflare,
		workerConfig: ResolvedWorkerConfig,
		options: { isEntryWorker: boolean; isParentEnvironment: boolean }
	): Promise<void> {
		const { CoreHeaders } = await import("miniflare");
		const response = await miniflare.dispatchFetch(
			new URL(INIT_PATH, UNKNOWN_HOST),
			{
				headers: {
					[CoreHeaders.ROUTE_OVERRIDE]: workerConfig.name,
					[WORKER_ENTRY_PATH_HEADER]: encodeURIComponent(
						workerConfig.entrypoint
					),
					[IS_ENTRY_WORKER_HEADER]: String(options.isEntryWorker),
					[ENVIRONMENT_NAME_HEADER]: this.name,
					[IS_PARENT_ENVIRONMENT_HEADER]: String(options.isParentEnvironment),
					upgrade: "websocket",
				},
			}
		);
		assert(
			response.ok,
			`Failed to initialize module runner, error: ${await response.text()}`
		);
		const webSocket = response.webSocket;
		assert(webSocket, "Failed to establish WebSocket");
		webSocket.accept();
		this.#webSocketContainer.webSocket = webSocket;

		if (this.#webSocketContainer.messageBuffers) {
			for (const bufferedMessage of this.#webSocketContainer.messageBuffers) {
				webSocket.send(bufferedMessage);
			}

			delete this.#webSocketContainer.messageBuffers;
		}
	}

	async fetchWorkerExportTypes(
		miniflare: Miniflare,
		workerConfig: ResolvedWorkerConfig
	): Promise<ExportTypes> {
		// Wait for dependencies to be optimized before making the request
		await this.depsOptimizer?.init();

		const { CoreHeaders } = await import("miniflare");
		const response = await miniflare.dispatchFetch(
			new URL(GET_EXPORT_TYPES_PATH, UNKNOWN_HOST),
			{
				headers: {
					[CoreHeaders.ROUTE_OVERRIDE]: workerConfig.name,
				},
			}
		);
		if (!response.ok) {
			const status = [response.status, response.statusText]
				.filter(Boolean)
				.join(" ");
			throw new Error(
				`Failed to fetch export types for Worker "${workerConfig.name}" (${status}): ${await response.text()}`
			);
		}
		const json = await response.json();

		return json as ExportTypes;
	}

	override async fetchModule(
		id: string,
		importer?: string,
		options?: FetchFunctionOptions
	): Promise<vite.FetchResult> {
		// Additional modules (CompiledWasm, Data, Text)
		if (additionalModuleRE.test(id)) {
			return {
				externalize: id,
				type: "module",
			};
		}
		return super.fetchModule(id, importer, options);
	}
}

export const cloudflareBuiltInModules = [
	"cloudflare:durable-objects",
	"cloudflare:email",
	"cloudflare:node",
	"cloudflare:sockets",
	"cloudflare:workers",
	"cloudflare:workflows",
];

const defaultConditions = ["workerd", "worker", "module", "browser"];

// workerd runs every es2026 feature natively, including `using` and `await using`.
// Oxc (Vite 8) accepts an es2026 target, so it leaves them as written instead of
// lowering them to `_usingCtx` helpers. esbuild (Vite 6 and 7) has no es2026
// target and rejects the string, so it stays on es2024 and is told about
// `using` through `esbuildSupported` instead.
// v8 supports es2024 features as of 11.9
// workerd uses [v8 version 14.2 as of 2025-10-17](https://developers.cloudflare.com/workers/platform/changelog/#2025-10-17)
const target = isRolldown ? "es2026" : "es2024";
// `build.cssTarget` defaults to `build.target`, and Vite's lightningcss target
// conversion has no es2026 entry, so CSS keeps the es2024 target.
const defaultCssTarget = "es2024";

// Syntax newer than es2024 that workerd runs natively, so esbuild should emit
// it as written. Kept in step with Wrangler's COMMON_ESBUILD_OPTIONS.
const esbuildSupported = { using: true };

// TODO: consider removing in next major to use default extensions
const resolveExtensions = [
	".mjs",
	".js",
	".mts",
	".ts",
	".jsx",
	".tsx",
	".json",
	".cjs",
	".cts",
	".ctx",
];

/**
 * Worker source maps are written to the Worker's build output rather than its
 * public assets. Stack traces are shown in Workers Observability, so emit them
 * by default when the Worker enables it. Vite's `build.sourcemap` overrides the
 * default.
 */
function getWorkerSourcemap(
	userConfig: vite.UserConfig,
	environmentName: string,
	workerConfig: ResolvedWorkerConfig
): vite.BuildEnvironmentOptions["sourcemap"] {
	return (
		userConfig.environments?.[environmentName]?.build?.sourcemap ??
		userConfig.build?.sourcemap ??
		isObservabilityEnabled(workerConfig.observability)
	);
}

/**
 * Vite merges the array-valued `build.cssTarget` returned from `configEnvironment`
 * with the user's value by appending, and Lightning CSS then takes the lowest
 * version per browser. A plugin default would therefore lower the user's pinned
 * targets, so only provide the default when the user has not set one.
 */
function getWorkerCssTarget(
	userConfig: vite.UserConfig,
	environmentName: string
): vite.BuildEnvironmentOptions["cssTarget"] {
	const userCssTarget =
		userConfig.environments?.[environmentName]?.build?.cssTarget ??
		userConfig.build?.cssTarget;

	return userCssTarget === undefined ? defaultCssTarget : undefined;
}

export function createCloudflareEnvironmentOptions({
	workerConfig,
	userConfig,
	mode,
	environmentName,
	isParentEnvironment,
	hasNodeJsCompat,
}: {
	workerConfig: ResolvedWorkerConfig;
	userConfig: vite.UserConfig;
	mode: vite.ConfigEnv["mode"];
	environmentName: string;
	isParentEnvironment: boolean;
	hasNodeJsCompat: boolean;
}): vite.EnvironmentOptions {
	const rollupOptions = isParentEnvironment
		? {
				input: {
					[MAIN_ENTRY_NAME]: VIRTUAL_WORKER_ENTRY,
				},
				// workerd checks the types of the exports so we need to ensure that additional exports are not added to the entry module
				preserveEntrySignatures: "strict" as const,
			}
		: {};
	const define = getProcessEnvReplacements(hasNodeJsCompat, mode);

	return {
		resolve: {
			// Note: in order for ssr pre-bundling to take effect we need to ask vite to treat all
			//       dependencies as not external
			noExternal: true,
			// We want to use `workerd` package exports if available (e.g. for postgres).
			conditions: [...defaultConditions, "development|production"],
			// The Cloudflare ones are proper builtins in the environment
			builtins: [...cloudflareBuiltInModules],
		},
		define,
		dev: {
			createEnvironment(name, config) {
				// CloudflareDevEnvironment requires initRunner() to be called
				// via configureServer. If that hook was stripped, fall back
				// to a standard Vite environment. This is needed to support
				// React Router's child compiler, which is a separate Vite dev server
				// that runs during the build.
				const hasConfigureServer = config.plugins.some(
					(plugin) =>
						plugin.name === "vite-plugin-cloudflare:dev" &&
						plugin.configureServer !== undefined
				);
				if (!hasConfigureServer) {
					return vite.createRunnableDevEnvironment(name, config);
				}
				return new CloudflareDevEnvironment(name, config);
			},
		},
		build: {
			createEnvironment(name, config) {
				return new vite.BuildEnvironment(name, config);
			},
			target,
			cssTarget: getWorkerCssTarget(userConfig, environmentName),
			emitAssets: true,
			outDir: getOutputDirectory(userConfig, environmentName),
			sourcemap: getWorkerSourcemap(userConfig, environmentName, workerConfig),
			copyPublicDir: false,
			ssr: true,
			...(isRolldown
				? {
						rolldownOptions: {
							...rollupOptions,
							platform: "neutral",
							resolve: {
								extensions: resolveExtensions,
							},
						},
					}
				: {
						rollupOptions,
					}),
		},
		optimizeDeps: {
			// Note: ssr pre-bundling is opt-in and we need to enable it by setting `noDiscovery` to false
			noDiscovery: false,
			// Workaround for https://github.com/vitejs/vite/issues/20867
			// Longer term solution is to use full-bundle mode rather than `optimizeDeps`
			ignoreOutdatedRequests: true,
			// We need to normalize the path as it is treated as a glob and backslashes are therefore treated as escape characters.
			entries: vite.normalizePath(workerConfig.entrypoint),
			exclude: [
				...cloudflareBuiltInModules,
				...nonPrefixedNodeModules,
				...nonPrefixedNodeModules.map((module) => `node:${module}`),
				// New Node.js built-in modules are only published with the `node:` prefix.
				...["node:sea", "node:sqlite", "node:test", "node:test/reporters"],
			],
			...(isRolldown
				? {
						rolldownOptions: {
							platform: "neutral",
							resolve: {
								conditionNames: [...defaultConditions, "development"],
								extensions: resolveExtensions,
							},
							transform: {
								target,
								define,
							},
							plugins: [
								// In Vite 8, `require` calls are not automatically replaced when the format is ESM and `platform` is `neutral`
								vite.esmExternalRequirePlugin({
									external: [nodeBuiltinsRE],
									skipDuplicateCheck: true,
								}),
							],
						},
					}
				: {
						esbuildOptions: {
							platform: "neutral",
							conditions: [...defaultConditions, "development"],
							resolveExtensions,
							target,
							supported: esbuildSupported,
							define,
						},
					}),
		},
		// We manually set `process.env` replacements using `define`
		keepProcessEnv: true,
	};
}

/**
 * Gets `process.env` replacement values.
 * `process.env.NODE_ENV` is always replaced.
 * `process.env` is replaced with an empty object if `nodejs_compat` is not enabled
 * @param hasNodeJsCompat - whether `nodejs_compat` is enabled
 * @param mode - the Vite mode
 * @returns replacement values
 */
function getProcessEnvReplacements(
	hasNodeJsCompat: boolean,
	mode: vite.ConfigEnv["mode"]
): Record<string, string> {
	const nodeEnv = process.env.NODE_ENV || mode;
	const nodeEnvReplacements = {
		"process.env.NODE_ENV": JSON.stringify(nodeEnv),
		"global.process.env.NODE_ENV": JSON.stringify(nodeEnv),
		"globalThis.process.env.NODE_ENV": JSON.stringify(nodeEnv),
	};

	return hasNodeJsCompat
		? nodeEnvReplacements
		: {
				...nodeEnvReplacements,
				"process.env": "{}",
				"global.process.env": "{}",
				"globalThis.process.env": "{}",
			};
}

/**
 * On Vite 6 and 7, Vite's `vite:esbuild-transpile` build plugin lowers each
 * chunk to `build.target` with the top-level `esbuild` options. Those options
 * have no per-environment form, and setting `supported.using` on them would
 * also leave `using` unlowered in the client bundle. Each environment's
 * `config` reads its own resolved options before falling back to the top
 * level, so giving the Worker environments their own `esbuild` scopes the
 * override to them.
 */
export function applyWorkerEsbuildSupported(
	resolvedViteConfig: vite.ResolvedConfig,
	environmentNames: Iterable<string>
): void {
	if (isRolldown) {
		return;
	}

	/* eslint-disable-next-line @typescript-eslint/no-deprecated --
		We only reach this on Vite 6 and 7, where `esbuild` is the live option.
		Vite 8 deprecates it in favour of `oxc` and returns above. */
	const topLevelEsbuild = resolvedViteConfig.esbuild;
	if (topLevelEsbuild === false) {
		return;
	}

	const esbuild = {
		...topLevelEsbuild,
		supported: { ...topLevelEsbuild.supported, ...esbuildSupported },
	};

	for (const environmentName of environmentNames) {
		const environment = resolvedViteConfig.environments[environmentName];
		if (environment) {
			Object.assign(environment, { esbuild });
		}
	}
}

/**
 * The dependency optimizer bundles with `platform: "neutral"`, which gives the
 * bundler no `mainFields`. It then ignores a package's `main` field and can
 * only resolve a directory through an `index.*` file, so a `require()` of a
 * package directory such as `require("../..")` fails to resolve even though a
 * Worker build resolves it. Unless the optimizer's `mainFields` is set, which
 * includes an empty list, it follows the environment's `resolve.mainFields` in
 * the same order as a Worker build, with `main` as the final fallback.
 *
 * This runs once the config is resolved, so that a value set in the Vite config
 * or by another plugin is never merged with, or overwritten by, the default.
 */
export function applyWorkerOptimizerMainFields(
	resolvedViteConfig: vite.ResolvedConfig,
	environmentNames: Iterable<string>
): void {
	for (const environmentName of environmentNames) {
		const environment = resolvedViteConfig.environments[environmentName];
		if (!environment) {
			continue;
		}

		const mainFields = [...environment.resolve.mainFields];
		if (!mainFields.includes("main")) {
			mainFields.push("main");
		}

		const optimizeDeps = environment.optimizeDeps;
		if (isRolldown) {
			optimizeDeps.rolldownOptions ??= {};
			optimizeDeps.rolldownOptions.resolve ??= {};
			optimizeDeps.rolldownOptions.resolve.mainFields ??= mainFields;
		} else {
			/* eslint-disable-next-line @typescript-eslint/no-deprecated --
				We only reach this on Vite 6 and 7, where `esbuildOptions` is the live option.
				Vite 8 deprecates it in favour of `rolldownOptions`. */
			optimizeDeps.esbuildOptions ??= {};
			/* eslint-disable-next-line @typescript-eslint/no-deprecated -- as above */
			optimizeDeps.esbuildOptions.mainFields ??= mainFields;
		}
	}
}

export function initRunners(
	resolvedPluginConfig: WorkersResolvedConfig,
	viteDevServer: vite.ViteDevServer,
	miniflare: Miniflare
): Promise<void[]> | undefined {
	const initPromises = [
		...resolvedPluginConfig.environmentNameToWorkerMap,
	].flatMap(([environmentName, worker]) => {
		debuglog("Initializing worker:", worker.config.name);
		const isEntryWorker =
			environmentName === resolvedPluginConfig.entryWorkerEnvironmentName;

		const childEnvironmentNames =
			resolvedPluginConfig.environmentNameToChildEnvironmentNamesMap.get(
				environmentName
			) ?? [];

		const parentInit = (
			viteDevServer.environments[environmentName] as CloudflareDevEnvironment
		).initRunner(miniflare, worker.config, {
			isEntryWorker,
			isParentEnvironment: true,
		});

		const childInits = childEnvironmentNames.map((childEnvironmentName) => {
			debuglog("Initializing child environment:", childEnvironmentName);
			return (
				viteDevServer.environments[
					childEnvironmentName
				] as CloudflareDevEnvironment
			).initRunner(miniflare, worker.config, {
				isEntryWorker: false,
				isParentEnvironment: false,
			});
		});

		return [parentInit, ...childInits];
	});

	return Promise.all(initPromises);
}
