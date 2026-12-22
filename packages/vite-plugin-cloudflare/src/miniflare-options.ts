import assert from "node:assert";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import * as timers from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { format } from "node:util";
import {
	createContainerDevPlan,
	generateContainerBuildId,
	resolveDockerHost,
} from "@cloudflare/containers-shared";
import { maybeStartOrUpdateRemoteProxySession } from "@cloudflare/remote-bindings";
import {
	getBrowserRenderingHeadfulFromEnv,
	getHostnameFromRoute,
	getLocalExplorerEnabledFromEnv,
	getLocalObservabilityEnabledFromEnv,
} from "@cloudflare/workers-utils";
import { createArtifactsLocalDefaultWarner } from "@cloudflare/workers-utils/config";
import {
	buildPublicUrl,
	getDefaultDevRegistryPath,
	kUnsafeEphemeralUniqueKey,
	Log,
	LogLevel,
	parseModuleFallbackRequest,
	Response as MiniflareResponse,
	convertV4MiniflareOptions,
} from "miniflare";
import { globSync } from "tinyglobby";
import * as wrangler from "wrangler";
import { getAssetsConfig } from "./asset-config";
import {
	ASSET_WORKER_NAME,
	kRequestType,
	PROXY_SHARED_SECRET,
	ROUTER_WORKER_NAME,
	VITE_PROXY_WORKER_NAME,
} from "./constants";
import { getDockerPath } from "./containers";
import { getInputInspectorPort } from "./debug";
import { additionalModuleRE } from "./plugins/additional-modules";
import { ENVIRONMENT_NAME_HEADER } from "./shared";
import { checkForNpmUpdate } from "./update-check";
import {
	debuglog,
	satisfiesMinimumViteVersion,
	withTrailingSlash,
} from "./utils";
import type { CloudflareDevEnvironment } from "./cloudflare-environment";
import type { ContainerOptionsByWorker } from "./containers";
import type {
	AssetsOnlyPluginContext,
	PreviewPluginContext,
	WorkersPluginContext,
} from "./context";
import type { PersistState } from "./plugin-config";
import type {
	RemoteBindingsLogger,
	RemoteProxySessionData,
} from "@cloudflare/remote-bindings";
import type {
	MiniflareOptions,
	V4MiniflareOptions,
	V4WorkerOptions,
	WorkerdStructuredLog,
	WorkerOptions,
} from "miniflare";
import type * as vite from "vite";
import type { SourcelessWorkerOptions } from "wrangler";

// Remember warnings across config reloads, separately for each project and Worker.
const warnForArtifactsLocalDefault =
	createArtifactsLocalDefaultWarner("wrangler");

const INTERNAL_WORKERS_COMPATIBILITY_DATE = "2024-10-04";

/**
 * Serializes the result of a module runner invoke handled by the `__VITE_INVOKE_MODULE__` binding.
 *
 * When an invoke fails, e.g. because a plugin throws while transforming a module, Vite
 * copies the error's own properties onto the result. If any of them can't be serialized
 * as JSON, such as a circular reference, serializing the whole result throws and the
 * original error never reaches the Worker. In that case, we keep only the properties of
 * the error that can be serialized.
 */
function serializeInvokeResult(result: unknown): string {
	try {
		return JSON.stringify(result);
	} catch (serializationError) {
		if (typeof result !== "object" || result === null || !("error" in result)) {
			throw serializationError;
		}

		const error = (result.error ?? {}) as Record<string, unknown>;
		const serializableError: Record<string, unknown> = {};

		for (const [key, value] of Object.entries(error)) {
			// JSON drops functions, except a `toJSON` method, which it calls and which
			// may be what threw, so skip them all
			if (typeof value === "function") {
				continue;
			}

			try {
				JSON.stringify(value);
				serializableError[key] = value;
			} catch {
				// Drop properties that can't be serialized
			}
		}

		return JSON.stringify({ error: serializableError });
	}
}
// Used to mark HTML assets as being in the public directory so that they can be resolved from their root relative paths
const PUBLIC_DIR_PREFIX = "/__vite_public_dir__";

function getPersistenceRoot(
	root: string,
	persistState: PersistState
): string | undefined {
	if (persistState === false) {
		return;
	}

	const defaultPersistPath = ".wrangler/state";
	const persistPath = path.resolve(
		root,
		typeof persistState === "object" ? persistState.path : defaultPersistPath,
		"v3"
	);

	return persistPath;
}

// We want module names to be their absolute path without the leading slash
// (i.e. the modules root should be the root directory). On Windows, we need
// paths to include the drive letter (i.e. `C:/a/b/c/index.mjs`).
// Internally, Miniflare uses `path.relative(modulesRoot, path)` to compute
// module names. Setting `modulesRoot` to a drive letter and prepending this
// to paths ensures correct names. This requires us to specify `contents` in
// the miniflare module definitions though, as the new paths don't exist.
const miniflareModulesRoot = process.platform === "win32" ? "Z:\\" : "/";
const ROUTER_WORKER_PATH = "./workers/router-worker/index.js";
const ASSET_WORKER_PATH = "./workers/asset-worker/index.js";
const VITE_PROXY_WORKER_PATH = "./workers/vite-proxy-worker/index.js";
const RUNNER_PATH = "./workers/runner-worker/index.js";
const MODULE_RUNNER_PATH = "./workers/runner-worker/module-runner.js";
const MODULE_RUNNER_LEGACY_PATH =
	"./workers/runner-worker/module-runner-legacy.js";
const WRAPPER_PATH = "__VITE_WORKER_ENTRY__";

/** Map that maps worker configPaths to their existing remote proxy session data (if any) */
const remoteProxySessionsDataMap = new Map<
	string,
	RemoteProxySessionData | null
>();

function createRemoteBindingsLogger(logger: vite.Logger): RemoteBindingsLogger {
	const write = (
		level: "info" | "warn" | "error",
		args: Parameters<typeof console.log>
	) => logger[level](format(...args));

	return {
		loggerLevel: "log",
		debug() {},
		log: (...args) => write("info", args),
		info: (...args) => write("info", args),
		warn: (...args) => write("warn", args),
		error: (...args) => write("error", args),
		console(method, ...args) {
			if (method === "error") {
				write("error", args);
			} else if (method === "warn") {
				write("warn", args);
			} else if (method !== "debug" && method !== "trace") {
				write("info", args);
			}
		},
	};
}

export async function getDevMiniflareOptions(
	ctx: AssetsOnlyPluginContext | WorkersPluginContext,
	viteDevServer: vite.ViteDevServer
): Promise<{
	miniflareOptions: Extract<MiniflareOptions, { workers: WorkerOptions[] }>;
	containerOptionsByWorker: ContainerOptionsByWorker;
}> {
	const inputInspectorPort = await getInputInspectorPort(ctx, viteDevServer);
	const { resolvedPluginConfig, resolvedViteConfig, entryWorkerConfig } = ctx;

	const assetsConfig = getAssetsConfig(
		resolvedPluginConfig,
		entryWorkerConfig,
		resolvedViteConfig
	);

	const entryConfig =
		resolvedPluginConfig.type === "assets-only"
			? resolvedPluginConfig.config
			: entryWorkerConfig;
	const imageUrlTransformations = entryConfig?.images?.url_transformations;
	// Match Wrangler: `routes` wins when defined, even if a top-level `route` is inherited.
	const firstRoute =
		entryConfig?.routes === undefined
			? entryConfig?.route
			: entryConfig.routes[0];

	const assetWorkers: Array<V4WorkerOptions> = [
		{
			name: ROUTER_WORKER_NAME,
			// Requests are routed here, so Miniflare reads the image configuration here.
			routeHostname:
				firstRoute === undefined ? undefined : getHostnameFromRoute(firstRoute),
			imageUrlTransformations: imageUrlTransformations && {
				enabled: imageUrlTransformations.enabled,
				allowedOrigins: imageUrlTransformations.allowed_origins,
			},
			access: entryWorkerConfig?.access?.dev,
			unsafeRegisterWorker: false,
			compatibilityDate: INTERNAL_WORKERS_COMPATIBILITY_DATE,
			compatibilityFlags: ["enable_ctx_exports"],
			modulesRoot: miniflareModulesRoot,
			modules: [
				{
					type: "ESModule",
					path: path.join(miniflareModulesRoot, ROUTER_WORKER_PATH),
					contents: fs.readFileSync(
						fileURLToPath(new URL(ROUTER_WORKER_PATH, import.meta.url))
					),
				},
			],
			bindings: {
				CONFIG: {
					has_user_worker: resolvedPluginConfig.type === "workers",
				},
			},
			serviceBindings: {
				ASSET_WORKER: ASSET_WORKER_NAME,
				...(entryWorkerConfig ? { USER_WORKER: entryWorkerConfig.name } : {}),
			},
		},
		{
			name: ASSET_WORKER_NAME,
			unsafeRegisterWorker: false,
			compatibilityDate: INTERNAL_WORKERS_COMPATIBILITY_DATE,
			modulesRoot: miniflareModulesRoot,
			modules: [
				{
					type: "ESModule",
					path: path.join(miniflareModulesRoot, ASSET_WORKER_PATH),
					contents: fs.readFileSync(
						fileURLToPath(new URL(ASSET_WORKER_PATH, import.meta.url))
					),
				},
			],
			bindings: {
				CONFIG: assetsConfig,
				__VITE_HEADERS__: JSON.stringify(viteDevServer.config.server.headers),
			},
			serviceBindings: {
				__VITE_HTML_EXISTS__: async (request) => {
					const { pathname } = new URL(request.url);

					if (pathname.endsWith(".html")) {
						const { root, publicDir } = resolvedViteConfig;
						const publicDirInRoot = publicDir.startsWith(
							withTrailingSlash(root)
						);
						const publicPath = withTrailingSlash(publicDir.slice(root.length));

						// Assets in the public directory should be served at the root path
						if (publicDirInRoot && pathname.startsWith(publicPath)) {
							return MiniflareResponse.json(null);
						}

						const publicDirFilePath = path.join(publicDir, pathname);
						const rootDirFilePath = path.join(root, pathname);

						for (const resolvedPath of [publicDirFilePath, rootDirFilePath]) {
							try {
								const stats = await fsp.stat(resolvedPath);

								if (stats.isFile()) {
									return MiniflareResponse.json(
										resolvedPath === publicDirFilePath
											? `${PUBLIC_DIR_PREFIX}${pathname}`
											: pathname
									);
								}
							} catch {}
						}
					}

					return MiniflareResponse.json(null);
				},
				__VITE_FETCH_HTML__: async (request) => {
					const { pathname } = new URL(request.url);

					try {
						const { root, publicDir } = resolvedViteConfig;
						const isInPublicDir = pathname.startsWith(PUBLIC_DIR_PREFIX);

						// HTML files in the public directory are served as-is (no
						// transform) from disk in both bundled and non-bundled dev.
						if (isInPublicDir) {
							const resolvedPath = path.join(
								publicDir,
								pathname.slice(PUBLIC_DIR_PREFIX.length)
							);
							const html = await fsp.readFile(resolvedPath, "utf-8");

							return new MiniflareResponse(html, {
								headers: { "Content-Type": "text/html" },
							});
						}

						const bundledDev = viteDevServer.environments.client.bundledDev;

						if (bundledDev) {
							// When the client environment runs in bundled dev mode
							// (`experimental.bundledDev`), the transformed HTML lives in
							// Vite's in-memory files rather than on disk. Serving it here
							// ensures the returned HTML references the bundled client
							// chunks (which Vite serves from `memoryFiles`) instead of the
							// raw source entry.
							//
							// Unlike Vite's `indexHtmlMiddleware`, which serves a fallback
							// loading page and relies on an HMR reload, we intentionally
							// block briefly and serve the real HTML.
							// Vite 8.4.4 renamed `triggerBundleRegenerationIfStale()` to
							// `prepareOutputForPageLoad()` (vitejs/vite#24365).
							const bundle = bundledDev as
								| { prepareOutputForPageLoad(): Promise<boolean> }
								| { triggerBundleRegenerationIfStale(): Promise<boolean> };
							await ("prepareOutputForPageLoad" in bundle
								? bundle.prepareOutputForPageLoad()
								: bundle.triggerBundleRegenerationIfStale());

							const key = pathname.slice(1);
							let file = bundledDev.memoryFiles.get(key);
							const deadline = Date.now() + 10_000;
							while (!file && Date.now() < deadline) {
								await timers.setTimeout(10);
								file = bundledDev.memoryFiles.get(key);
							}

							if (!file) {
								throw new Error(
									`No bundled file for "${pathname}" after waiting for bundle regeneration.`
								);
							}

							const html =
								typeof file.source === "string"
									? file.source
									: Buffer.from(file.source);

							return new MiniflareResponse(html, {
								headers: { "Content-Type": "text/html" },
							});
						}

						// Non-bundled dev: read root HTML from disk and transform via Vite.
						const resolvedPath = path.join(root, pathname);
						let html = await fsp.readFile(resolvedPath, "utf-8");
						html = await viteDevServer.transformIndexHtml(resolvedPath, html);

						return new MiniflareResponse(html, {
							headers: { "Content-Type": "text/html" },
						});
					} catch (error) {
						throw new Error(`Unexpected error. Failed to load "${pathname}".`, {
							cause: error,
						});
					}
				},
			},
		},
		{
			name: VITE_PROXY_WORKER_NAME,
			unsafeRegisterWorker: false,
			compatibilityDate: INTERNAL_WORKERS_COMPATIBILITY_DATE,
			modulesRoot: miniflareModulesRoot,
			modules: [
				{
					type: "ESModule",
					path: path.join(miniflareModulesRoot, VITE_PROXY_WORKER_PATH),
					contents: fs.readFileSync(
						fileURLToPath(new URL(VITE_PROXY_WORKER_PATH, import.meta.url))
					),
				},
			],
			serviceBindings: {
				...(entryWorkerConfig
					? { ENTRY_USER_WORKER: entryWorkerConfig.name }
					: {}),
				__VITE_MIDDLEWARE__: {
					node: (req, res) => viteDevServer.middlewares(req, res),
				},
			},
		},
	];

	const containerOptionsByWorker: ContainerOptionsByWorker = new Map();
	let containerEngine: string | undefined;

	const workersFromConfig =
		resolvedPluginConfig.type === "workers"
			? await Promise.all(
					[...resolvedPluginConfig.environmentNameToWorkerMap].map(
						async ([environmentName, worker]) => {
							if (resolvedPluginConfig.remoteBindings) {
								warnForArtifactsLocalDefault(
									{
										id: resolvedViteConfig.root,
										bindings: worker.config.artifacts.map(
											({ binding, remote }) => ({
												name: binding,
												remote,
												worker:
													resolvedPluginConfig.environmentNameToWorkerMap.size >
													1
														? worker.config.name
														: undefined,
											})
										),
									},
									(message) => viteDevServer.config.logger.warn(message)
								);
							}

							const bindings =
								wrangler.unstable_convertConfigBindingsToStartWorkerBindings(
									worker.config
								);

							const preExistingRemoteProxySession = worker.config.configPath
								? remoteProxySessionsDataMap.get(worker.config.configPath)
								: undefined;

							const remoteProxySessionData =
								!resolvedPluginConfig.remoteBindings
									? // if remote bindings are not enabled then the proxy session can simply be null
										null
									: await maybeStartOrUpdateRemoteProxySession(
											{
												name: worker.config.name,
												bindings: bindings ?? {},
												complianceRegion: worker.config.compliance_region,
												account_id: worker.config.account_id,
												profileDir: resolvedViteConfig.root,
											},
											preExistingRemoteProxySession ?? null,
											undefined,
											{
												cliDisplayName: "Wrangler",
												logger: createRemoteBindingsLogger(
													viteDevServer.config.logger
												),
											}
										);

							if (worker.config.configPath && remoteProxySessionData) {
								remoteProxySessionsDataMap.set(
									worker.config.configPath,
									remoteProxySessionData
								);
							}

							let containerBuildId: string | undefined;
							if (
								worker.config.containers?.length &&
								worker.config.dev.enable_containers
							) {
								const dockerPath = getDockerPath();
								containerEngine = resolveDockerHost(dockerPath);
								containerBuildId = generateContainerBuildId();
								containerOptionsByWorker.set(
									worker.config,
									createContainerDevPlan({
										containers: worker.config.containers,
										exports: worker.config.exports,
										containerBuildId,
										configPath: worker.config.configPath,
										complianceConfig: worker.config,
									})?.containerOptions ?? []
								);
							}
							const miniflareWorkerOptions =
								wrangler.unstable_getMiniflareWorkerOptions(
									{
										...worker.config,
										assets: undefined,
									},
									resolvedPluginConfig.cloudflareEnv,
									{
										remoteProxyConnectionString:
											remoteProxySessionData?.session
												?.remoteProxyConnectionString,

										containerBuildId,
									}
								);

							const { externalWorkers } = miniflareWorkerOptions;
							const workerOptions =
								miniflareWorkerOptions.workerOptions as V4WorkerOptions;

							if (
								workerOptions.browserRendering &&
								getBrowserRenderingHeadfulFromEnv()
							) {
								workerOptions.browserRendering.headful = true;
							}

							const wrappers = [
								`import { createWorkerEntrypointWrapper, createDurableObjectWrapper, createWorkflowEntrypointWrapper } from "${RUNNER_PATH}";`,
								`export { __VITE_RUNNER_OBJECT__ } from "${RUNNER_PATH}";`,
								`export default createWorkerEntrypointWrapper("default");`,
							];

							const exportTypes = ctx.workerNameToExportTypesMap.get(
								worker.config.name
							);
							assert(exportTypes, `Expected exportTypes to be defined`);

							for (const [name, type] of Object.entries(exportTypes)) {
								wrappers.push(
									`export const ${name} = create${type}Wrapper("${name}");`
								);
							}

							return {
								externalWorkers,
								worker: {
									...workerOptions,
									name: worker.config.name,
									modulesRoot: miniflareModulesRoot,
									modules: [
										{
											type: "ESModule",
											path: path.join(miniflareModulesRoot, WRAPPER_PATH),
											contents: wrappers.join("\n"),
										},
										{
											type: "ESModule",
											path: path.join(miniflareModulesRoot, RUNNER_PATH),
											contents: fs.readFileSync(
												fileURLToPath(new URL(RUNNER_PATH, import.meta.url))
											),
										},
										// A breaking change to the module runner was introduced in
										// https://github.com/vitejs/vite/pull/20924 and released in Vite 7.2.0.
										// We ship two bundled copies of vite/module-runner and select the
										// appropriate one based on the user's installed Vite version.
										{
											type: "ESModule",
											path: path.join(
												miniflareModulesRoot,
												"workers/runner-worker/vite/module-runner"
											),
											contents: fs.readFileSync(
												fileURLToPath(
													new URL(
														satisfiesMinimumViteVersion("7.2.0")
															? MODULE_RUNNER_PATH
															: MODULE_RUNNER_LEGACY_PATH,
														import.meta.url
													)
												)
											),
										},
									],
									unsafeUseModuleFallbackService: true,
									unsafeInspectorProxy: inputInspectorPort !== false,
									// Route dev registry requests through the vite Assets proxy worker,
									...(environmentName ===
										resolvedPluginConfig.entryWorkerEnvironmentName && {
										unsafeOverrideFetchWorker: VITE_PROXY_WORKER_NAME,
									}),
									unsafeEvalBinding: "__VITE_UNSAFE_EVAL__",
									serviceBindings: {
										...workerOptions.serviceBindings,
										...(environmentName ===
											resolvedPluginConfig.entryWorkerEnvironmentName &&
										worker.config.assets?.binding
											? {
													[worker.config.assets.binding]: {
														node: (req, res) => {
															req[kRequestType] = "asset";
															viteDevServer.middlewares(req, res);
														},
													},
												}
											: {}),
										__VITE_INVOKE_MODULE__: async (request) => {
											const targetEnvironmentName = request.headers.get(
												ENVIRONMENT_NAME_HEADER
											);
											assert(
												targetEnvironmentName,
												`Expected ${ENVIRONMENT_NAME_HEADER} header`
											);
											const payload =
												(await request.json()) as vite.CustomPayload;
											const devEnvironment = viteDevServer.environments[
												targetEnvironmentName
											] as CloudflareDevEnvironment;
											const result =
												await devEnvironment.hot.handleInvoke(payload);
											return new MiniflareResponse(
												serializeInvokeResult(result),
												{
													headers: { "Content-Type": "application/json" },
												}
											);
										},
									},
									durableObjects: {
										...workerOptions.durableObjects,
										__VITE_RUNNER_OBJECT__: {
											className: "__VITE_RUNNER_OBJECT__",
											unsafeUniqueKey: kUnsafeEphemeralUniqueKey,
											unsafePreventEviction: true,
										},
									},
								} satisfies V4WorkerOptions,
							};
						}
					)
				)
			: [];

	const userWorkers = workersFromConfig.map((options) => options.worker);

	const externalWorkers = workersFromConfig.flatMap(
		(options) => options.externalWorkers
	);

	const logger = new ViteMiniflareLogger(resolvedViteConfig);

	const serverConfig = viteDevServer.config.server;
	const publicUrl = buildPublicUrl({
		hostname:
			typeof serverConfig.host === "string" ? serverConfig.host : undefined,
		port: serverConfig.port,
		secure: !!serverConfig.https,
	});

	const v4MiniflareOptions: V4MiniflareOptions = {
		log: logger,
		publicUrl,
		// Vite serves public/ files that Miniflare cannot see.
		unsafeImageUrlTransformationsFetchViaPublicUrl: true,
		unsafeProxySharedSecret: PROXY_SHARED_SECRET,
		logRequests: false,
		inspectorPort:
			inputInspectorPort === false ? undefined : inputInspectorPort,
		unsafeDevRegistryPath: getDefaultDevRegistryPath(),
		unsafeTriggerHandlers: true,
		unsafeLocalExplorer: getLocalExplorerEnabledFromEnv(),
		// The switch for local observability capture: tells Miniflare core to
		// attach the trace collector to each user worker. Opt-in via the
		// `X_LOCAL_OBSERVABILITY` env var (defaults off); enabling it requires
		// restarting the dev server.
		unsafeObservability: getLocalObservabilityEnabledFromEnv(),
		telemetry: { enabled: false },
		handleStructuredLogs: getStructuredLogsLogger(logger),
		async unsafeHandleRuntimeRestart() {
			// Miniflare has restarted `workerd` after a crash, but the
			// module runners created over our separate bootstrap channel
			// died with the previous process. Restarting the Vite dev
			// server re-creates the environments, hot channels, and module
			// runners so requests are served again instead of failing with
			// an opaque `fetch failed`.
			debuglog(
				"workerd restarted after a crash; restarting the Vite dev server"
			);
			await viteDevServer.restart();
		},
		resourcePersistencePath: getPersistenceRoot(
			resolvedViteConfig.root,
			resolvedPluginConfig.persistState
		),
		resourceTmpPath: path.resolve(resolvedViteConfig.root, ".wrangler/tmp"),
		containerEngine,
		workers: [...assetWorkers, ...externalWorkers, ...userWorkers],
		async unsafeModuleFallbackService(request) {
			const parsed = await parseModuleFallbackRequest(request);

			if (!parsed) {
				return new MiniflareResponse("Invalid module fallback request", {
					status: 400,
				});
			}

			const rawSpecifier = parsed.rawSpecifier;
			assert(
				rawSpecifier,
				`Unexpected error: no specifier in request to module fallback service.`
			);
			const match = additionalModuleRE.exec(rawSpecifier);
			assert(match, `Unexpected error: no match for module: ${rawSpecifier}.`);
			const [full, moduleType, modulePath] = match;
			assert(
				moduleType,
				`Unexpected error: module type not found in reference: ${full}.`
			);
			assert(
				modulePath,
				`Unexpected error: module path not found in reference: ${full}.`
			);

			let contents: Buffer;

			try {
				contents = await fsp.readFile(modulePath);
			} catch {
				throw new Error(
					`Import "${modulePath}" not found. Does the file exist?`
				);
			}

			switch (moduleType) {
				case "CompiledWasm": {
					return MiniflareResponse.json({ wasm: Array.from(contents) });
				}
				case "Data": {
					return MiniflareResponse.json({ data: Array.from(contents) });
				}
				case "Text": {
					return MiniflareResponse.json({ text: contents.toString() });
				}
				default: {
					return MiniflareResponse.error();
				}
			}
		},
	};

	return {
		miniflareOptions: convertV4MiniflareOptions(v4MiniflareOptions) as Extract<
			MiniflareOptions,
			{ workers: WorkerOptions[] }
		>,
		containerOptionsByWorker,
	};
}

function getPreviewModules(
	main: string,
	modulesRules: SourcelessWorkerOptions["modulesRules"]
) {
	assert(modulesRules, `Unexpected error: 'modulesRules' is undefined`);
	const rootPath = path.dirname(main);
	const entryPath = path.basename(main);

	return {
		rootPath,
		modules: [
			{
				type: "ESModule",
				path: entryPath,
			} as const,
			...modulesRules.flatMap(({ type, include }) =>
				globSync(include, { cwd: rootPath, ignore: entryPath }).map(
					(globPath) => ({
						type,
						path: globPath,
					})
				)
			),
		],
	} satisfies Pick<V4WorkerOptions, "rootPath" | "modules">;
}

export async function getPreviewMiniflareOptions(
	ctx: PreviewPluginContext,
	vitePreviewServer: vite.PreviewServer
): Promise<{
	miniflareOptions: Extract<MiniflareOptions, { workers: WorkerOptions[] }>;
	containerOptionsByWorker: ContainerOptionsByWorker;
}> {
	const inputInspectorPort = await getInputInspectorPort(
		ctx,
		vitePreviewServer
	);
	const { resolvedPluginConfig, resolvedViteConfig } = ctx;
	const containerOptionsByWorker: ContainerOptionsByWorker = new Map();
	let containerEngine: string | undefined;

	const workers: Array<V4WorkerOptions> = (
		await Promise.all(
			resolvedPluginConfig.workers.map(async (workerConfig) => {
				if (resolvedPluginConfig.remoteBindings) {
					warnForArtifactsLocalDefault(
						{
							id: resolvedViteConfig.root,
							bindings: workerConfig.artifacts.map(({ binding, remote }) => ({
								name: binding,
								remote,
								worker:
									resolvedPluginConfig.workers.length > 1
										? workerConfig.name
										: undefined,
							})),
						},
						(message) => vitePreviewServer.config.logger.warn(message)
					);
				}

				const bindings =
					wrangler.unstable_convertConfigBindingsToStartWorkerBindings(
						workerConfig
					);

				const preExistingRemoteProxySessionData = workerConfig.configPath
					? remoteProxySessionsDataMap.get(workerConfig.configPath)
					: undefined;

				const remoteProxySessionData = !resolvedPluginConfig.remoteBindings
					? // if remote bindings are not enabled then the proxy session can simply be null
						null
					: await maybeStartOrUpdateRemoteProxySession(
							{
								name: workerConfig.name,
								bindings: bindings ?? {},
								complianceRegion: workerConfig.compliance_region,
								account_id: workerConfig.account_id,
								profileDir: resolvedViteConfig.root,
							},
							preExistingRemoteProxySessionData ?? null,
							undefined,
							{
								cliDisplayName: "Wrangler",
								logger: createRemoteBindingsLogger(
									vitePreviewServer.config.logger
								),
							}
						);

				if (workerConfig.configPath && remoteProxySessionData) {
					remoteProxySessionsDataMap.set(
						workerConfig.configPath,
						remoteProxySessionData
					);
				}

				let containerBuildId: string | undefined;
				if (
					workerConfig.containers?.length &&
					workerConfig.dev.enable_containers
				) {
					const dockerPath = getDockerPath();
					containerEngine = resolveDockerHost(dockerPath);
					containerBuildId = generateContainerBuildId();
					containerOptionsByWorker.set(
						workerConfig,
						createContainerDevPlan({
							containers: workerConfig.containers,
							exports: workerConfig.exports,
							containerBuildId,
							configPath: workerConfig.configPath,
							complianceConfig: workerConfig,
						})?.containerOptions ?? []
					);
				}
				const miniflareWorkerOptions =
					wrangler.unstable_getMiniflareWorkerOptions(workerConfig, undefined, {
						remoteProxyConnectionString:
							remoteProxySessionData?.session?.remoteProxyConnectionString,

						containerBuildId,
					});

				const { externalWorkers } = miniflareWorkerOptions;

				const { modulesRules, ...sourcelessWorkerOptions } =
					miniflareWorkerOptions.workerOptions;
				const workerOptions = sourcelessWorkerOptions as V4WorkerOptions;

				return [
					{
						...workerOptions,
						name:
							typeof workerOptions.name === "string"
								? workerOptions.name
								: workerConfig.name,
						unsafeInspectorProxy: inputInspectorPort !== false,
						...(miniflareWorkerOptions.main
							? getPreviewModules(miniflareWorkerOptions.main, modulesRules)
							: { modules: true, script: "" }),
					},
					...externalWorkers,
				] satisfies Array<V4WorkerOptions>;
			})
		)
	).flat();

	const logger = new ViteMiniflareLogger(resolvedViteConfig);

	const serverConfig = vitePreviewServer.config.preview;
	const publicUrl = buildPublicUrl({
		hostname:
			typeof serverConfig.host === "string" ? serverConfig.host : undefined,
		port: serverConfig.port,
		secure: !!serverConfig.https,
	});

	const v4MiniflareOptions: V4MiniflareOptions = {
		log: logger,
		publicUrl,
		unsafeProxySharedSecret: PROXY_SHARED_SECRET,
		inspectorPort:
			inputInspectorPort === false ? undefined : inputInspectorPort,
		unsafeDevRegistryPath: getDefaultDevRegistryPath(),
		unsafeTriggerHandlers: true,
		unsafeLocalExplorer: getLocalExplorerEnabledFromEnv(),
		// The one switch for local observability: this env var tells Miniflare
		// core to attach the trace collector to each user worker.
		unsafeObservability: getLocalObservabilityEnabledFromEnv(),
		telemetry: { enabled: false },
		handleStructuredLogs: getStructuredLogsLogger(logger),
		resourcePersistencePath: getPersistenceRoot(
			resolvedViteConfig.root,
			resolvedPluginConfig.persistState
		),
		resourceTmpPath: path.resolve(resolvedViteConfig.root, ".wrangler/tmp"),
		containerEngine,
		workers,
	};

	return {
		miniflareOptions: convertV4MiniflareOptions(v4MiniflareOptions) as Extract<
			MiniflareOptions,
			{ workers: WorkerOptions[] }
		>,
		containerOptionsByWorker,
	};
}

/**
 * A Miniflare logger that forwards messages onto a Vite logger.
 *
 * Exported for testing.
 */
export class ViteMiniflareLogger extends Log {
	#warnedCompatibilityDateFallback = false;

	private logger: vite.Logger;

	constructor(config: vite.ResolvedConfig) {
		super(miniflareLogLevelFromViteLogLevel(config.logLevel));
		this.logger = config.logger;
	}

	override logWithLevel(level: LogLevel, message: string) {
		switch (level) {
			case LogLevel.ERROR:
				return this.logger.error(message);
			case LogLevel.WARN:
				return this.logger.warn(message);
			case LogLevel.INFO:
				return this.logger.info(message);
		}
	}

	override warn(message: string): void {
		// workerd emits a warning when the requested compatibility date is newer
		// than the binary supports. We intercept it here so we only show it once
		// and only when a newer v1 version of the plugin is actually available on
		// npm — otherwise the warning is just noise the user cannot act on.
		if (!message.startsWith("The latest compatibility date supported by")) {
			this.logger.warn(message);
			return;
		}

		if (this.#warnedCompatibilityDateFallback) {
			return;
		}
		this.#warnedCompatibilityDateFallback = true;

		return void checkForNpmUpdate().then((result) => {
			if (result.status !== "update-available") {
				return;
			}
			this.logger.warn(
				`${message}\nFeatures enabled by your requested compatibility date may not be available.` +
					`\nUpgrade to \`@cloudflare/vite-plugin@${result.latest}\` to remove this warning.`
			);
			return;
		});
	}

	override logReady() {
		// Noop so that Miniflare server start messages are not logged
	}
}

function miniflareLogLevelFromViteLogLevel(
	level: vite.LogLevel = "info"
): LogLevel {
	switch (level) {
		case "error":
			return LogLevel.ERROR;
		case "warn":
			return LogLevel.WARN;
		case "info":
			return LogLevel.INFO;
		case "silent":
			return LogLevel.NONE;
	}
}

/**
 * Generates a log handler to be passed as the `handleStructuredLogs` option to miniflare
 *
 * @param logger the vite logger to use
 * @returns the log handler to pass to miniflare
 */
function getStructuredLogsLogger(logger: Log) {
	return ({ level, message }: WorkerdStructuredLog) => {
		if (level === "warn") {
			return logger.warn(message);
		}

		if (level === "error") {
			return logger.logWithLevel(LogLevel.ERROR, message);
		}

		return logger.info(message);
	};
}
