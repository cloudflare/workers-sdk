import assert from "node:assert";
import path from "node:path";
import util from "node:util";
import { maybeStartOrUpdateRemoteProxySession } from "@cloudflare/remote-bindings";
import {
	DEFAULT_COMPAT_DATE,
	formatZodError,
	getCloudflareComplianceRegion,
} from "@cloudflare/workers-utils";
import {
	convertConfigToBindings,
	DEFAULT_MODULE_RULES,
	readConfig,
} from "@cloudflare/workers-utils/config";
import {
	convertV4MiniflareOptions,
	kCurrentWorker,
	Log,
	LogLevel,
	mergeWorkerOptions,
	V4WorkerOptionsSchema,
} from "miniflare";
import { z } from "zod";
import { getRemoteBindingsAuth } from "./auth";
import {
	getCloudflareConfigContainerConfiguration,
	getWranglerContainerConfiguration,
	prepareProjectContainers,
} from "./containers";
import {
	getProjectPath,
	getRelativeProjectConfigPath,
	getRelativeProjectPath,
	getRunnerName,
	WORKER_NAME_PREFIX,
} from "./helpers";
import { createSharedLogger } from "./logger";
import {
	loadNewConfig,
	mergeCloudflareConfigWorker,
	NEW_CONFIG_FILENAME,
} from "./new-config";
import type { LoadedNewConfig } from "./new-config";
import type {
	ContainerDevRuntimeOptions,
	ViteLogger,
} from "@cloudflare/containers-shared";
import type {
	RemoteBindingsLogger,
	RemoteProxySessionData,
} from "@cloudflare/remote-bindings";
import type { Logger } from "@cloudflare/workers-utils";
import type { Config } from "@cloudflare/workers-utils/config";
import type {
	LegacyWorkerOptions,
	RemoteProxyConnectionString,
	V4MiniflareOptions,
	V4ModuleRule,
	WorkerOptions,
} from "miniflare";
import type { TestProject } from "vitest/node";
import type { ZodError } from "zod";

export interface WorkersConfigPluginAPI {
	setMain(newMain?: string): void;
}

const WorkersPoolOptionsSchema = z.object({
	/**
	 * Entrypoint to Worker run in the same isolate/context as tests. This is
	 * required to use `import { exports } from "cloudflare:workers"`, or Durable
	 * Objects without an explicit `scriptName`. Note this goes through Vite
	 * transforms and can be a TypeScript file. Note also
	 * `import module from "<path-to-main>"` inside tests gives exactly the same
	 * `module` instance as is used internally for the `SELF` and Durable Object
	 * bindings.
	 */
	main: z.string().optional(),
	/**
	 * Enables remote bindings to access remote resources configured
	 * with `remote: true` in the wrangler configuration file, or
	 * `dev: { remote: true }` in `cloudflare.config.ts`.
	 */
	remoteBindings: z.boolean().default(true),
	/**
	 * Enables verbose workerd logging. Defaults to `true`.
	 */
	verbose: z.boolean().optional(),
	/**
	 * Additional exports.
	 * A map of module exports to be made available on the `ctx.exports`
	 * that cannot be automatically inferred by analyzing the Worker source code.
	 *
	 * This is useful for exports that are re-exported implicitly, for example
	 * through wildcard (`export * from "..."`) re-exports from virtual modules.
	 */
	additionalExports: z
		.record(
			z.string(),
			z.union([
				z.literal("WorkerEntrypoint"),
				z.literal("DurableObject"),
				z.literal("WorkflowEntrypoint"),
			])
		)
		.default({}),
	miniflare: z
		.looseObject({
			workers: z.array(z.looseObject({})).optional(),
		})
		.optional(),
	wrangler: z
		.object({
			configPath: z.string().optional(),
			environment: z.string().optional(),
		})
		.optional(),
	/**
	 * Load the Worker's configuration from a `cloudflare.config.ts` file
	 * instead of a Wrangler configuration file. Cannot be combined with
	 * `wrangler`. `miniflare` options are merged over the config's Worker.
	 *
	 * Pass `true` to load `cloudflare.config.ts` from the project root, or a
	 * path to the file, resolved relative to the project root.
	 *
	 * Config functions are called with `ctx.mode` set to Vite's mode, which
	 * defaults to `"test"` and can be overridden with `--mode`.
	 */
	config: z.union([z.boolean(), z.string().min(1)]).optional(),
	/**
	 * Whether to run the Worker's Containers locally. Defaults to `true`. Set
	 * to `false` to run tests without Docker, skipping image builds and pulls.
	 * This leaves `ctx.container` `undefined` in Durable Objects, so code that
	 * uses it will fail. Requires `config`; with a Wrangler configuration file,
	 * set `dev.enable_containers` instead.
	 */
	containers: z.boolean().optional(),
});

type CompatibleWorkerOptions = LegacyWorkerOptions & {
	/** @deprecated Use `cacheAPI` instead. */
	cache?: LegacyWorkerOptions["cacheAPI"];
};

export type SourcelessWorkerOptions = Omit<
	CompatibleWorkerOptions,
	"script" | "scriptPath" | "modules" | "modulesRoot"
> & {
	// `modulesRules` is not included in all members of the `SourceOptions` type
	// from which `WorkerOptions` is derived. Therefore, we manually include it.
	modulesRules?: V4ModuleRule[];
};

export type WorkersPoolOptions = z.input<typeof WorkersPoolOptionsSchema> & {
	miniflare?: SourcelessWorkerOptions & {
		workers?: CompatibleWorkerOptions[];
	};
};

export type WorkersPoolOptionsWithDefines = WorkersPoolOptions & {
	defines?: Record<string, string>;
	moduleRules?: V4ModuleRule[];
	/** Container engine prepared from the resolved Worker configuration. */
	containerEngine?: V4MiniflareOptions["containerEngine"];
	/**
	 * Details of the configuration file these options were resolved from. Set
	 * while parsing; not a user-facing option. Undefined when the project
	 * configures the Worker entirely through `miniflare` options.
	 */
	resolvedConfig?: {
		/** Absolute path of the configuration file. */
		path: string;
		/**
		 * Whether that file is a `cloudflare.config.ts` rather than a Wrangler
		 * configuration file. Determines how config fields are named in errors.
		 */
		newConfig: boolean;
		/**
		 * The Worker name declared in the configuration file, before any
		 * environment name is appended. Self-referential service and tail
		 * bindings are written against this name.
		 */
		workerName: string | undefined;
		/**
		 * The effective Worker name after selecting a Wrangler environment.
		 * Durable Object and Workflow script names target this name without
		 * environment rewriting.
		 */
		effectiveWorkerName: string | undefined;
	};
	/**
	 * The Worker under test, then the auxiliary Workers, resolved from the
	 * configuration file and `miniflare` options in Miniflare's native shape.
	 * Set while parsing; not a user-facing option.
	 */
	projectWorkers?: ProjectWorkers;
};

function normalizeMiniflareWorkerOptions(value: Record<string, unknown>): void {
	if (value.cacheAPI === undefined) {
		value.cacheAPI = value.cache;
	}
	delete value.cache;
}

function getRootPath(value: Record<string, unknown>): string {
	return typeof value.rootPath === "string" ? value.rootPath : "";
}

function prefixZodIssuePaths(
	error: ZodError,
	zodPath: (string | number)[]
): void {
	for (const issue of error.issues) {
		(issue as { path: (string | number)[] }).path = [
			...zodPath,
			...(issue.path as (string | number)[]),
		];
	}
}

function isZodErrorLike(value: unknown): value is ZodError {
	return (
		typeof value === "object" &&
		value !== null &&
		"issues" in value &&
		Array.isArray(value.issues)
	);
}

type ZodErrorRef = { value?: ZodError };
function coalesceZodErrors(ref: ZodErrorRef, thrown: unknown) {
	if (!isZodErrorLike(thrown)) {
		throw thrown;
	}
	if (ref.value === undefined) {
		ref.value = thrown;
	} else {
		ref.value.issues.push(...thrown.issues);
	}
}

function parseWorkerOptions(
	rootPath: string,
	value: Record<string, unknown>,
	withoutScript: boolean,
	zodPath: (string | number)[],
	developmentLogger: Logger
): LegacyWorkerOptions {
	if (Object.hasOwn(value, "cache")) {
		(developmentLogger.once ?? developmentLogger).warn(
			`\`${zodPath.join(".")}.cache\` is deprecated. Use \`cacheAPI\` instead.`
		);
	}
	normalizeMiniflareWorkerOptions(value);

	// If this worker shouldn't have a configurable script, remove all script data
	// and replace it with an empty `script` that will pass validation
	if (withoutScript) {
		value["script"] = "";
		delete value["scriptPath"];
		delete value["modules"];
		delete value["modulesRoot"];
	}

	let result: LegacyWorkerOptions;
	try {
		result = V4WorkerOptionsSchema.parse(value) as LegacyWorkerOptions;
	} catch (e) {
		if (isZodErrorLike(e)) {
			prefixZodIssuePaths(e, zodPath);
		}
		throw e;
	}
	if (result.rootPath === undefined) {
		result.rootPath = rootPath;
	}

	// Remove the placeholder script added if any
	if (withoutScript) {
		delete value["script"];
	}
	return result;
}

const log = new Log(LogLevel.WARN, { prefix: "vpw" });
const debug = util.debuglog("vitest-plugin");

const containerLogger: ViteLogger = {
	info(message) {
		log.info(message);
	},
	warn(message) {
		log.warn(message);
	},
	error(message) {
		log.logWithLevel(LogLevel.ERROR, message);
	},
};

const remoteBindingsLogger: RemoteBindingsLogger = {
	loggerLevel: "log",
	debug: console.debug,
	log: console.log,
	info: console.info,
	warn: console.warn,
	error: console.error,
	console(method, ...args) {
		const consoleMethod = console[method];
		if (typeof consoleMethod === "function") {
			Reflect.apply(consoleMethod, console, args);
		}
	},
};

// function warnDeprecatedModuleRules(): void {
// 	log.warn(
// 		"`cloudflareTest({ miniflare: { modulesRules } })` is deprecated and will be removed in a future version. Prefer Vite import query suffixes such as `?raw` where possible."
// 	);
// }

function filterTails(
	tails: WorkerOptions["config"]["tailConsumers"],
	auxiliaryWorkers: WorkerOptions[]
) {
	// Only connect the tail consumers that represent Workers that are defined in the Vitest config. Warn that a tail will be omitted otherwise
	// This _differs from service bindings_ because tail consumers are "optional" in a sense, and shouldn't affect the runtime behaviour of a Worker
	const seen = new Set<string>();
	return tails?.filter((tail) => {
		// The configuration file and `miniflare` options may name the same tail consumer
		const key = JSON.stringify([tail.worker, tail.entrypoint, tail.props]);
		if (seen.has(key)) {
			return false;
		}
		seen.add(key);

		const found = auxiliaryWorkers.some(
			(auxiliaryWorker) => auxiliaryWorker.config.name === tail.worker
		);

		if (!found) {
			log.warn(
				`Tail consumer "${tail.worker}" was not found in \`miniflare.workers\`. Make sure you add it if you'd like to simulate receiving tail events locally.`
			);
		}

		return found;
	});
}

/** Map that maps worker configPaths to their existing remote proxy session data (if any) */
export const remoteProxySessionsDataMap = new Map<
	string,
	RemoteProxySessionData | null
>();

/**
 * Disposes every remote proxy session and clears the map.
 *
 * Sessions are shared across pool workers by config path and
 * consecutive workers overlap, so this is only safe to call once the last
 * pool worker has stopped — calling it earlier would dispose sessions that
 * later workers still depend on.
 */
export async function disposeAllRemoteProxySessions(): Promise<void> {
	const sessions = [...remoteProxySessionsDataMap.values()];
	remoteProxySessionsDataMap.clear();
	await Promise.all(sessions.map((data) => data?.session.dispose()));
}

/**
 * Normalise the `config` option into its resolved form.
 *
 * @param option The user-provided option value.
 * @returns The resolved options, or `undefined` when `cloudflare.config.ts`
 * shouldn't be loaded.
 */
function normalizeNewConfigOption(
	option: boolean | string | undefined
): { configPath: string } | undefined {
	if (option === undefined || option === false) {
		return undefined;
	}
	if (option === true) {
		return { configPath: NEW_CONFIG_FILENAME };
	}
	return { configPath: option };
}

export type ProjectWorkers = [
	runnerWorker: WorkerOptions,
	...auxiliaryWorkers: WorkerOptions[],
];

/**
 * Converts the Worker under test and any auxiliary Workers, configured with
 * `wrangler` or `miniflare` options in Miniflare's V4 shape, to its native
 * shape.
 *
 * @param project The Vitest project.
 * @param options The project's parsed pool options.
 * @param workerName The name to convert the Worker under test with. Bindings
 * that name it are converted as bindings to itself.
 * @param configCompatibilityDate The compatibility date in `cloudflare.config.ts`, if any.
 * @returns The Worker under test, followed by the auxiliary Workers.
 */
function convertUserWorkers(
	project: TestProject,
	options: WorkersPoolOptionsWithDefines,
	workerName: string,
	configCompatibilityDate: string | undefined
): ProjectWorkers {
	const { workers = [], ...worker } = options.miniflare ?? {};

	for (const [i, auxiliaryWorker] of workers.entries()) {
		const name: unknown = (auxiliaryWorker as { name?: unknown }).name;
		// Make sure the worker has a non-empty name...
		if (typeof name !== "string" || name === "") {
			throw new Error(
				`In project ${getRelativeProjectPath(
					project
				)}, \`miniflare.workers[${i}].name\` must be non-empty`
			);
		}
		// ...that doesn't start with our reserved prefix
		if (name.startsWith(WORKER_NAME_PREFIX)) {
			throw new Error(
				`In project ${getRelativeProjectPath(
					project
				)}, \`miniflare.workers[${i}].name\` must not start with "${WORKER_NAME_PREFIX}", got ${name}`
			);
		}
	}

	// `miniflare` options override the compatibility date in `cloudflare.config.ts`
	let compatibilityDate = worker.compatibilityDate ?? configCompatibilityDate;
	if (compatibilityDate === undefined) {
		// No compatibility date was provided, so use the default
		compatibilityDate = DEFAULT_COMPAT_DATE;
		debug(
			"No compatibility date was provided for project %s, defaulting to %s.",
			getRelativeProjectPath(project),
			compatibilityDate
		);
	}

	let converted: WorkerOptions[];
	try {
		// Miniflare validates the auxiliary Workers' options
		({ workers: converted = [] } = convertV4MiniflareOptions({
			workers: [
				// Conversion requires a source, so give the Worker under test an empty
				// one. The runner's own modules replace it.
				{
					...worker,
					name: workerName,
					compatibilityDate,
					script: "",
					modules: true,
				} as LegacyWorkerOptions,
				...(workers as LegacyWorkerOptions[]),
			],
		}));
	} catch (e) {
		// Options from a configuration file can fail here too, so don't let
		// `parseProjectOptions()` report this as an error in the pool's options
		throw isZodErrorLike(e) ? new Error(formatZodError(e), { cause: e }) : e;
	}
	const [userWorker, ...auxiliaryWorkers] = converted;
	assert(userWorker !== undefined);
	return [userWorker, ...auxiliaryWorkers];
}

/**
 * Points the bindings of the Worker under test that target the Worker itself at
 * the runner, which is renamed. Service bindings use `kCurrentWorker`, which
 * resolves relative to the calling Worker.
 *
 * @param worker The Worker under test.
 * @param configWorkerName The Worker's top-level name in its configuration
 *   file, if it has one.
 * @param effectiveWorkerName The Worker's name with its Wrangler environment
 *   applied.
 * @param runnerName Name of the runner Worker.
 */
function pointSelfBindingsAtRunner(
	worker: WorkerOptions,
	configWorkerName: string | undefined,
	effectiveWorkerName: string,
	runnerName: string
): void {
	const env = worker.config.env ?? {};
	for (const [name, binding] of Object.entries(env)) {
		if (binding.type === "worker" && binding.worker === configWorkerName) {
			env[name] = { ...binding, worker: kCurrentWorker };
		} else if (
			// Durable Objects and Workflows target the effective name, so a binding
			// to the base Worker from a named environment stays external
			(binding.type === "durable-object" || binding.type === "workflow") &&
			binding.worker === effectiveWorkerName
		) {
			env[name] = { ...binding, worker: runnerName };
		}
	}
}

/**
 * Points an auxiliary Worker's streaming tail consumers that target the Worker
 * under test's configured name at the runner, which is renamed.
 *
 * @param worker An auxiliary Worker.
 * @param configWorkerName The Worker under test's name in its configuration file.
 * @param runnerName Name of the runner Worker.
 */
function pointStreamingTailsAtRunner(
	worker: WorkerOptions,
	configWorkerName: string,
	runnerName: string
): void {
	const experimental = worker.config.experimental;
	if (experimental?.streamingTailConsumers === undefined) {
		return;
	}
	experimental.streamingTailConsumers = experimental.streamingTailConsumers.map(
		(tail) =>
			tail.worker === configWorkerName ? { ...tail, worker: runnerName } : tail
	);
}

/**
 * Resolves the Worker under test and the auxiliary Workers in Miniflare's
 * native shape, from `miniflare` options and the project's configuration file.
 * The Worker under test takes the runner's name, and references to its
 * configured name are pointed at the runner.
 *
 * @param project The Vitest project.
 * @param options The project's parsed pool options.
 * @param cloudflareConfig The `cloudflare.config.ts` loaded for `config`, if any.
 * @param remoteProxyConnectionString The config's remote proxy session, if any.
 * @param containerRuntimeOptions The runtime options of the config's
 *   Container-backed Durable Object classes, if any.
 * @returns The Worker under test, followed by the auxiliary Workers.
 */
function resolveProjectWorkers(
	project: TestProject,
	options: WorkersPoolOptionsWithDefines,
	cloudflareConfig: LoadedNewConfig | undefined,
	remoteProxyConnectionString: RemoteProxyConnectionString | undefined,
	containerRuntimeOptions: Map<string, ContainerDevRuntimeOptions> | undefined
): ProjectWorkers {
	const runnerName = getRunnerName(project);
	const configWorkerName = options.resolvedConfig?.workerName;
	const effectiveWorkerName = options.resolvedConfig?.effectiveWorkerName;
	const [convertedWorker, ...auxiliaryWorkers] = convertUserWorkers(
		project,
		options,
		effectiveWorkerName || runnerName,
		cloudflareConfig?.worker.compatibilityDate
	);
	const worker =
		cloudflareConfig === undefined
			? convertedWorker
			: mergeCloudflareConfigWorker(convertedWorker, cloudflareConfig, {
					remoteBindings: options.remoteBindings,
					remoteProxyConnectionString,
					containerRuntimeOptions,
					enableContainers: options.containers,
				});

	worker.config.tailConsumers = filterTails(
		worker.config.tailConsumers,
		auxiliaryWorkers
	);
	if (worker.config.experimental !== undefined) {
		worker.config.experimental.streamingTailConsumers = filterTails(
			worker.config.experimental.streamingTailConsumers,
			auxiliaryWorkers
		);
	}

	// The runner replaces the Worker under test, so it takes the runner's name
	worker.config.name = runnerName;
	// A Wrangler environment can name the Worker when the top level doesn't
	if (effectiveWorkerName) {
		pointSelfBindingsAtRunner(
			worker,
			configWorkerName,
			effectiveWorkerName,
			runnerName
		);
	}
	if (configWorkerName) {
		for (const auxiliaryWorker of auxiliaryWorkers) {
			pointStreamingTailsAtRunner(
				auxiliaryWorker,
				configWorkerName,
				runnerName
			);
		}
	}

	return [worker, ...auxiliaryWorkers];
}

async function parseCustomPoolOptions(
	project: TestProject,
	rootPath: string,
	value: unknown,
	mode: string,
	envDir: string | false,
	developmentLogger: Logger
): Promise<WorkersPoolOptionsWithDefines> {
	// The schema strips unknown options, so `experimental.newConfig` would
	// otherwise be ignored silently
	if (
		(value as { experimental?: { newConfig?: unknown } } | undefined)
			?.experimental?.newConfig !== undefined
	) {
		throw new TypeError(
			'`experimental.newConfig` is now the `config` option. Replace `experimental: { newConfig: ... }` with `config: true`, or `config: "<path>"` for a custom path.'
		);
	}

	// Try to parse pool specific options
	const options = WorkersPoolOptionsSchema.parse(
		value
	) as WorkersPoolOptionsWithDefines;
	const logger = developmentLogger.once ?? developmentLogger;
	for (const option of Object.keys(value as object)) {
		if (Object.hasOwn(WorkersPoolOptionsSchema.shape, option)) {
			continue;
		}
		if (option === "isolatedStorage" || option === "singleWorker") {
			const guidance =
				option === "isolatedStorage"
					? "Remove it. Storage isolation follows Vitest's per-file isolation settings."
					: "Remove it. Set Vitest's `maxWorkers` to 1 if you need to run one worker at a time.";
			logger.warn(
				`cloudflareTest() ignores the removed \`${option}\` option. ${guidance}`
			);
		} else if (
			option !== "poolOptions" ||
			!warnLegacyPoolOptions(value, logger)
		) {
			logger.warn(
				`cloudflareTest() ignores the unknown option ${JSON.stringify(option)}. Check its spelling or remove it.`
			);
		}
	}
	options.miniflare ??= {};
	const miniflareModuleRules = options.miniflare.modulesRules;

	// Try to parse runner worker options, coalescing all errors
	const errorRef: ZodErrorRef = {};
	const workers = options.miniflare?.workers;
	const rootPathOption = getRootPath(options.miniflare);
	rootPath = path.resolve(rootPath, rootPathOption);
	try {
		options.miniflare = parseWorkerOptions(
			rootPath,
			options.miniflare,
			/* withoutScript */ true, // (script provided by runner)
			["miniflare"],
			developmentLogger
		);
	} catch (e) {
		coalesceZodErrors(errorRef, e);
	}
	options.miniflare.rootPath = rootPath;

	options.miniflare.workers = [];
	// Try to parse auxiliary worker options
	if (workers !== undefined) {
		options.miniflare.workers = workers.map((worker, i) => {
			try {
				const workerRootPathOption = getRootPath(worker);
				const workerRootPath = path.resolve(rootPath, workerRootPathOption);
				const parsed = parseWorkerOptions(
					workerRootPath,
					worker,
					/* withoutScript */ false,
					["miniflare", "workers", i],
					developmentLogger
				);
				parsed.rootPath = workerRootPath;
				return parsed;
			} catch (e) {
				coalesceZodErrors(errorRef, e);
				return { script: "" }; // (ignored as we'll be throwing)
			}
		});
	}

	if (errorRef.value !== undefined) {
		throw errorRef.value;
	}
	options.moduleRules = miniflareModuleRules;
	delete options.miniflare.modulesRules;

	// Try to parse the project's configuration file, whichever format it uses
	const newConfig = normalizeNewConfigOption(options.config);

	if (newConfig !== undefined && options.wrangler !== undefined) {
		throw new TypeError(
			"`wrangler` can't be used with `config`. Set `config` to use `cloudflare.config.ts`, or `wrangler` to use a Wrangler configuration file."
		);
	}

	if (options.containers !== undefined && newConfig === undefined) {
		throw new TypeError(
			"`containers` can only be used with `config`. To turn off local Containers with a Wrangler configuration file, set `dev.enable_containers` to `false` in it."
		);
	}

	let configPath: string | undefined;
	let config: Config | undefined;
	// Wrangler environments have no `cloudflare.config.ts` equivalent yet
	let environment: string | undefined;
	let cloudflareConfig: LoadedNewConfig | undefined;
	let remoteProxyConnectionString: RemoteProxyConnectionString | undefined;
	let containerRuntimeOptions:
		| Map<string, ContainerDevRuntimeOptions>
		| undefined;

	if (newConfig !== undefined) {
		configPath = path.resolve(rootPath, newConfig.configPath);
		cloudflareConfig = await loadNewConfig(configPath, mode, envDir);
		const { worker, settings } = cloudflareConfig;
		options.resolvedConfig = {
			path: configPath,
			newConfig: true,
			workerName: worker.name,
			effectiveWorkerName: worker.name,
		};
		const containerEnvironment = await prepareProjectContainers(
			project,
			options.containers === false
				? undefined
				: getCloudflareConfigContainerConfiguration(
						cloudflareConfig,
						configPath
					),
			containerLogger
		);
		options.containerEngine = containerEnvironment?.containerEngine;
		containerRuntimeOptions = containerEnvironment?.containerRuntimeOptions;

		const preExistingRemoteProxySessionData =
			remoteProxySessionsDataMap.get(configPath);
		const remoteProxySessionData = options.remoteBindings
			? await maybeStartOrUpdateRemoteProxySession(
					{
						name: worker.name,
						target: "cf",
						env: worker.env,
						// `CLOUDFLARE_COMPLIANCE_REGION` takes precedence over it, as in cf
						complianceRegion: settings.complianceRegion,
					},
					preExistingRemoteProxySessionData ?? null,
					// `cloudflare.config.ts` belongs to cf, so use cf's credentials
					getRemoteBindingsAuth({
						target: "cf",
						profileDir: path.dirname(configPath),
						accountId: settings.accountId,
						logger: remoteBindingsLogger,
					}),
					{ cliDisplayName: "cf", logger: remoteBindingsLogger }
				)
			: null;
		if (remoteProxySessionData) {
			remoteProxySessionsDataMap.set(configPath, remoteProxySessionData);
		}
		remoteProxyConnectionString =
			remoteProxySessionData?.session?.remoteProxyConnectionString;

		// If `main` wasn't explicitly configured, fall back to the config's entrypoint
		if (worker.entrypoint !== undefined) {
			options.main ??= path.resolve(
				path.dirname(configPath),
				worker.entrypoint
			);
		}

		// `cloudflare.config.ts` has no module rules, so `miniflare` rules come
		// before the defaults, where a Wrangler config's rules go. After them, a
		// rule for a type the defaults cover would be ignored.
		options.moduleRules = [
			...(options.moduleRules ?? []),
			...DEFAULT_MODULE_RULES.map((rule) => ({
				type: rule.type,
				include: rule.globs,
				fallthrough: rule.fallthrough,
			})),
		];
	} else if (options.wrangler?.configPath !== undefined) {
		configPath = path.resolve(rootPath, options.wrangler.configPath);
		// Make sure future accesses to `configPath` see a fully-resolved path
		// (e.g. for getting accurate relative paths in error messages)
		options.wrangler.configPath = configPath;
		environment = options.wrangler.environment;

		// Parse the config once so we can pass the parsed config straight into
		// `getMiniflareWorkerOptions` without re-parsing it.
		config = readConfig(
			{ config: configPath, env: environment },
			{ logger: developmentLogger.once ?? developmentLogger }
		);
	}

	if (configPath !== undefined && config !== undefined) {
		options.resolvedConfig = {
			path: configPath,
			newConfig: false,
			workerName: config.topLevelName,
			effectiveWorkerName: config.name,
		};
		const containerEnvironment = await prepareProjectContainers(
			project,
			getWranglerContainerConfiguration(config, configPath),
			containerLogger
		);
		options.containerEngine = containerEnvironment?.containerEngine;

		const preExistingRemoteProxySessionData =
			remoteProxySessionsDataMap.get(configPath);

		const remoteProxySessionData = options.remoteBindings
			? await maybeStartOrUpdateRemoteProxySession(
					{
						name: config.name ?? "worker",
						bindings: convertConfigToBindings(config, { usePreviewIds: true }),
						complianceRegion: getCloudflareComplianceRegion(config),
					},
					preExistingRemoteProxySessionData ?? null,
					getRemoteBindingsAuth({
						target: "wrangler",
						profileDir: path.dirname(configPath),
						accountId: config.account_id,
						logger: remoteBindingsLogger,
					}),
					{ cliDisplayName: "Wrangler", logger: remoteBindingsLogger }
				)
			: null;

		if (remoteProxySessionData) {
			remoteProxySessionsDataMap.set(configPath, remoteProxySessionData);
		}

		const { getMiniflareWorkerOptions } =
			await import("@cloudflare/dev-helpers/miniflare-options");
		const { workerOptions, externalWorkers, define, main } =
			getMiniflareWorkerOptions(config, environment, {
				logger: developmentLogger,
				overrides: {
					assets: options.miniflare.assets,
				},
				containerBuildId: containerEnvironment?.containerBuildId,
				remoteProxyConnectionString:
					remoteProxySessionData?.session?.remoteProxyConnectionString,
			});

		// If `main` wasn't explicitly configured, fall back to the config's entrypoint
		options.main ??= main;

		options.miniflare.workers = [
			...options.miniflare.workers,
			...externalWorkers,
		];
		const {
			modulesRules: wranglerModuleRules,
			...workerOptionsWithoutModuleRules
		} = workerOptions;
		const mergedModuleRules = mergeWorkerOptions(
			{
				...(wranglerModuleRules === undefined
					? {}
					: { modulesRules: wranglerModuleRules }),
			} as SourcelessWorkerOptions,
			{
				...(options.moduleRules === undefined
					? {}
					: { modulesRules: options.moduleRules }),
			} as SourcelessWorkerOptions
		) as SourcelessWorkerOptions;
		options.moduleRules = mergedModuleRules.modulesRules;

		// Merge generated Miniflare options from the config with specified overrides
		options.miniflare = mergeWorkerOptions(
			workerOptionsWithoutModuleRules,
			options.miniflare as SourcelessWorkerOptions
		);

		// Record any `define`s from the config
		options.defines = define;
	}

	// Some assets plumbing that should be hidden from the end user
	if (options.miniflare?.assets) {
		options.miniflare.assets.routerConfig ??= {};
		options.miniflare.assets.routerConfig.has_user_worker = Boolean(
			options.main
		);
	}

	options.projectWorkers = resolveProjectWorkers(
		project,
		options,
		cloudflareConfig,
		remoteProxyConnectionString,
		containerRuntimeOptions
	);

	return options;
}

/** Warns when Vitest config still uses the old Workers pool option wrapper. */
export function warnLegacyPoolOptions(
	value: unknown,
	logger: Pick<Logger, "warn"> = log
): boolean {
	const poolOptions = (value as { poolOptions?: unknown } | undefined)
		?.poolOptions;
	if (
		poolOptions !== null &&
		typeof poolOptions === "object" &&
		Object.hasOwn(poolOptions, "workers")
	) {
		logger.warn(
			"The Workers Vitest plugin ignores `poolOptions.workers`. Remove the wrapper and pass Workers options directly to `cloudflareTest({ ... })`."
		);
		return true;
	}
	return false;
}

export async function parseProjectOptions(
	project: TestProject,
	poolOptions: unknown,
	developmentLogger: Logger = createSharedLogger(log)
): Promise<WorkersPoolOptionsWithDefines> {
	// Make sure the user hasn't specified a custom environment. This was how
	// users enabled Miniflare 2's Vitest environment, so it's likely users will
	// hit this case.
	const environment = project.config.environment;
	if (environment !== undefined && environment !== "node") {
		const quotedEnvironment = JSON.stringify(environment);

		let migrationGuide = ".";
		if (environment === "miniflare") {
			migrationGuide =
				", and refer to the migration guide if upgrading from `vitest-environment-miniflare`:\nhttps://developers.cloudflare.com/workers/testing/vitest-integration/get-started/migrate-from-miniflare-2/";
		}

		const relativePath = getRelativeProjectPath(project);
		const message = [
			`Unexpected custom \`environment\` ${quotedEnvironment} in project ${relativePath}.`,
			"The Workers pool always runs your tests inside of an environment providing Workers runtime APIs.",
			`Please remove the \`environment\` configuration${migrationGuide}`,
		].join("\n");
		throw new TypeError(message);
	}

	const projectPath = getProjectPath(project);

	try {
		return await parseCustomPoolOptions(
			project,
			projectPath,
			poolOptions,
			// Vitest is Vite, so `cloudflare.config.ts` functions see the same mode
			// Vite would give them. Defaults to `"test"`, overridable with `--mode`.
			project.vite.config.mode,
			// Local secrets come from Vite's `envDir`, as in `@cloudflare/vite-plugin`
			project.vite.config.envDir,
			developmentLogger
		);
	} catch (e) {
		if (!isZodErrorLike(e)) {
			throw e;
		}
		let formatted: string;
		try {
			formatted = formatZodError(e);
		} catch {
			throw e;
		}
		const relativePath = getRelativeProjectConfigPath(project);
		throw new TypeError(
			`Unexpected options in project ${relativePath}:\n${formatted}`
		);
	}
}
