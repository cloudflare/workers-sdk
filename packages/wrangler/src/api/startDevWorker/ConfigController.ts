import assert from "node:assert";
import path from "node:path";
import {
	createContainerDevPlan,
	resolveDockerHost,
} from "@cloudflare/containers-shared";
import {
	DEFAULT_COMPAT_DATE,
	getDisableConfigWatching,
	getDockerPath,
	UserError,
} from "@cloudflare/workers-utils";
import { resolveCfComplianceRegion } from "@cloudflare/workers-utils/compliance";
import {
	configFileName,
	extractBindingsOfType,
	formatConfigSnippet,
} from "@cloudflare/workers-utils/config";
import { watch } from "chokidar";
import { getWorkerRegistry, resolveDevRegistryPath } from "miniflare";
import { getAssetsOptions, validateAssetsArgsAndConfig } from "../../assets";
import { fillOpenAPIConfiguration } from "../../cloudchamber/common";
import { readConfig, readNewConfig } from "../../config";
import { containersScope } from "../../containers";
import { getNormalizedContainerOptions } from "../../containers/config";
import { getEntry } from "../../deployment-bundle/entry";
import { validateNodeCompatMode } from "../../deployment-bundle/node-compat";
import { getBindings, getHostAndRoutes, getInferredHost } from "../../dev";
import { getDurableObjectClassNameToUseSQLiteMap } from "../../dev/class-names-sqlite";
import { getLocalPersistencePath } from "../../dev/get-local-persistence-path";
import { getFlag } from "../../experimental-flags";
import { logger, runWithLogLevel } from "../../logger";
import { checkTypesDiff } from "../../type-generation/helpers";
import { regenerateNewConfigTypes } from "../../type-generation/new-config";
import {
	isCfAuthActive,
	loginOrRefreshIfRequired,
	requireApiToken,
	requireAuth,
} from "../../user";
import {
	DEFAULT_INSPECTOR_PORT,
	DEFAULT_LOCAL_PORT,
} from "../../utils/constants";
import { getRules } from "../../utils/getRules";
import { getScriptName } from "../../utils/getScriptName";
import { memoizeGetPort } from "../../utils/memoizeGetPort";
import { printBindings } from "../../utils/print-bindings";
import { getZoneIdForPreview } from "../../zones";
import { Controller } from "./BaseController";
import { castErrorCause } from "./events";
import { unwrapHook } from "./utils";
import type { NewConfig, ReadConfigCommandArgs } from "../../config";
import type { DevRegistryUpdateEvent } from "./events";
import type {
	StartDevWorkerInput,
	StartDevWorkerOptions,
	Trigger,
	WranglerStartDevWorkerInput,
} from "./types";
import type { LoginOrRefreshFailureReason } from "@cloudflare/workers-auth";
import type { CfUnsafe } from "@cloudflare/workers-utils";
import type { Config } from "@cloudflare/workers-utils/config";
import type { WorkerRegistry } from "miniflare";

const getInspectorPort = memoizeGetPort(DEFAULT_INSPECTOR_PORT, "127.0.0.1");
const getLocalPort = memoizeGetPort(DEFAULT_LOCAL_PORT, "localhost");

async function resolveInspectorConfig(
	config: Config,
	input: WranglerStartDevWorkerInput
): Promise<StartDevWorkerOptions["dev"]["inspector"]> {
	if (input.dev?.inspector === false) {
		return false;
	}
	const hostname =
		input.dev?.inspector?.hostname ?? config.dev.inspector_ip ?? "127.0.0.1";
	const port =
		input.dev?.inspector?.port ??
		config.dev.inspector_port ??
		(await getInspectorPort(hostname));
	return {
		hostname,
		port,
	};
}

async function resolveDevConfig(
	config: Config,
	input: WranglerStartDevWorkerInput
): Promise<StartDevWorkerOptions["dev"]> {
	const auth = async () => {
		if (input.dev?.remote) {
			const result = await loginOrRefreshIfRequired(config);
			if (!result.loggedIn) {
				const errorMessage = getLoginOrRefreshFailureErrorMessage(
					input.dev.remote,
					result.reason
				);
				throw new UserError(errorMessage, {
					telemetryMessage: "api dev remote login required",
					...(result.reason === "token-refresh-unreachable" && result.error
						? { cause: result.error }
						: {}),
				});
			}
		}

		if (input.dev?.auth) {
			return unwrapHook(input.dev.auth, config);
		}

		return {
			accountId: await requireAuth(config),
			apiToken: requireApiToken(),
		};
	};

	const localPersistencePath = getLocalPersistencePath(
		input.dev?.persist,
		config
	);

	const { host, routes } = await getHostAndRoutes(
		{
			host: input.dev?.origin?.hostname,
			routes: input.triggers?.filter(
				(t): t is Extract<Trigger, { type: "route" }> => t.type === "route"
			),
			assets: input?.assets,
		},
		config
	);

	// TODO: Remove this hack once the React flow is removed
	// This function throws if the zone ID can't be found given the provided host and routes
	// However, it's called as part of initialising a preview session, which is nested deep within
	// React/Ink and useEffect()s in `--no-x-dev-env` mode which swallow the error and turn it into a logged warning.
	// Because it's a non-recoverable user error, we want it to exit the Wrangler process early to allow the user to fix it.
	// Calling it here forces the error to be thrown where it will correctly exit the Wrangler process.
	if (input.dev?.remote) {
		const { accountId } = await auth();
		assert(accountId, "Account ID must be provided for remote dev");
		await getZoneIdForPreview(config, { host, routes, accountId });
	}

	const initialIp = input.dev?.server?.hostname ?? config.dev.ip;

	const initialIpListenCheck = initialIp === "*" ? "0.0.0.0" : initialIp;

	const useContainers =
		config.dev.enable_containers && config.containers?.length;

	return {
		auth,
		remote: input.dev?.remote,
		server: {
			hostname: input.dev?.server?.hostname || config.dev.ip,
			port:
				input.dev?.server?.port ??
				config.dev.port ??
				(await getLocalPort(initialIpListenCheck)),
			secure:
				input.dev?.server?.secure ?? config.dev.local_protocol === "https",
			httpsKeyPath: input.dev?.server?.httpsKeyPath,
			httpsCertPath: input.dev?.server?.httpsCertPath,
		},
		inspector: await resolveInspectorConfig(config, input),
		origin: {
			secure:
				input.dev?.origin?.secure ?? config.dev.upstream_protocol === "https",
			// Full and minimal remote preview sessions use the origin hostname
			// as their host, so both ignore the local-mode opt-out.
			hostname:
				host ??
				((input.dev?.inferOriginFromRoutes ?? true) ||
				input.dev?.remote === true ||
				input.dev?.remote === "minimal"
					? getInferredHost(routes, config.configPath)
					: undefined),
		},
		watch: input.dev?.watch,
		liveReload: input.dev?.liveReload || false,
		testScheduled: input.dev?.testScheduled,
		outboundService: input.dev?.outboundService,
		structuredLogsHandler: input.dev?.structuredLogsHandler,
		// absolute resolved path
		persist: localPersistencePath,
		registry: input.dev?.registry,
		multiworkerPrimary: input.dev?.multiworkerPrimary,
		inferOriginFromRoutes: input.dev?.inferOriginFromRoutes ?? true,
		routeRequestsByRoutes: input.dev?.routeRequestsByRoutes ?? false,
		enableContainers:
			input.dev?.enableContainers ?? config.dev.enable_containers,
		dockerPath: input.dev?.dockerPath ?? getDockerPath(),
		containerEngine: useContainers
			? (input.dev?.containerEngine ??
				config.dev.container_engine ??
				resolveDockerHost(input.dev?.dockerPath ?? getDockerPath()))
			: undefined,
		containerBuildId: input.dev?.containerBuildId,
		generateTypes: input.dev?.generateTypes ?? config.dev.generate_types,
		tunnel: input.dev?.tunnel,
	} satisfies StartDevWorkerOptions["dev"];
}

/**
 * Maps a {@link LoginOrRefreshFailureReason} to a user-facing error message
 * with actionable remediation steps (e.g. re-running `wrangler login`,
 * setting `CLOUDFLARE_API_TOKEN`, or falling back to local dev).
 *
 * @param remoteMode - The remote dev mode that was requested. When
 *   `"minimal"` (remote-bindings mode), the suggestion to fall back to
 *   `--local` dev is omitted because local dev is not a useful alternative.
 * @param failureReason - The specific {@link LoginOrRefreshFailureReason}
 *   that describes why login or token refresh could not succeed.
 * @returns A formatted error message string prefixed with a generic failure
 *   summary, followed by reason-specific guidance and a `wrangler whoami` tip.
 */
function getLoginOrRefreshFailureErrorMessage(
	remoteMode: boolean | "minimal",
	failureReason: LoginOrRefreshFailureReason
) {
	const errorMessagePrefix = "Could not start remote dev session.";
	const localFallback =
		remoteMode === "minimal"
			? "" // Remote bindings mode — local dev is not a useful fallback
			: "\n - Or use `wrangler dev --local` to develop locally (remote resources like KV, D1, etc. will use local simulators instead).";
	const whoamiTip =
		"\n\nYou can run `wrangler whoami` to check your current authentication status.";
	const errorMessageBodies = {
		"no-credentials-non-interactive":
			" No credentials found, and the environment is non-interactive so browser login cannot be started.\n" +
			"Either:\n" +
			" - Set a CLOUDFLARE_API_TOKEN environment variable\n" +
			` - Run \`wrangler login\` in an interactive terminal first${localFallback}${whoamiTip}`,
		"no-credentials-login-failed":
			" No credentials found and the login attempt was unsuccessful.\n" +
			"Either:\n" +
			` - Run \`wrangler login\` to try again${localFallback}${whoamiTip}`,
		"token-expired-non-interactive":
			" Your auth token has expired and could not be refreshed, and the environment is non-interactive so browser login cannot be started.\n" +
			"Either:\n" +
			" - Run `wrangler login` in an interactive terminal\n" +
			` - Set a CLOUDFLARE_API_TOKEN environment variable${localFallback}${whoamiTip}`,
		"token-expired-login-failed":
			" Your auth token has expired and could not be refreshed, and the login attempt was unsuccessful.\n" +
			"Either:\n" +
			` - Run \`wrangler login\` to try again${localFallback}${whoamiTip}`,
		"token-refresh-unreachable":
			" Your auth token has expired and could not be refreshed because the Cloudflare auth server could not be reached. Your stored credentials were left unchanged.\n" +
			"Either:\n" +
			" - Check your network connection (connectivity, proxy, or IPv6) and try again; `WRANGLER_LOG=debug` shows the underlying error" +
			`${localFallback}${whoamiTip}`,
	};
	const errorMessageBody = errorMessageBodies[failureReason];
	const errorMessage = errorMessagePrefix + errorMessageBody;
	return errorMessage;
}

async function resolveBindings(
	config: Config,
	input: StartDevWorkerInput
): Promise<{
	bindings: StartDevWorkerOptions["bindings"];
	unsafe?: CfUnsafe;
	printCurrentBindings: (registry: WorkerRegistry | null) => void;
}> {
	const bindings = getBindings(
		config,
		input.env,
		input.envFiles,
		!input.dev?.remote,
		input.bindings,
		input.defaultBindings
	);

	// Create a print function that captures the current bindings context
	const printCurrentBindings = (registry: WorkerRegistry | null) => {
		printBindings(bindings, {
			log: logger.log,
			tailConsumers: input.tailConsumers ?? config.tail_consumers,
			streamingTailConsumers:
				input.streamingTailConsumers ?? config.streaming_tail_consumers,
			containers: config.containers,
			registry,
			local: !input.dev?.remote,
			isMultiWorker: getFlag("MULTIWORKER"),
			remoteBindingsDisabled: input.dev?.remote === false,
			name: config.name,
		});
	};

	// Print the initial bindings table
	printCurrentBindings(
		input.dev?.registry ? getWorkerRegistry(input.dev.registry) : null
	);

	return {
		bindings: {
			...input.bindings,
			...bindings,
		},
		unsafe: {
			bindings: config.unsafe.bindings,
			metadata: config.unsafe.metadata,
			capnp: config.unsafe.capnp,
		},
		printCurrentBindings,
	};
}

async function resolveTriggers(
	config: Config,
	input: StartDevWorkerInput
): Promise<StartDevWorkerOptions["triggers"]> {
	const { routes } = await getHostAndRoutes(
		{
			host: input.dev?.origin?.hostname,
			routes: input.triggers?.filter(
				(t): t is Extract<Trigger, { type: "route" }> => t.type === "route"
			),
			assets: input?.assets,
		},
		config
	);

	const devRoutes =
		routes?.map<Extract<Trigger, { type: "route" }>>((r) =>
			typeof r === "string"
				? {
						type: "route",
						pattern: r,
					}
				: { type: "route", ...r }
		) ?? [];
	const queueConsumers =
		config.queues.consumers?.map<Extract<Trigger, { type: "queue-consumer" }>>(
			(c) => ({
				...c,
				type: "queue-consumer",
			})
		) ?? [];

	const crons =
		config.triggers.crons?.map<Extract<Trigger, { type: "cron" }>>((c) => ({
			cron: c,
			type: "cron",
		})) ?? [];

	const connectHandlers =
		config.connect?.map<Extract<Trigger, { type: "connect" }>>((c) => ({
			type: "connect",
			protocol: c.protocol,
			port: c.port,
			address: c.address,
			...(c.protocol === "udp"
				? {
						idleTimeoutMs: c.idle_timeout_ms,
						maxPendingBytes: c.max_pending_bytes,
					}
				: {}),
		})) ?? [];

	const artifactsEvents =
		config.triggers.events?.map<Extract<Trigger, { type: "artifacts-event" }>>(
			(event) => ({ type: "artifacts-event", event })
		) ?? [];

	return [
		...devRoutes,
		...queueConsumers,
		...crons,
		...connectHandlers,
		...artifactsEvents,
	];
}

async function resolveConfig(
	config: Config,
	input: StartDevWorkerInput,
	// If the worker name was previously autogenerated, keep the same one
	previousName: string | undefined,
	newConfigEnabled: boolean
): Promise<{
	config: StartDevWorkerOptions;
	printCurrentBindings: (registry: WorkerRegistry | null) => void;
}> {
	// Keep registry readers and runtime registration on the same effective path.
	// An absent or empty registry still explicitly disables discovery in Wrangler.
	if (input.dev?.registry) {
		input = {
			...input,
			dev: {
				...input.dev,
				registry: resolveDevRegistryPath(input.dev.registry),
			},
		};
	}
	if (
		config.pages_build_output_dir &&
		input.dev?.multiworkerPrimary === false
	) {
		throw new UserError(
			`You cannot use a Pages project as a service binding target.\nIf you are trying to develop Pages and Workers together, please use \`wrangler pages dev\`. Note the first config file specified must be for the Pages project`,
			{ telemetryMessage: "api dev pages service binding target invalid" }
		);
	}
	const legacySite = unwrapHook(input.legacy?.site, config);

	// A programmatic `input.build.custom` override takes precedence over the
	// config file, same as the `build.custom` merge below.
	const customBuildCommand =
		input.build?.custom?.command ?? config.build?.command;
	const customWatchDir = input.build?.custom?.watch ?? config.build?.watch_dir;
	const customWorkingDirectory =
		input.build?.custom?.workingDirectory ?? config.build?.cwd;

	// `getEntry()` runs the custom build command once, before `BundlerController`
	// ever sees this config; it must run the *effective* command above, not just
	// what's in the config file. Otherwise a purely-programmatic custom build
	// would never run on startup.
	const entry = await getEntry(
		{
			script: input.entrypoint,
			moduleRoot: input.build?.moduleRoot,
			// getEntry only needs to know if assets was specified.
			// The actual value is not relevant here, which is why not passing
			// the entire Assets object is fine.
			assets: input?.assets,
		},
		{
			...config,
			build: {
				...config.build,
				command: customBuildCommand,
				watch_dir: customWatchDir,
				cwd: customWorkingDirectory,
			},
		},
		"dev"
	);

	// Mirror the CLI: when the caller does not provide a mode (or a hook),
	// derive it from the same effective values the CLI feeds
	// validateNodeCompatMode — input-level overrides first, then the
	// resolved config (the CLI passes `args.* ?? parsedConfig.*`; the
	// programmatic spelling of no-bundle is `build.bundle: false`).
	// Otherwise a dev worker's own `nodejs_compat` compatibility flag is
	// silently ignored. An explicit null still disables.
	const nodejsCompatMode =
		input.build?.nodejsCompatMode === undefined
			? validateNodeCompatMode(
					input.compatibilityDate ?? config.compatibility_date,
					input.compatibilityFlags ?? config.compatibility_flags ?? [],
					{ noBundle: !(input.build?.bundle ?? !config.no_bundle) }
				)
			: unwrapHook(input.build.nodejsCompatMode, config);

	const { bindings, unsafe, printCurrentBindings } = await resolveBindings(
		config,
		input
	);

	const assetsOptions = getAssetsOptions({
		args: {
			assets: input?.assets,
			script: input.entrypoint,
		},
		config,
	});
	// getNormalizedContainerOptions() validates scheduler-backed and Durable
	// Object-managed Containers and resolves account-qualified image URIs for
	// scheduler-backed registry images. createContainerDevPlan() owns local image
	// preparation, so scheduler-backed entries use those normalized URIs.
	const normalizedContainers = await getNormalizedContainerOptions(config, {});
	const dev = await resolveDevConfig(config, input);
	const containerPlan =
		dev.enableContainers && !dev.remote
			? createContainerDevPlan({
					containers: config.containers,
					exports: config.exports,
					containerBuildId: dev.containerBuildId,
					configPath: config.configPath,
				})
			: undefined;
	const normalizedSchedulerImageUris = new Map(
		normalizedContainers.flatMap((container) =>
			"image_uri" in container
				? [[container.class_name, container.image_uri] as const]
				: []
		)
	);
	const containerDevPlan = containerPlan
		? {
				...containerPlan,
				containerOptions: containerPlan.containerOptions.map((container) => {
					const normalizedImageUri = normalizedSchedulerImageUris.get(
						container.class_name
					);
					return container.image_name === undefined &&
						"image_uri" in container &&
						normalizedImageUri !== undefined
						? { ...container, image_uri: normalizedImageUri }
						: container;
				}),
			}
		: undefined;

	const resolved = {
		name:
			getScriptName({ name: input.name, env: input.env }, config) ??
			previousName ??
			crypto.randomUUID(),
		config: config.configPath,
		compatibilityDate: getDevCompatibilityDate(config, input.compatibilityDate),
		compatibilityFlags: input.compatibilityFlags ?? config.compatibility_flags,
		complianceRegion: input.complianceRegion ?? config.compliance_region,
		pythonModules: {
			exclude: input.pythonModules?.exclude ?? config.python_modules.exclude,
		},
		entrypoint: entry.file,
		projectRoot: entry.projectRoot,
		bindings,
		migrations: input.migrations ?? config.migrations,
		exports: input.exports ?? config.exports,
		sendMetrics: input.sendMetrics ?? config.send_metrics,
		triggers: await resolveTriggers(config, input),
		env: input.env,
		envFiles: input.envFiles,
		build: {
			alias: input.build?.alias ?? config.alias,
			additionalModules: input.build?.additionalModules ?? [],
			processEntrypoint: Boolean(input.build?.processEntrypoint),
			bundle: input.build?.bundle ?? !config.no_bundle,
			findAdditionalModules:
				input.build?.findAdditionalModules ?? config.find_additional_modules,
			moduleRoot: entry.moduleRoot,
			moduleRules: input.build?.moduleRules ?? getRules(config),

			minify: input.build?.minify ?? config.minify,
			keepNames: input.build?.keepNames ?? config.keep_names,
			define: { ...config.define, ...input.build?.define },
			custom: {
				command: customBuildCommand,
				watch: customWatchDir,
				workingDirectory: customWorkingDirectory,
			},
			format: entry.format,
			nodejsCompatMode: nodejsCompatMode ?? null,
			jsxFactory: input.build?.jsxFactory || config.jsx_factory,
			jsxFragment: input.build?.jsxFragment || config.jsx_fragment,
			tsconfig: input.build?.tsconfig ?? config.tsconfig,
			exports: entry.exports,
		},
		containers: normalizedContainers,
		containerDevPlan,
		dev,
		legacy: {
			site: legacySite,
		},
		unsafe: {
			capnp: input.unsafe?.capnp ?? unsafe?.capnp,
			metadata: input.unsafe?.metadata ?? unsafe?.metadata,
		},
		assets: assetsOptions,
		tailConsumers: config.tail_consumers ?? [],
		experimental: {},
		streamingTailConsumers: config.streaming_tail_consumers ?? [],
		access: input.access ?? config.access,
		imageUrlTransformations:
			input.imageUrlTransformations ?? config.images?.url_transformations,
	} satisfies StartDevWorkerOptions;

	if (
		extractBindingsOfType("analytics_engine", resolved.bindings).length &&
		!resolved.dev.remote &&
		resolved.build.format === "service-worker"
	) {
		logger.once.warn(
			"Analytics Engine is not supported locally when using the service-worker format. Please migrate to the module worker format: https://developers.cloudflare.com/workers/reference/migrate-to-module-workers/"
		);
	}

	validateAssetsArgsAndConfig(resolved);

	const services = extractBindingsOfType("service", resolved.bindings);
	if (services && services.length > 0 && resolved.dev?.remote) {
		logger.once.warn(
			`This worker is bound to live services: ${services
				.map(
					(service) =>
						`${service.binding} (${service.service}${
							service.environment ? `@${service.environment}` : ""
						}${service.entrypoint ? `#${service.entrypoint}` : ""})`
				)
				.join(", ")}`
		);
	}

	if (!resolved.dev?.origin?.secure && resolved.dev?.remote) {
		logger.once.warn(
			"Setting upstream-protocol to http is not currently supported for remote mode.\n" +
				"If this is required in your project, please add your use case to the following issue:\n" +
				"https://github.com/cloudflare/workers-sdk/issues/583"
		);
	}

	// for pulling containers, we need to make sure the OpenAPI config for the
	// container API client is properly set so that we can get the correct permissions
	// from the cloudchamber API to pull from the repository.
	const needsPulling = resolved.containerDevPlan?.containerOptions.some(
		(c) => "image_uri" in c && c.image_uri
	);
	if (needsPulling && !resolved.dev.remote) {
		await fillOpenAPIConfiguration(config, containersScope);
	}

	// TODO(queues) support remote wrangler dev
	const queues = extractBindingsOfType("queue", resolved.bindings);
	if (
		resolved.dev.remote &&
		(queues?.length ||
			resolved.triggers?.some((t) => t.type === "queue-consumer"))
	) {
		logger.once.warn(
			"Queues are not yet supported in wrangler dev remote mode."
		);
	}

	if (resolved.dev.remote) {
		// We're in remote mode (`--remote`)

		if (resolved.dev.enableContainers && config.containers?.length) {
			logger.once.warn(
				"Containers are only supported in local mode, to suppress this warning set `dev.enable_containers` to `false` or pass `--enable-containers=false` to the `wrangler dev` command"
			);
		}

		// TODO(do) support remote wrangler dev
		const classNameToUseSQLite = getDurableObjectClassNameToUseSQLiteMap(
			resolved.migrations,
			resolved.exports
		);
		if (
			resolved.dev.remote &&
			Array.from(classNameToUseSQLite.values()).some((v) => v)
		) {
			logger.once.warn(
				"SQLite in Durable Objects is only supported in local mode."
			);
		}
	}

	// Skip the legacy `checkTypesDiff` call when `--experimental-new-config` is on.
	// The new-config equivalent (`regenerateNewConfigTypes`) is invoked from
	// `#updateConfig` directly using the structured `types` object returned
	// by `loadNewConfig`.
	if (!newConfigEnabled) {
		await checkTypesDiff(config, entry);
	}

	return { config: resolved, printCurrentBindings };
}

/**
 * Returns the compatibility date to use in development.
 *
 * When no compatibility date is configured, uses the default compatibility date
 * for this version of Wrangler.
 *
 * @param config wrangler configuration
 * @param compatibilityDate configured compatibility date
 * @returns the compatibility date to use in development
 */
function getDevCompatibilityDate(
	config: Config | undefined,
	compatibilityDate = config?.compatibility_date
): string {
	if (config?.configPath && compatibilityDate === undefined) {
		logger.warn(
			`No compatibility_date was specified. Using the default compatibility date: ${DEFAULT_COMPAT_DATE}.\n` +
				`❯❯ Add one to your ${configFileName(config.configPath)} file: ${formatConfigSnippet({ compatibility_date: DEFAULT_COMPAT_DATE }, config.configPath, false).trim()}, or\n` +
				`❯❯ Pass it in your terminal: wrangler dev [<SCRIPT>] --compatibility-date=${DEFAULT_COMPAT_DATE}\n\n` +
				"See https://developers.cloudflare.com/workers/platform/compatibility-dates/ for more information."
		);
	}
	return compatibilityDate ?? DEFAULT_COMPAT_DATE;
}

export class ConfigController extends Controller {
	latestInput?: WranglerStartDevWorkerInput;
	latestWranglerConfig?: Config;
	latestConfig?: StartDevWorkerOptions;
	#printCurrentBindings?: (registry: WorkerRegistry | null) => void;

	#configWatcher?: ReturnType<typeof watch>;
	// Sorted, so that the same set of paths always compares equal.
	#configWatcherPaths: string[] = [];
	#configWatcherReady?: Promise<void>;
	#abortController?: AbortController;

	// Resolves once every path in `configPaths` is being watched, so that any
	// change made afterwards emits a `change` event. A change made before a
	// path's watcher is ready goes unnoticed, which is why an unchanged set of
	// paths keeps its existing watcher rather than getting a new one.
	async #ensureWatchingConfig(configPaths: string[], signal: AbortSignal) {
		const paths = [...configPaths].sort();
		const unchanged =
			paths.length === this.#configWatcherPaths.length &&
			paths.every((p, i) => p === this.#configWatcherPaths[i]);
		if (!unchanged) {
			// Update all the state before awaiting anything, so that a concurrent
			// update sees the new watcher rather than creating another one.
			const previousWatcher = this.#configWatcher;
			this.#configWatcher = undefined;
			this.#configWatcherReady = undefined;
			this.#configWatcherPaths = paths;
			if (paths.length > 0) {
				const watcher = this.#watchConfig(paths);
				this.#configWatcher = watcher;
				this.#configWatcherReady = new Promise((resolve) =>
					watcher.once("ready", () => resolve())
				);
			}
			await previousWatcher?.close();
		}
		const ready = this.#configWatcherReady;
		if (ready !== undefined && !signal.aborted) {
			// A superseding update or teardown aborts `signal`, possibly by closing
			// the watcher before it is ready, so stop waiting then.
			await new Promise<void>((resolve) => {
				signal.addEventListener("abort", () => resolve());
				void ready.then(resolve);
			});
		}
	}

	#watchConfig(paths: string[]) {
		const watcher = watch(paths, {
			persistent: true,
			ignoreInitial: true,
			// Without this, chokidar drops a path's `change` event if it comes
			// within 50 ms of the previous one, losing a write made just after a
			// reload. Waiting for writes to finish skips that throttle, and also
			// avoids reading a partly written file.
			awaitWriteFinish: { stabilityThreshold: 50, pollInterval: 10 },
		});
		return watcher.on("change", async (changedPath) => {
			if (watcher.closed) {
				return;
			}
			logger.debug(`${path.basename(changedPath)} changed...`);
			assert(
				this.latestInput,
				"Cannot be watching config without having first set an input"
			);
			logger.debug("config file changed", changedPath);
			this.#updateConfig(this.latestInput).catch((err) => {
				this.emitErrorEvent({
					type: "error",
					reason: "Error resolving config after change",
					cause: castErrorCause(err),
					source: "ConfigController",
					data: undefined,
				});
			});
		});
	}

	public set(input: WranglerStartDevWorkerInput, throwErrors = false) {
		logger.debug("setting config");
		return runWithLogLevel(input.dev?.logLevel, () =>
			this.#updateConfig(input, throwErrors)
		);
	}
	public patch(input: Partial<WranglerStartDevWorkerInput>) {
		logger.debug("patching config");
		assert(
			this.latestInput,
			"Cannot call updateConfig without previously calling setConfig"
		);

		const config: WranglerStartDevWorkerInput = {
			...this.latestInput,
			...input,
		};

		return runWithLogLevel(config.dev?.logLevel, () =>
			this.#updateConfig(config)
		);
	}

	async #updateConfig(input: WranglerStartDevWorkerInput, throwErrors = false) {
		logger.debug(
			"Updating config...",
			this.#abortController?.signal,
			this.#configWatcher?.closed
		);
		this.#abortController?.abort();
		this.#abortController = new AbortController();
		const signal = this.#abortController.signal;
		this.latestInput = input;
		try {
			const newConfigEnabled = input.dev?.experimentalNewConfig === true;

			let newConfig: NewConfig | undefined;
			let fileConfig: Config;
			if (typeof input.config === "object") {
				fileConfig = input.config;
			} else {
				const readConfigArgs: ReadConfigCommandArgs = {
					script: input.entrypoint,
					config: input.config,
					env: input.env,
					"dispatch-namespace": undefined,
					remote: !!input.dev?.remote,
					upstreamProtocol:
						input.dev?.origin?.secure === undefined
							? undefined
							: input.dev?.origin?.secure
								? "https"
								: "http",
					localProtocol:
						input.dev?.server?.secure === undefined
							? undefined
							: input.dev?.server?.secure
								? "https"
								: "http",
					generateTypes: input.dev?.generateTypes,
				};

				if (newConfigEnabled) {
					newConfig = await readNewConfig(readConfigArgs);
					fileConfig = newConfig.config;
				} else {
					fileConfig = readConfig(readConfigArgs, {
						useRedirectIfAvailable: true,
					});
				}
			}
			// `cf dev` gives `CLOUDFLARE_COMPLIANCE_REGION` precedence over the
			// region in `cloudflare.config.ts`, as other cf commands do, rather
			// than failing when they differ as Wrangler does. Wrangler's helpers
			// accept the region resolved from the variable as the configured one.
			if (isCfAuthActive() && newConfig) {
				fileConfig = {
					...fileConfig,
					compliance_region: resolveCfComplianceRegion(
						newConfig.parsedConfig.complianceRegion
					),
				};
			}

			let watchPaths: string[] = [];
			if (!getDisableConfigWatching() && input.dev?.watch !== false) {
				// Under `--experimental-new-config`, watch the transitive deps of both
				// `cloudflare.config.ts` and `wrangler.config.ts` (deduped, with
				// `node_modules` excluded by `@cloudflare/config`'s loader).
				// Otherwise fall back to the legacy single-file watch.
				if (newConfig) {
					watchPaths = Array.from(newConfig.dependencies);
				} else if (fileConfig.configPath !== undefined) {
					watchPaths = [fileConfig.configPath];
				}
			}
			await this.#ensureWatchingConfig(watchPaths, signal);

			// Under `--experimental-new-config`, run the new-config type-gen path
			// instead of the legacy `checkTypesDiff`.
			if (newConfig) {
				await regenerateNewConfigTypes({
					cloudflareConfigPath: newConfig.cloudflareConfigPath,
					workerConfig: newConfig.parsedConfig.worker,
					types: newConfig.types,
				});
			}

			const { config: resolvedConfig, printCurrentBindings } =
				await resolveConfig(
					fileConfig,
					input,
					this.latestConfig?.name,
					newConfigEnabled
				);

			if (signal.aborted) {
				return;
			}
			this.latestWranglerConfig = fileConfig;
			this.latestConfig = resolvedConfig;
			this.#printCurrentBindings = printCurrentBindings;
			this.emitConfigUpdateEvent(resolvedConfig);

			return this.latestConfig;
		} catch (err) {
			logger.debug("Error updating config", (err as Error).stack);
			if (signal.aborted) {
				logger.debug("Suppressing config error after signal aborted");

				return;
			}
			if (this.#configWatcher?.closed) {
				logger.debug("Suppressing config error after watcher closed");
				return;
			}
			if (throwErrors) {
				throw err;
			} else {
				this.emitErrorEvent({
					type: "error",
					reason: "Error resolving config",
					cause: castErrorCause(err),
					source: "ConfigController",
					data: undefined,
				});
			}
		}
	}

	// ******************
	//   Event Handlers
	// ******************
	onDevRegistryUpdate(event: DevRegistryUpdateEvent) {
		// Re-print the bindings table with updated registry information
		this.#printCurrentBindings?.(event.registry);
	}

	override async teardown() {
		logger.debug("ConfigController teardown beginning...");
		await super.teardown();
		this.#abortController?.abort();
		await this.#configWatcher?.close();
		this.#configWatcher = undefined;
		this.#configWatcherReady = undefined;
		this.#configWatcherPaths = [];
		logger.debug("ConfigController teardown complete");
	}

	// *********************
	//   Event Dispatchers
	// *********************

	emitConfigUpdateEvent(config: StartDevWorkerOptions) {
		this.bus.dispatch({ type: "configUpdate", config });
	}
}
