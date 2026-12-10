import type {
	BuiltContainerImage,
	BuiltImage,
	ContainerNormalizedConfig,
} from "@cloudflare/containers-shared";
import type {
	ValidatedAssetsOptions,
	LegacyAssetPaths,
	CfModule,
	CfModuleType,
	CfWorkerSourceMap,
	FetchKVGetValueFetcher,
	FetchResultFetcher,
	FetchListResultFetcher,
	FetchPagedListResultFetcher,
	Logger,
	Entry,
} from "@cloudflare/workers-utils";
import type {
	Config,
	Route,
	ContainerApp,
	DurableObjectCodeUpdateStrategy,
} from "@cloudflare/workers-utils/config";

/** API, logging, and prompt implementations supplied by the consumer. */
export type DeployHelpersContext = {
	fetchResult: FetchResultFetcher;
	fetchListResult: FetchListResultFetcher;
	fetchPagedListResult: FetchPagedListResultFetcher;
	fetchKVGetValue: FetchKVGetValueFetcher;
	logger: Logger;
	confirm: (
		text: string,
		options?: { defaultValue?: boolean; fallbackValue?: boolean }
	) => Promise<boolean>;
	prompt: (
		text: string,
		options?: { defaultValue?: string }
	) => Promise<string>;
	select: <Values extends string>(
		text: string,
		options: {
			choices: {
				title: string;
				description?: string;
				value: Values;
			}[];
			defaultOption?: number;
			fallbackOption?: number;
		}
	) => Promise<Values>;
};

export type ContainerlessConfig = Omit<Config, "containers">;

export type BuiltDurableObjectContainerImage = BuiltImage & {
	className: string;
	imageName: string;
};

export type ContainerDeployConfig = {
	/** Original resolved container configuration. */
	source: ContainerApp[] | undefined;
	standard: {
		/** Normalized non-Durable-Object container applications. */
		normalized: ContainerNormalizedConfig[];
		/** Locally built images awaiting deployment or cleanup. */
		builtImages: BuiltContainerImage[];
	};
	durableObjects: {
		/** Locally built named images awaiting upload or cleanup. */
		builtImages: BuiltDurableObjectContainerImage[];
	};
};

/**
 * Shared fields produced by merging CLI args with wrangler config.
 * After this point, no raw config/arg merging should happen.
 *
 * Use props for all resolved/merged values. Only access config directly
 * for raw values that aren't merged with CLI args (e.g., config.durable_objects,
 * config.unsafe, config.tail_consumers).
 */
export type SharedDeployVersionsProps = {
	/** Merged from args.script/config.main/config.site.entry-point/config.assets. */
	entry: Entry;
	/** Merged: --name arg ?? config.name, with CI override applied. Validated as required separately. */
	name: string | undefined;
	/** Merged: --compatibility-date arg ?? config.compatibility_date. Still optional — validated as required later. */
	compatibilityDate: string | undefined;
	/** Merged: --compatibility-flags arg ?? config.compatibility_flags. */
	compatibilityFlags: string[];
	/**
	 * Validated/resolved assets directory, merged from --assets arg and
	 * config.assets. The full AssetsOptions are resolved later via
	 * `resolveAssetOptions`.
	 */
	assetsDir: ValidatedAssetsOptions | undefined;
	/**
	 * The user Worker entry, merged: --script arg ?? config.main. Undefined for
	 * assets-only Workers. Drives `has_user_worker` when resolving assets.
	 */
	main: string | undefined;
	/** Merged: --keep-vars arg || config.keep_vars. */
	keepVars: boolean;
	/** Merged from --site arg and config.site. */
	isWorkersSite: boolean;
	/** From --dry-run arg. */
	dryRun: boolean;
	/** From --env arg. */
	env: string | undefined;
	/** From --outfile arg. */
	outfile: string | undefined;
	/** From --tag arg. */
	tag: string | undefined;
	/** From --message arg. */
	message: string | undefined;
	/** From --secrets-file arg. */
	secretsFile: string | undefined;
	/** From collectKeyValues(--var arg). CLI-only vars; config vars flow separately via getBindings(config). */
	cliVars: Record<string, string>;
	/** From --experimental-auto-create arg. */
	experimentalAutoCreate: boolean;
	/** Resolved from requireAuth() before calling deploy-helpers. undefined only in dry-run. */
	accountId: string | undefined;
	/** Resolved from getMetricsUsageHeaders() / config.send_metrics. Controls whether usage metrics headers are sent with upload requests. */
	sendMetrics: boolean;
	/** Resolved from getFlag("RESOURCES_PROVISION"). Controls whether bindings are auto-provisioned before upload. */
	resourcesProvision: boolean;
	/** Controls whether provisioned resource IDs are written back to the config file. */
	skipProvisioningConfigWriteback: boolean;
	/** From --strict arg. In strict mode, conflicting pre-upload checks abort instead of auto-continuing. */
	strict: boolean;
	/** Optional consumer-specific message shown when strict mode aborts in a non-interactive session. */
	strictModeAbortMessage?: string;
	/** Container configuration and locally built image state. */
	containers: ContainerDeployConfig;
	/** Whether the resolved Worker name differs from the pre-merge config/args name. */
	workerNameOverridden?: boolean;
};

export type DeployProps = SharedDeployVersionsProps & {
	/** Discriminant for DeployProps vs VersionsUploadProps */
	command: "deploy";
	/** If set, automatically register this `workers.dev` account subdomain when the account has none. */
	autoRegisterWorkersDevSubdomain?: string;
	/** Merged from --site arg and config.site. */
	legacyAssetPaths: LegacyAssetPaths | undefined;
	/** Merged: --triggers arg ?? config.triggers.crons. */
	triggers: string[] | undefined;
	/** Merged: --routes arg ?? config.routes ?? config.route. AND --domains and custom_domains*/
	routes: Route[];
	/** Merged: --logpush arg ?? config.logpush. */
	logpush: boolean | undefined;
	/** From --dispatch-namespace arg. Deploy-only (Workers for Platforms). */
	dispatchNamespace: string | undefined;
	/** From --old-asset-ttl arg. Deploy-only. */
	oldAssetTtl: number | undefined;
	/** From --containers-rollout arg. Deploy-only. */
	containersRollout: "immediate" | "gradual" | "none" | undefined;
	/** Controls how Durable Object code updates are applied. */
	durableObjectsCodeUpdateStrategy?: DurableObjectCodeUpdateStrategy;
	/**
	 * When true, an existing Worker with the same name aborts the deploy instead
	 * of updating it, because this run cannot confirm the local project owns the
	 * remote Worker. Set for non-interactive deploys with no pre-existing config
	 * file when either the name was generated automatically (no user-supplied
	 * name) or the deploy is the Pages-to-Workers delegation (where the name is a
	 * Pages project name carried across, not proof of Worker ownership). Deploys
	 * that carry a config file naming the Worker leave this false and update it as
	 * normal.
	 */
	failIfWorkerNameTaken?: boolean;
};

export type VersionsUploadProps = SharedDeployVersionsProps & {
	/** Discriminant for DeployProps vs VersionsUploadProps */
	command: "versions upload";
	/** CLI-only (--preview-alias), or auto-generated from CI branch name. */
	previewAlias: string | undefined;
};

export type WorkerBuildResult = {
	modules: CfModule[];
	sourceMaps: CfWorkerSourceMap[] | undefined;
	dependencies: Record<string, { bytesInOutput: number }>;
	resolvedEntryPointPath: string;
	mainModuleName: string;
	bundleType: CfModuleType;
	content: string;
};

export interface TriggerDeployment {
	targets: string[];
	changed?: boolean;
	category?: string;
	resource?: string;
	error?: Error;
}

export type TriggerProps = {
	config: Config;
	accountId: string | undefined;
	scriptName: string;
	workerTag?: string | null;
	crons: string[] | undefined;
	routes: Route[];
	firstDeploy: boolean;
	dryRun: boolean;
	showDiff?: boolean;
	validated: boolean;
	queueCreateCommand: (queueName: string) => string;
	workersDevConfigFieldName: string;
	workersDevConfigAssignment: (value: boolean) => string;
	previewUrlsConfigFieldName: string;
	previewUrlsConfigAssignment: (value: boolean) => string;
};
