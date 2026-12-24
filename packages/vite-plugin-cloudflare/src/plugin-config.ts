import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import {
	DEFAULT_WORKER_DIRECTORY_NAME,
	normalizeDirectoryName,
} from "@cloudflare/build-output-utils";
import { quoteShellArgs } from "@cloudflare/cli-shared-helpers/command";
import {
	generateTypes,
	CloudflareConfigSchema,
	WorkerConfigSchema,
	loadAndParseConfig,
} from "@cloudflare/config";
import { appendRuntimeTypes } from "@cloudflare/runtime-types";
import { parseStaticRouting } from "@cloudflare/workers-shared/utils/configuration/parseStaticRouting";
import {
	DEFAULT_COMPAT_DATE,
	getWorkerNameFromProject,
} from "@cloudflare/workers-utils";
import { loadDevVars, loadEnv } from "@cloudflare/workers-utils/local-env";
import { PRERENDER_WORKER_DIRECTORY_NAME } from "./build-output";
import { isPreviewBuild } from "./build-output-env";
import { readBuildOutputPreview } from "./build-output-preview";
import { hasNodeJsCompat, NodeJsCompat } from "./nodejs-compat";
import type { BuildOutputPreviewWorker } from "./build-output-preview";
import type {
	ParsedContainerConfig,
	ParsedCloudflareConfig,
	ParsedSettings,
	ParsedWorkerConfig,
	ParsedBuildOutputContainerConfig,
} from "@cloudflare/config";
import type { StaticRouting } from "@cloudflare/workers-shared/utils/types";
import type { LoadedEnv } from "@cloudflare/workers-utils/local-env";
import type * as vite from "vite";

/** Parsed configuration with the entry Worker required by the Vite plugin. */
export type CloudflareConfig = Omit<ParsedCloudflareConfig, "worker"> & {
	worker: ParsedWorkerConfig;
};

/** Parsed Worker configuration, as used by auxiliary and prerender Worker `config`. */
export type WorkerConfig = CloudflareConfig["worker"];

export type PersistState = boolean | { path: string };
export type TunnelConfig = {
	autoStart?: boolean;
	name?: string;
	/** Email addresses or domain patterns allowed to authenticate to a Quick Tunnel. */
	allowedMail?: string[];
};

interface BaseWorkerOptions {
	viteEnvironment?: { name?: string; childEnvironments?: string[] };
}

/**
 * Whether this Worker is only used during development and should not be built for production.
 * Can be a boolean or a function that returns a boolean. The function is evaluated lazily
 * at build time, allowing frameworks to provide the value after initialization.
 */
type DevOnly = boolean | (() => boolean);

interface EntryWorkerOptions extends BaseWorkerOptions {
	/**
	 * Whether the entry Worker should be omitted from the production build.
	 * Can be a boolean or a function that returns a boolean. The function is
	 * evaluated lazily at build time, allowing frameworks to provide the value
	 * after initialization.
	 *
	 * When set, an assets-only Build Output config is emitted. This enables using
	 * server-side code in development but producing a fully static app for
	 * deployment.
	 */
	assetsOnly?: DevOnly;
}

interface AuxiliaryWorkerOptions extends BaseWorkerOptions {
	/** Configure an auxiliary Worker. */
	config: WorkerConfigProvider;
	devOnly?: DevOnly;
}

interface PrerenderWorkerOptions extends BaseWorkerOptions {
	config: WorkerConfigProvider;
}

interface TypeGenerationOptions {
	/**
	 * Whether to auto-generate `.cloudflare/types/index.d.ts`. Defaults to
	 * `true`.
	 */
	generate?: boolean;
	/**
	 * Whether to include the Worker's runtime types (generated from the
	 * project's compatibility date and flags) in the generated
	 * `.cloudflare/types/index.d.ts`. Defaults to `true`.
	 */
	includeRuntime?: boolean;
}

interface ResolvedTypeGenerationOptions {
	generate: boolean;
	includeRuntime: boolean;
}

interface Experimental {
	/** Experimental support for handling the _headers and _redirects files during Vite dev mode. */
	headersAndRedirectsDevModeSupport?: boolean;
}

function normalizeTypes(
	option: TypeGenerationOptions | undefined
): ResolvedTypeGenerationOptions {
	return {
		generate: option?.generate ?? true,
		includeRuntime: option?.includeRuntime ?? true,
	};
}

type WorkerConfigProvider =
	| WorkerConfig
	| ((options: { entryWorkerConfig: WorkerConfig }) => WorkerConfig);

export interface PluginConfig extends EntryWorkerOptions {
	/**
	 * Path to the Cloudflare configuration file, relative to Vite's `root` or
	 * absolute. Defaults to `"cloudflare.config.ts"`.
	 *
	 * Relative string paths inside the loaded configuration (such as
	 * `worker.entrypoint` and container `dockerfile` or `buildContext` paths)
	 * still resolve against Vite's `root`.
	 */
	configPath?: string;
	/**
	 * Directory where `.cloudflare/output/` is written and read from, relative
	 * to Vite's `root` or absolute. Defaults to Vite's `root`.
	 *
	 * Only `.cloudflare/output/` moves to this directory. Generated types
	 * (`.cloudflare/types/index.d.ts`), local state (`.cloudflare/state/`), and
	 * temporary files (`.cloudflare/tmp/`) remain under Vite's `root`. Parallel
	 * or read-only-root builds should set `types: { generate: false }`.
	 *
	 * `vite preview` reads this option automatically, but `cf deploy --prebuilt`
	 * looks for `.cloudflare/output/` relative to its current working directory.
	 * Run `cf deploy --prebuilt` from `buildOutputRoot` so it deploys the
	 * intended build output instead of missing it or reading stale output under
	 * Vite's `root`.
	 */
	buildOutputRoot?: string;
	/**
	 * Customize the loaded configuration before development or building.
	 * The loaded configuration always includes an entry Worker.
	 * Return a new configuration object including an entry Worker, copying any settings to preserve.
	 * Preview uses the configuration recorded in the build output.
	 */
	config?: (loadedConfig: CloudflareConfig) => CloudflareConfig;
	auxiliaryWorkers?: AuxiliaryWorkerOptions[];
	/** Configuration for a dedicated prerender Worker. */
	prerenderWorker?: PrerenderWorkerOptions;
	persistState?: PersistState;
	inspectorPort?: number | false;
	remoteBindings?: boolean;
	/**
	 * Whether to run Containers locally during dev and preview. Defaults to
	 * `true`. Set to `false` to work without Docker, skipping image builds and
	 * pulls. This leaves `ctx.container` `undefined` in Durable Objects, so
	 * code that uses it will fail. Builds, including pages they prerender, are
	 * unaffected.
	 */
	containers?: boolean;
	tunnel?: boolean | TunnelConfig;
	/**
	 * Options for generating Worker types into `<root>/.cloudflare/types/index.d.ts`
	 * from the configured Cloudflare config file. Type generation is skipped when
	 * the file does not exist. Parallel or read-only-root builds that share Vite's
	 * `root` should set `types: { generate: false }`.
	 */
	types?: TypeGenerationOptions;
	experimental?: Experimental;
}

export type ResolvedAssetsOnlyConfig = Omit<ParsedWorkerConfig, "entrypoint">;

export type ResolvedWorkerConfig = Omit<ParsedWorkerConfig, "entrypoint"> & {
	entrypoint: string;
};

export interface Worker {
	config: ResolvedWorkerConfig;
	directoryName: string;
	nodeJsCompat: NodeJsCompat | undefined;
	devOnly: DevOnly | undefined;
}

interface BaseResolvedConfig {
	buildOutputRoot: string;
	persistState: PersistState;
	inspectorPort: number | false | undefined;
	types: ResolvedTypeGenerationOptions;
	experimental: Pick<Experimental, "headersAndRedirectsDevModeSupport">;
	remoteBindings: boolean;
	enableContainers: boolean;
	tunnel: TunnelConfig;
	localEnv: LoadedEnv;
	devVars: Record<string, string> | undefined;
	settings: ParsedSettings;
}

interface NonPreviewResolvedConfig extends BaseResolvedConfig {
	containers: ParsedContainerConfig[];
	configPaths: Set<string>;
	environmentNameToWorkerMap: Map<string, Worker>;
	environmentNameToChildEnvironmentNamesMap: Map<string, string[]>;
	prerenderWorkerEnvironmentName: string | undefined;
}

export interface AssetsOnlyResolvedConfig extends NonPreviewResolvedConfig {
	type: "assets-only";
	config: ResolvedAssetsOnlyConfig;
}

export interface WorkersResolvedConfig extends NonPreviewResolvedConfig {
	type: "workers";
	entryWorkerEnvironmentName: string;
	staticRouting: StaticRouting | undefined;
}

export interface PreviewResolvedConfig extends BaseResolvedConfig {
	type: "preview";
	/** The mode recorded in Build Output, which selected the local env files. */
	mode: string | undefined;
	containers: ParsedBuildOutputContainerConfig[];
	workers: BuildOutputPreviewWorker[];
}

export type ResolvedPluginConfig =
	| AssetsOnlyResolvedConfig
	| WorkersResolvedConfig
	| PreviewResolvedConfig;

type ResolvedWorker =
	| { type: "assets-only"; config: ResolvedAssetsOnlyConfig }
	| { type: "worker"; config: ResolvedWorkerConfig };

function createDefaultWorkerConfig(name: string): ParsedWorkerConfig {
	return {
		name,
		compatibilityDate: DEFAULT_COMPAT_DATE,
	};
}

/** Resolves an auxiliary or prerender Worker config. */
function resolveNonEntryWorkerConfig(options: {
	config: WorkerConfigProvider;
	entryWorkerConfig: ParsedWorkerConfig;
}): Extract<ResolvedWorker, { type: "worker" }> {
	const inputConfig =
		typeof options.config === "function"
			? options.config({ entryWorkerConfig: options.entryWorkerConfig })
			: options.config;
	const config = WorkerConfigSchema.parse(inputConfig);

	return resolveWorkerType({ config, isEntryWorker: false });
}

function resolveWorkerType(options: {
	config: ParsedWorkerConfig;
	isEntryWorker: false;
}): Extract<ResolvedWorker, { type: "worker" }>;
function resolveWorkerType(options: {
	config: ParsedWorkerConfig;
	isEntryWorker: true;
}): ResolvedWorker;
function resolveWorkerType(options: {
	config: ParsedWorkerConfig;
	isEntryWorker: boolean;
}): ResolvedWorker {
	const { config, isEntryWorker } = options;

	if (!isEntryWorker && config.assets) {
		throw new Error("assets are only supported by the default Worker");
	}

	if (config.entrypoint === undefined) {
		if (!isEntryWorker) {
			throw new Error(
				"Auxiliary and prerender Workers must configure an `entrypoint`."
			);
		}
		const { entrypoint: _entrypoint, ...assetsOnlyConfig } = config;
		return { type: "assets-only", config: assetsOnlyConfig };
	}

	return {
		type: "worker",
		config: { ...config, entrypoint: config.entrypoint },
	};
}

// `CLOUDFLARE_*` values copied from environment files into `process.env`, by
// name, so the next load can tell them apart from values set in the shell.
const copiedCloudflareEnv = new Map<string, string>();

/**
 * Load the environment files and copy their `CLOUDFLARE_*` values into
 * `process.env`, where Cloudflare tooling reads them.
 *
 * Vite reloads the config in the same process when an environment file
 * changes. `loadEnv` gives `process.env` precedence over the files, so values
 * copied by the previous load are removed first. Otherwise a value removed from
 * or changed in a file would keep its old value. A value that has since changed
 * in `process.env` is left alone.
 *
 * TODO: Replace this process-global compatibility bridge by explicitly passing
 * typed Cloudflare tool settings to the services that consume them.
 *
 * @param envDir - The resolved environment directory, or `false` to skip files.
 * @param mode - The mode whose environment files are loaded, if any.
 * @returns The loaded values and their sources.
 */
async function loadLocalEnv(
	envDir: string | false,
	mode?: string
): Promise<LoadedEnv> {
	for (const [name, value] of copiedCloudflareEnv) {
		if (process.env[name] === value) {
			delete process.env[name];
		}
	}
	copiedCloudflareEnv.clear();

	const localEnv = await loadEnv(envDir, mode);
	for (const [name, value] of Object.entries(localEnv.values)) {
		if (
			name.startsWith("CLOUDFLARE_") &&
			localEnv.sources[name]?.type === "file"
		) {
			process.env[name] = value;
			copiedCloudflareEnv.set(name, value);
		}
	}
	return localEnv;
}

export async function resolvePluginConfig(
	pluginConfig: PluginConfig,
	userConfig: vite.UserConfig,
	viteEnv: vite.ConfigEnv
): Promise<ResolvedPluginConfig> {
	if (
		typeof pluginConfig.tunnel === "object" &&
		pluginConfig.tunnel.name !== undefined &&
		(pluginConfig.tunnel.allowedMail?.length ?? 0) > 0
	) {
		throw new Error(
			"`tunnel.allowedMail` is only supported for Quick Tunnels and cannot be used together with `tunnel.name`."
		);
	}
	const mode =
		"mode" in userConfig && typeof userConfig.mode === "string"
			? userConfig.mode
			: viteEnv.mode;
	const root = userConfig.root ? path.resolve(userConfig.root) : process.cwd();
	if (
		pluginConfig.buildOutputRoot !== undefined &&
		pluginConfig.buildOutputRoot.trim() === ""
	) {
		throw new Error("`buildOutputRoot` must be a non-empty path.");
	}
	const buildOutputRoot =
		pluginConfig.buildOutputRoot !== undefined
			? path.resolve(root, pluginConfig.buildOutputRoot)
			: root;
	const envDir = resolveEnvDir(root, userConfig.envDir);
	// Set when a build starts a preview, e.g. to prerender pages
	const isPrerender = !!process.env.CLOUDFLARE_VITE_BUILD;
	const preview = viteEnv.isPreview
		? await readBuildOutputPreview(buildOutputRoot, isPrerender)
		: undefined;
	const localEnvMode = preview ? preview.rootConfig.buildContext.mode : mode;
	const [localEnv, devVars] = await Promise.all([
		loadLocalEnv(envDir, localEnvMode),
		loadDevVars(envDir, localEnvMode),
	]);
	const types = normalizeTypes(pluginConfig.types);
	const shared = {
		buildOutputRoot,
		persistState: pluginConfig.persistState ?? true,
		inspectorPort: pluginConfig.inspectorPort,
		enableContainers: pluginConfig.containers ?? true,
		types,
		tunnel:
			typeof pluginConfig.tunnel === "boolean"
				? { autoStart: pluginConfig.tunnel }
				: {
						autoStart: pluginConfig.tunnel?.autoStart ?? false,
						name: pluginConfig.tunnel?.name,
						allowedMail: pluginConfig.tunnel?.allowedMail?.length
							? pluginConfig.tunnel.allowedMail
							: undefined,
					},
		experimental: {
			headersAndRedirectsDevModeSupport:
				pluginConfig.experimental?.headersAndRedirectsDevModeSupport,
		},
		localEnv,
		devVars,
	};

	const remoteBindings = pluginConfig.remoteBindings ?? true;

	if (preview !== undefined) {
		const { accountId, complianceRegion } = preview.rootConfig.settings ?? {};
		return {
			...shared,
			// `containers` is a local setting, so it doesn't change what a build
			// prerenders
			enableContainers: shared.enableContainers || isPrerender,
			remoteBindings,
			type: "preview",
			mode: localEnvMode,
			settings: { accountId, complianceRegion },
			containers: preview.containers,
			workers: preview.workers,
		};
	}

	const configPaths = new Set<string>();
	const validateAndAddEnvironmentName = createEnvironmentNameValidator();

	const loadedConfig = await loadCloudflareConfig({
		root,
		configPath: pluginConfig.configPath,
		mode,
		types,
	});
	if (loadedConfig) {
		configPaths.add(loadedConfig.configPath);
		for (const dep of loadedConfig.dependencies) {
			configPaths.add(dep);
		}
	}

	// Type generation happens while loading the file above. The plugin-level
	// customizer is intentionally applied afterwards so generated declarations
	// only describe `cloudflare.config.ts`.
	const inputConfig: CloudflareConfig = loadedConfig?.parsedConfig ?? {
		worker: createDefaultWorkerConfig(getWorkerNameFromProject(root)),
		containers: [],
	};
	const customizedConfig = pluginConfig.config
		? CloudflareConfigSchema.parse(pluginConfig.config(inputConfig))
		: inputConfig;
	if (customizedConfig.worker === undefined) {
		throw new Error("The customized configuration must define a `worker`.");
	}
	const settings = {
		accountId: customizedConfig.accountId,
		complianceRegion: customizedConfig.complianceRegion,
	};
	const containers = customizedConfig.containers ?? [];
	const entryWorkerResolvedConfig = resolveWorkerType({
		config: customizedConfig.worker,
		isEntryWorker: true,
	});

	const environmentNameToWorkerMap = new Map<string, Worker>();
	const environmentNameToChildEnvironmentNamesMap = new Map<string, string[]>();
	const validateAndAddWorkerName = createWorkerNameValidator();
	validateAndAddWorkerName(entryWorkerResolvedConfig.config.name);

	const prerenderWorkerConfig = pluginConfig.prerenderWorker;
	let prerenderWorkerEnvironmentName: string | undefined;

	if (prerenderWorkerConfig && viteEnv.command === "build") {
		const workerResolvedConfig = resolveNonEntryWorkerConfig({
			config: prerenderWorkerConfig.config,
			entryWorkerConfig: entryWorkerResolvedConfig.config,
		});
		validateAndAddWorkerName(workerResolvedConfig.config.name);

		prerenderWorkerEnvironmentName =
			prerenderWorkerConfig.viteEnvironment?.name ??
			workerNameToEnvironmentName(workerResolvedConfig.config.name);

		validateAndAddEnvironmentName(prerenderWorkerEnvironmentName);

		environmentNameToWorkerMap.set(
			prerenderWorkerEnvironmentName,
			resolveWorker(workerResolvedConfig.config, undefined, "prerender")
		);

		const prerenderWorkerChildEnvironments =
			prerenderWorkerConfig.viteEnvironment?.childEnvironments;

		if (prerenderWorkerChildEnvironments) {
			for (const childName of prerenderWorkerChildEnvironments) {
				validateAndAddEnvironmentName(childName);
			}

			environmentNameToChildEnvironmentNamesMap.set(
				prerenderWorkerEnvironmentName,
				prerenderWorkerChildEnvironments
			);
		}
	}

	if (entryWorkerResolvedConfig.type === "assets-only") {
		addAuxiliaryWorkers({
			auxiliaryWorkers: pluginConfig.auxiliaryWorkers,
			entryWorkerConfig: entryWorkerResolvedConfig.config,
			environmentNameToWorkerMap,
			environmentNameToChildEnvironmentNamesMap,
			validateAndAddEnvironmentName,
			validateAndAddWorkerName,
		});
		return {
			...shared,
			type: "assets-only",
			config: entryWorkerResolvedConfig.config,
			settings,
			containers,
			environmentNameToWorkerMap,
			environmentNameToChildEnvironmentNamesMap,
			prerenderWorkerEnvironmentName,
			configPaths,
			remoteBindings,
		};
	}

	let staticRouting: StaticRouting | undefined;

	if (Array.isArray(entryWorkerResolvedConfig.config.assets?.runWorkerFirst)) {
		staticRouting = parseStaticRouting(
			entryWorkerResolvedConfig.config.assets.runWorkerFirst
		);
	}

	const entryWorkerEnvironmentName =
		pluginConfig.viteEnvironment?.name ?? "ssr";

	validateAndAddEnvironmentName(entryWorkerEnvironmentName);

	environmentNameToWorkerMap.set(
		entryWorkerEnvironmentName,
		resolveWorker(
			entryWorkerResolvedConfig.config,
			pluginConfig.assetsOnly,
			"default"
		)
	);

	const entryWorkerChildEnvironments =
		pluginConfig.viteEnvironment?.childEnvironments;

	if (entryWorkerChildEnvironments) {
		for (const childName of entryWorkerChildEnvironments) {
			validateAndAddEnvironmentName(childName);
		}

		environmentNameToChildEnvironmentNamesMap.set(
			entryWorkerEnvironmentName,
			entryWorkerChildEnvironments
		);
	}

	addAuxiliaryWorkers({
		auxiliaryWorkers: pluginConfig.auxiliaryWorkers,
		entryWorkerConfig: entryWorkerResolvedConfig.config,
		environmentNameToWorkerMap,
		environmentNameToChildEnvironmentNamesMap,
		validateAndAddEnvironmentName,
		validateAndAddWorkerName,
	});

	return {
		...shared,
		type: "workers",
		configPaths,
		environmentNameToWorkerMap,
		environmentNameToChildEnvironmentNamesMap,
		prerenderWorkerEnvironmentName,
		settings,
		containers,
		entryWorkerEnvironmentName,
		staticRouting,
		remoteBindings,
	};
}

function addAuxiliaryWorkers(options: {
	auxiliaryWorkers: AuxiliaryWorkerOptions[] | undefined;
	entryWorkerConfig: ParsedWorkerConfig;
	environmentNameToWorkerMap: Map<string, Worker>;
	environmentNameToChildEnvironmentNamesMap: Map<string, string[]>;
	validateAndAddEnvironmentName: (name: string) => void;
	validateAndAddWorkerName: (name: string) => void;
}): void {
	const usedDirectoryNames = new Map<string, string>();
	for (const auxiliaryWorker of options.auxiliaryWorkers ?? []) {
		const workerResolvedConfig = resolveNonEntryWorkerConfig({
			config: auxiliaryWorker.config,
			entryWorkerConfig: options.entryWorkerConfig,
		});
		const workerName = workerResolvedConfig.config.name;
		options.validateAndAddWorkerName(workerName);

		const workerDirectoryName = getAuxiliaryWorkerDirectoryName(workerName);
		validateAuxiliaryWorkerDirectoryName({
			workerName,
			workerDirectoryName,
			usedDirectoryNames,
		});
		const workerEnvironmentName =
			auxiliaryWorker.viteEnvironment?.name ??
			workerNameToEnvironmentName(workerName);
		options.validateAndAddEnvironmentName(workerEnvironmentName);

		options.environmentNameToWorkerMap.set(
			workerEnvironmentName,
			resolveWorker(
				workerResolvedConfig.config,
				auxiliaryWorker.devOnly,
				workerDirectoryName
			)
		);

		const childEnvironmentNames =
			auxiliaryWorker.viteEnvironment?.childEnvironments;
		if (childEnvironmentNames) {
			for (const childName of childEnvironmentNames) {
				options.validateAndAddEnvironmentName(childName);
			}
			options.environmentNameToChildEnvironmentNamesMap.set(
				workerEnvironmentName,
				childEnvironmentNames
			);
		}
	}
}

/**
 * Resolves Vite's environment directory before `configResolved` is available.
 *
 * @param root The already-resolved Vite root.
 * @param envDir The user-provided Vite `envDir` option.
 * @returns An absolute environment directory, or `false` when disabled.
 */
export function resolveEnvDir(
	root: string,
	envDir: string | false | undefined
): string | false {
	return envDir === false ? false : path.resolve(root, envDir ?? ".");
}

const RESERVED_WORKER_DIRECTORY_NAMES = new Set([
	DEFAULT_WORKER_DIRECTORY_NAME,
	PRERENDER_WORKER_DIRECTORY_NAME,
]);

function getAuxiliaryWorkerDirectoryName(workerName: string): string {
	const directoryName = normalizeDirectoryName(workerName);

	return RESERVED_WORKER_DIRECTORY_NAMES.has(directoryName)
		? `_${directoryName}`
		: directoryName;
}

function validateAuxiliaryWorkerDirectoryName(options: {
	workerName: string;
	workerDirectoryName: string;
	usedDirectoryNames: Map<string, string>;
}): void {
	const existingWorkerName = options.usedDirectoryNames.get(
		options.workerDirectoryName
	);
	if (existingWorkerName) {
		throw new Error(
			`The \`${options.workerName}\` and \`${existingWorkerName}\` auxiliary Worker names both produce the Build Output directory name \`${options.workerDirectoryName}\`.`
		);
	}

	options.usedDirectoryNames.set(
		options.workerDirectoryName,
		options.workerName
	);
}

// Worker names can only contain alphanumeric characters and '-' whereas
// environment names can only contain alphanumeric characters and '$', '_'.
function workerNameToEnvironmentName(workerName: string): string {
	return workerName.replaceAll("-", "_");
}

function createWorkerNameValidator() {
	const usedNames = new Set<string>();

	return (name: string): void => {
		if (usedNames.has(name)) {
			throw new Error(`Duplicate Worker name: "${name}"`);
		}

		usedNames.add(name);
	};
}

function createEnvironmentNameValidator() {
	const usedNames = new Set<string>();

	return (name: string): void => {
		if (name === "client") {
			throw new Error(`"client" is a reserved Vite environment name`);
		}

		if (usedNames.has(name)) {
			throw new Error(`Duplicate Vite environment name: "${name}"`);
		}

		usedNames.add(name);
	};
}

/**
 * Evaluates the `devOnly` value. Should be called lazily at build time
 * to allow frameworks to provide the value after initialization.
 */
export function resolveDevOnly(devOnly: DevOnly | undefined): boolean {
	if (typeof devOnly === "function") {
		return devOnly();
	}

	return devOnly ?? false;
}

function resolveWorker(
	workerConfig: ResolvedWorkerConfig,
	devOnly: DevOnly | undefined,
	directoryName: string
): Worker {
	return {
		config: workerConfig,
		directoryName,
		nodeJsCompat: hasNodeJsCompat(workerConfig)
			? new NodeJsCompat(workerConfig)
			: undefined,
		devOnly,
	};
}

const CONFIG_FILENAME = "cloudflare.config.ts";
const WRANGLER_CONFIG_FILENAMES = [
	"wrangler.json",
	"wrangler.jsonc",
	"wrangler.toml",
];
const TYPES_OUTPUT_PATH = ".cloudflare/types/index.d.ts";
const CONFIG_PACKAGE = "cf/config";

function quoteWranglerConfigPath(configPath: string): string {
	if (process.platform === "win32") {
		return quoteShellArgs([configPath]);
	}
	return /^[A-Za-z0-9_@%+=:,./-]+$/.test(configPath)
		? configPath
		: `'${configPath.replaceAll("'", "'\\''")}'`;
}

/**
 * Load and validate `cloudflare.config.ts` via `@cloudflare/config`, if it
 * exists. Returns the parsed default export, the absolute path of the loaded file, and
 * the files imported while resolving the config (for watch-mode).
 *
 * When `types.generate` is true, also writes `.cloudflare/types/index.d.ts`
 * when the generated content differs from what's already on disk.
 */
async function loadCloudflareConfig(options: {
	root: string;
	configPath?: string;
	mode: string;
	types: { generate: boolean; includeRuntime: boolean };
}): Promise<
	| {
			parsedConfig: CloudflareConfig;
			configPath: string;
			dependencies: Set<string>;
	  }
	| undefined
> {
	const hasExplicitConfigPath = options.configPath !== undefined;
	const configPath = path.resolve(
		options.root,
		options.configPath ?? CONFIG_FILENAME
	);
	const configDisplayName = options.configPath ?? CONFIG_FILENAME;

	if (hasExplicitConfigPath) {
		if (!fs.statSync(configPath, { throwIfNoEntry: false })?.isFile()) {
			throw new Error(
				`Could not find Cloudflare configuration file at \`${configPath}\`.`
			);
		}
	} else if (!fs.existsSync(configPath)) {
		const wranglerConfigFilename = WRANGLER_CONFIG_FILENAMES.find((filename) =>
			fs.existsSync(path.resolve(options.root, filename))
		);
		if (wranglerConfigFilename !== undefined) {
			const wranglerConfigPath = path.resolve(
				options.root,
				wranglerConfigFilename
			);
			throw new Error(
				`Found \`${wranglerConfigFilename}\` but no \`${CONFIG_FILENAME}\`. The Cloudflare Vite plugin no longer reads Wrangler configuration files, so this configuration would be ignored. Run \`npx cf migrate --wrangler-config ${quoteWranglerConfigPath(wranglerConfigPath)}\` to generate \`${CONFIG_FILENAME}\`.`
			);
		}
		return;
	}

	// Throws a `ConfigValidationError`, with a message ready to show, if the
	// config is invalid
	const { config, dependencies } = await loadAndParseConfig(configPath, {
		isPreview: isPreviewBuild(),
		mode: options.mode,
	});

	const worker = config.worker;
	if (worker === undefined) {
		throw new Error(
			`\`${configDisplayName}\` must define a Worker using the \`worker\` property.`
		);
	}

	if (options.types.generate) {
		await writeCloudflareTypes({
			root: options.root,
			configPath,
			includeRuntime: options.types.includeRuntime,
			compatibilityDate: worker.compatibilityDate,
			compatibilityFlags: worker.compatibilityFlags ?? [],
		});
	}

	return {
		parsedConfig: { ...config, worker },
		configPath,
		dependencies,
	};
}

/**
 * Write `.cloudflare/types/index.d.ts` using
 * `@cloudflare/config`'s `generateTypes`, targeting the public `cf/config`
 * package used by `cloudflare.config.ts`.
 *
 * When `includeRuntime` is true, appends the Workers runtime types (generated
 * from the project's compatibility date/flags) after the inference block. The
 * runtime-types generator caches against the existing file content, so it only
 * spawns workerd when the compat date/flags/workerd version change.
 *
 * The existing file is read once and reused for both the runtime-types cache
 * check and the diff-before-write (only writes if content differs, to avoid
 * touching mtimes unnecessarily).
 */
async function writeCloudflareTypes(options: {
	root: string;
	configPath: string;
	includeRuntime: boolean;
	compatibilityDate: string;
	compatibilityFlags: string[];
}): Promise<void> {
	const outputPath = path.resolve(options.root, TYPES_OUTPUT_PATH);

	let existingContent: string | undefined;
	try {
		existingContent = await fsp.readFile(outputPath, "utf8");
	} catch {
		// File doesn't exist yet — we'll create it below.
	}

	let content = generateTypes({
		configPath: options.configPath,
		outputPath,
		packageName: CONFIG_PACKAGE,
	});

	if (options.includeRuntime) {
		content = await appendRuntimeTypes(content, {
			compatibilityDate: options.compatibilityDate,
			compatibilityFlags: options.compatibilityFlags,
			existingContent,
		});
	}

	if (existingContent !== content) {
		await fsp.mkdir(path.dirname(outputPath), { recursive: true });
		await fsp.writeFile(outputPath, content);
	}
}
