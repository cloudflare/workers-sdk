import assert from "node:assert";
import { createAuthForProfile, resolveAuthProfile } from "./auth";
import { getInitialWorkerNameToExportTypesMap } from "./export-types";
import { debuglog } from "./utils";
import type { ConfigChangeCoordinator } from "./config-change-coordinator";
import type { ExportTypes } from "./export-types";
import type { NodeJsCompat } from "./nodejs-compat";
import type {
	AssetsOnlyResolvedConfig,
	PreviewResolvedConfig,
	ResolvedPluginConfig,
	ResolvedWorkerConfig,
	Worker,
	WorkersResolvedConfig,
} from "./plugin-config";
import type {
	ModuleType,
	ParsedWorkerConfig,
	ParsedBuildOutputWorkerConfig,
} from "@cloudflare/config";
import type { RemoteProxySessionData } from "@cloudflare/remote-bindings";
import type { CloudflareAuth } from "@cloudflare/workers-auth/cf";
import type { Logger } from "@cloudflare/workers-utils";
import type { DispatchFetch, Miniflare, MiniflareOptions } from "miniflare";
import type * as vite from "vite";

/**
 * Used to store state that should persist across server restarts.
 * This is then accessed via `PluginContext`.
 */
export interface SharedContext {
	miniflare?: Miniflare;
	/** Settles, and never rejects, once the latest `connectRuntime()` call has finished. */
	runtimeConnected?: Promise<void>;
	workerNameToExportTypesMap?: Map<string, ExportTypes>;
	/** Remote proxy sessions used by `miniflare`, keyed by Worker name. */
	remoteProxySessions?: Map<string, RemoteProxySessionData>;
	/** Tracks the number of in-flight dev server restarts (0 means no restart in progress) */
	restartingDevServerCount: number;
	/** Coordinates config changes across the PluginContext created for each restart. */
	configChangeCoordinator?: ConfigChangeCoordinator;
	/** Allowed hostnames for tunnel connections */
	tunnelHostnames: Set<string>;
	/** Auth instance shared by features within the same Vite project. */
	auth?: {
		instance: CloudflareAuth;
		/**
		 * `CLOUDFLARE_API_TOKEN` when `instance` was created, to detect a change.
		 * `instance.getAPIToken()` can't, because it returns the current token,
		 * or the stored OAuth token when the variable isn't set.
		 */
		apiToken: string | undefined;
	};
}

/** An explicitly typed additional module emitted by a Vite environment. */
export interface AdditionalModuleMetadata {
	environmentName: string;
	fileName: string;
	type: ModuleType;
}

/**
 * Used to provide context to internal plugins.
 * It should be reinstantiated each time the main plugin is created.
 */
export class PluginContext {
	#sharedContext: SharedContext;
	#resolvedPluginConfig?: ResolvedPluginConfig;
	#resolvedViteConfig?: vite.ResolvedConfig;
	#previousOutputHadContainers = false;
	#environmentNameToAdditionalModules = new Map<
		string,
		Map<string, ModuleType>
	>();

	constructor(sharedContext: SharedContext) {
		this.#sharedContext = sharedContext;
	}

	getCloudflareAuth(profileDir: string, logger: Logger): CloudflareAuth {
		const profile = resolveAuthProfile(profileDir, logger);
		// The token can change when Vite restarts after an edit to a `.env` file.
		// The new token may not reach the account selected with the old one, so
		// replace the auth instead of keeping its selection.
		const apiToken = process.env.CLOUDFLARE_API_TOKEN;
		let auth = this.#sharedContext.auth;
		if (
			auth?.instance.getActiveProfile() !== profile ||
			auth.apiToken !== apiToken
		) {
			auth = { instance: createAuthForProfile(profile, logger), apiToken };
			this.#sharedContext.auth = auth;
		}
		return auth.instance;
	}

	/** Creates a new Miniflare instance or updates the existing instance */
	async startOrUpdateMiniflare(options: MiniflareOptions): Promise<void> {
		const { Miniflare } = await import("miniflare");
		if (!this.#sharedContext.miniflare) {
			debuglog("Creating new Miniflare instance");
			this.#sharedContext.miniflare = new Miniflare(options);
		} else {
			debuglog("Updating the existing Miniflare instance");
			await this.#sharedContext.miniflare.setOptions(options);
		}
		debuglog("Miniflare is ready");
	}

	/**
	 * Starts or updates Miniflare, then connects its module runners to a dev server.
	 * Vite keeps the old server listening while it creates the new one, and both use
	 * this Miniflare instance, so `dispatchToRunner()` waits for this to finish.
	 *
	 * @param options The Miniflare options for the dev server
	 * @param initRunners Connects the module runners. It must call Miniflare directly,
	 * because `dispatchToRunner()` waits for it.
	 */
	async connectRuntime(
		options: MiniflareOptions,
		initRunners: (miniflare: Miniflare) => Promise<unknown>
	): Promise<void> {
		const connected = this.startOrUpdateMiniflare(options).then(async () => {
			await initRunners(this.miniflare);
		});
		this.#sharedContext.runtimeConnected = connected.catch(() => {});
		await connected;
	}

	/**
	 * Sends a request straight to a user Worker once its module runner is connected.
	 * Requests to the router and asset Workers don't need this. They look for an asset
	 * first, which outlasts the connection, and waiting would leave them less time to
	 * finish before Vite closes the old server.
	 */
	readonly dispatchToRunner: DispatchFetch = async (input, init, options) => {
		await this.#sharedContext.runtimeConnected;
		return this.miniflare.dispatchFetch(input, init, options);
	};

	/**
	 * Disposes the Miniflare instance and the remote proxy sessions it uses, and clears
	 * the export types it was configured with.
	 * A server created later in the same process starts again from its own config.
	 * The shared state is cleared before it is disposed, so that overlapping calls,
	 * such as from concurrent restarts, dispose it only once.
	 */
	async disposeMiniflare(): Promise<void> {
		const { miniflare, remoteProxySessions } = this.#sharedContext;
		this.#sharedContext.miniflare = undefined;
		this.#sharedContext.remoteProxySessions = undefined;
		this.#sharedContext.workerNameToExportTypesMap = undefined;
		this.#sharedContext.auth = undefined;
		// Each session has its own server, which keeps the process running until it is disposed
		await Promise.all([
			miniflare?.dispose(),
			...[...(remoteProxySessions?.values() ?? [])].map(({ session }) =>
				session.dispose()
			),
		]);
	}

	get remoteProxySessions(): Map<string, RemoteProxySessionData> {
		return (this.#sharedContext.remoteProxySessions ??= new Map());
	}

	get miniflare(): Miniflare {
		assert(this.#sharedContext.miniflare, "Expected `miniflare` to be defined");

		return this.#sharedContext.miniflare;
	}

	/**
	 * Gets the resolved inspector port provided by Miniflare
	 */
	async getResolvedInspectorPort(): Promise<number | null> {
		if (
			this.resolvedPluginConfig.inspectorPort === false ||
			!this.#sharedContext.miniflare
		) {
			return null;
		}

		const miniflareInspectorUrl =
			await this.#sharedContext.miniflare.getInspectorURL();

		return Number.parseInt(miniflareInspectorUrl.port);
	}

	setWorkerNameToExportTypesMap(
		workerNameToExportTypesMap: Map<string, ExportTypes>
	): void {
		this.#sharedContext.workerNameToExportTypesMap = workerNameToExportTypesMap;
	}

	get workerNameToExportTypesMap(): Map<string, ExportTypes> {
		if (!this.#sharedContext.workerNameToExportTypesMap) {
			if (this.resolvedPluginConfig.type !== "workers") {
				return new Map();
			}

			return getInitialWorkerNameToExportTypesMap(this.resolvedPluginConfig);
		}

		return this.#sharedContext.workerNameToExportTypesMap;
	}

	beginRestartingDevServer(): void {
		this.#sharedContext.restartingDevServerCount++;
	}

	endRestartingDevServer(): void {
		this.#sharedContext.restartingDevServerCount--;
	}

	get isRestartingDevServer(): boolean {
		return this.#sharedContext.restartingDevServerCount > 0;
	}

	get configChangeCoordinator(): ConfigChangeCoordinator {
		assert(
			this.#sharedContext.configChangeCoordinator,
			"Expected `configChangeCoordinator` to be defined"
		);

		return this.#sharedContext.configChangeCoordinator;
	}

	getTunnelHostnames(): string[] {
		return Array.from(this.#sharedContext.tunnelHostnames);
	}

	replaceTunnelHostnames(tunnelHostnames: string[]): void {
		this.#sharedContext.tunnelHostnames.clear();
		for (const tunnelHostname of tunnelHostnames) {
			this.#sharedContext.tunnelHostnames.add(tunnelHostname);
		}
	}

	clearTunnelHostnames(): void {
		this.#sharedContext.tunnelHostnames.clear();
	}

	setResolvedPluginConfig(resolvedPluginConfig: ResolvedPluginConfig): void {
		this.#resolvedPluginConfig = resolvedPluginConfig;
	}

	get resolvedPluginConfig(): ResolvedPluginConfig {
		assert(
			this.#resolvedPluginConfig,
			"Expected `resolvedPluginConfig` to be defined"
		);

		return this.#resolvedPluginConfig;
	}

	setResolvedViteConfig(resolvedViteConfig: vite.ResolvedConfig): void {
		this.#resolvedViteConfig = resolvedViteConfig;
	}

	/**
	 * Records that the Build Output tree cleaned at the start of this build held
	 * Container output.
	 */
	setPreviousOutputHadContainers(): void {
		this.#previousOutputHadContainers = true;
	}

	get previousOutputHadContainers(): boolean {
		return this.#previousOutputHadContainers;
	}

	get resolvedViteConfig(): vite.ResolvedConfig {
		assert(
			this.#resolvedViteConfig,
			"Expected `resolvedViteConfig` to be defined"
		);

		return this.#resolvedViteConfig;
	}

	isChildEnvironment(environmentName: string): boolean {
		if (this.resolvedPluginConfig.type === "preview") {
			return false;
		}

		for (const childEnvironmentNames of this.resolvedPluginConfig.environmentNameToChildEnvironmentNamesMap.values()) {
			if (childEnvironmentNames.includes(environmentName)) {
				return true;
			}
		}

		return false;
	}

	#getWorker(environmentName: string): Worker | undefined {
		if (this.resolvedPluginConfig.type === "preview") {
			return;
		}

		const worker =
			this.resolvedPluginConfig.environmentNameToWorkerMap.get(environmentName);

		if (worker) {
			return worker;
		}

		// Check if this is a child environment and, if so, return the parent's Worker
		for (const [parentEnvironmentName, childEnvironmentNames] of this
			.resolvedPluginConfig.environmentNameToChildEnvironmentNamesMap) {
			if (childEnvironmentNames.includes(environmentName)) {
				return this.resolvedPluginConfig.environmentNameToWorkerMap.get(
					parentEnvironmentName
				);
			}
		}

		return undefined;
	}

	getWorkerConfig(environmentName: string): ResolvedWorkerConfig | undefined {
		return this.#getWorker(environmentName)?.config;
	}

	getWorkerNewConfig(environmentName: string): ParsedWorkerConfig | undefined {
		return this.#getWorker(environmentName)?.config;
	}

	/** Clear the additional modules collected for an environment before rebuilding it. */
	clearAdditionalModules(environmentName: string): void {
		this.#environmentNameToAdditionalModules.delete(environmentName);
	}

	/** Record an explicitly typed additional module emitted by an environment. */
	addAdditionalModule(
		environmentName: string,
		fileName: string,
		type: ModuleType
	): void {
		const additionalModules =
			this.#environmentNameToAdditionalModules.get(environmentName) ??
			new Map();
		const existingType = additionalModules.get(fileName);
		assert(
			existingType === undefined || existingType === type,
			`Additional module "${fileName}" was emitted with conflicting types "${existingType}" and "${type}".`
		);
		additionalModules.set(fileName, type);
		this.#environmentNameToAdditionalModules.set(
			environmentName,
			additionalModules
		);
	}

	/** Get the additional modules emitted by a Worker environment and its children. */
	getAdditionalModules(
		workerEnvironmentName: string
	): AdditionalModuleMetadata[] {
		const environmentNames = [
			workerEnvironmentName,
			...(this.resolvedPluginConfig.type === "preview"
				? []
				: (this.resolvedPluginConfig.environmentNameToChildEnvironmentNamesMap.get(
						workerEnvironmentName
					) ?? [])),
		];

		return environmentNames.flatMap((environmentName) =>
			Array.from(
				this.#environmentNameToAdditionalModules.get(environmentName) ?? [],
				([fileName, type]) => ({ environmentName, fileName, type })
			)
		);
	}

	get allWorkerConfigs(): Array<
		ParsedWorkerConfig | ParsedBuildOutputWorkerConfig
	> {
		if (this.resolvedPluginConfig.type === "preview") {
			return this.resolvedPluginConfig.workers.map((worker) => worker.config);
		}

		return Array.from(
			this.resolvedPluginConfig.environmentNameToWorkerMap.values()
		).map((worker) => worker.config);
	}

	get entryWorkerConfig(): ResolvedWorkerConfig | undefined {
		if (this.resolvedPluginConfig.type !== "workers") {
			return;
		}

		return this.resolvedPluginConfig.environmentNameToWorkerMap.get(
			this.resolvedPluginConfig.entryWorkerEnvironmentName
		)?.config;
	}

	getNodeJsCompat(environmentName: string): NodeJsCompat | undefined {
		return this.#getWorker(environmentName)?.nodeJsCompat;
	}
}

interface NarrowedPluginContext<
	T extends ResolvedPluginConfig,
> extends PluginContext {
	readonly resolvedPluginConfig: T;
}

export type AssetsOnlyPluginContext =
	NarrowedPluginContext<AssetsOnlyResolvedConfig>;
export type WorkersPluginContext = NarrowedPluginContext<WorkersResolvedConfig>;
export type PreviewPluginContext = NarrowedPluginContext<PreviewResolvedConfig>;

export function assertIsNotPreview(
	ctx: PluginContext
): asserts ctx is AssetsOnlyPluginContext | WorkersPluginContext {
	assert(
		ctx.resolvedPluginConfig.type !== "preview",
		`Expected "assets-only" or "workers" plugin config`
	);
}

export function assertIsPreview(
	ctx: PluginContext
): asserts ctx is PreviewPluginContext {
	assert(
		ctx.resolvedPluginConfig.type === "preview",
		`Expected "preview" plugin config`
	);
}
