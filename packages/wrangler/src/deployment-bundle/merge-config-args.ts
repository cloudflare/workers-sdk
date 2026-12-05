import { generatePreviewAlias } from "@cloudflare/deploy-helpers";
import {
	DEFAULT_COMPAT_DATE,
	getCIGeneratePreviewAlias,
	getCIOverrideName,
	getWranglerTmpDir,
	UserError,
} from "@cloudflare/workers-utils";
import { getDefaultDurableObjectContainerAppName } from "@cloudflare/workers-utils/config";
import {
	getAssetsOptions,
	validateAssetsArgsAndConfig,
	validateAssetsOptions,
} from "../assets";
import { getNormalizedContainerOptions } from "../containers/config";
import { getFlag } from "../experimental-flags";
import { logger } from "../logger";
import { getMetricsUsageHeaders } from "../metrics";
import { getSiteAssetPaths } from "../sites";
import { requireAuth } from "../user";
import { collectKeyValues } from "../utils/collectKeyValues";
import { getScriptName } from "../utils/getScriptName";
import { resolveDurableObjectsCodeUpdateStrategy } from "../versions/deployment-args";
import { getEntry } from "./entry";
import { applyZoneArgsToRoutes } from "./route-zone-args";
import type { HandlerArgs } from "../core/types";
import type { DeployArgs } from "../deploy/index";
import type { VersionsUploadArgs } from "../versions/upload";
import type { sharedDeployVersionsArgs } from "./deploy-args";
import type { BuildProps } from "./maybe-build-worker";
import type {
	DeployProps,
	SharedDeployVersionsProps,
	VersionsUploadProps,
} from "@cloudflare/deploy-helpers";
import type { AssetsOptions } from "@cloudflare/workers-utils";
import type { EphemeralDirectory } from "@cloudflare/workers-utils";
import type { Config, ContainerApp } from "@cloudflare/workers-utils/config";

type SharedArgs = HandlerArgs<typeof sharedDeployVersionsArgs>;

function applyWorkerNameOverrideToContainerDefaults(
	containers: Config["containers"],
	config: Config,
	workerName: string | undefined
): ContainerApp[] | undefined {
	if (
		containers === undefined ||
		config.name === undefined ||
		workerName === undefined ||
		workerName === config.name
	) {
		return containers;
	}

	const configName = config.name;
	let didChange = false;
	const renamedContainers = containers.map((container) => {
		if (
			container.scheduling_policy !== "durable_object" ||
			typeof container.class_name !== "string" ||
			typeof container.name !== "string"
		) {
			return container;
		}

		const defaultNames = new Set([
			getDefaultDurableObjectContainerAppName(configName, container.class_name),
		]);
		const targetEnvironment = config.targetEnvironment;
		if (targetEnvironment !== undefined) {
			if (config.topLevelName !== undefined) {
				defaultNames.add(
					getDefaultDurableObjectContainerAppName(
						config.topLevelName,
						container.class_name,
						targetEnvironment
					)
				);
			}
			defaultNames.add(
				getDefaultDurableObjectContainerAppName(
					configName,
					container.class_name,
					targetEnvironment
				)
			);
		}

		if (!defaultNames.has(container.name)) {
			return container;
		}

		didChange = true;
		return {
			...container,
			name: getDefaultDurableObjectContainerAppName(
				workerName,
				container.class_name
			),
		};
	});

	return didChange ? renamedContainers : containers;
}

async function mergeSharedConfigArgs(
	command: "deploy" | "versions upload",
	args: SharedArgs,
	config: Config
): Promise<{ shared: SharedDeployVersionsProps; buildProps: BuildProps }> {
	const entry = await getEntry(args, config, command);

	validateAssetsArgsAndConfig(args, config);

	const assetsDir = validateAssetsOptions({ args, config });

	let name = getScriptName(args, config);

	const ciOverrideName = getCIOverrideName();
	if (ciOverrideName !== undefined && ciOverrideName !== name) {
		logger.warn(
			`Failed to match Worker name. Your config file is using the Worker name "${name}", but the CI system expected "${ciOverrideName}". Overriding using the CI provided Worker name. Workers Builds connected builds will attempt to open a pull request to resolve this config name mismatch.`
		);
		name = ciOverrideName;
	}

	const compatibilityDate = args.latest
		? DEFAULT_COMPAT_DATE
		: (args.compatibilityDate ?? config.compatibility_date);

	const compatibilityFlags =
		args.compatibilityFlags ?? config.compatibility_flags;

	const noBundle = !(args.bundle ?? !config.no_bundle);

	const dryRun = args.dryRun ?? false;
	const accountId = dryRun ? undefined : await requireAuth(config);

	const metricsHeaders = await getMetricsUsageHeaders(config.send_metrics);
	const sendMetrics = metricsHeaders !== undefined;

	const uploadSourceMaps = args.uploadSourceMaps ?? config.upload_source_maps;

	const shared: SharedDeployVersionsProps = {
		entry,
		name,
		compatibilityDate,
		compatibilityFlags,
		assetsDir,
		main: args.script ?? config.main,
		keepVars: Boolean(args.keepVars || config.keep_vars),
		isWorkersSite: Boolean(args.site || config.site),
		dryRun,
		env: args.env,
		outfile: args.outfile,
		tag: args.tag,
		message: args.message,
		secretsFile: args.secretsFile,
		cliVars: collectKeyValues(args.var),
		experimentalAutoCreate: args.experimentalAutoCreate,
		accountId,
		sendMetrics,
		resourcesProvision: getFlag("RESOURCES_PROVISION") ?? false,
		skipProvisioningConfigWriteback: false,
		strict: args.strict ?? false,
		containers: {
			source: applyWorkerNameOverrideToContainerDefaults(
				config.containers,
				config,
				name
			),
			standard: { normalized: [], builtImages: [] },
			durableObjects: { builtImages: [] },
		},
	};

	const buildProps: BuildProps = {
		entry,
		name,
		compatibilityDate,
		compatibilityFlags,
		uploadSourceMaps,
		observability: config.observability,
		jsxFactory: args.jsxFactory || config.jsx_factory,
		jsxFragment: args.jsxFragment || config.jsx_fragment,
		tsconfig: args.tsconfig ?? config.tsconfig,
		minify: args.minify ?? config.minify,
		noBundle,
		defines: { ...config.define, ...collectKeyValues(args.define) },
		alias: { ...config.alias, ...collectKeyValues(args.alias) },
		doBindings: config.durable_objects.bindings,
		workflowBindings: config.workflows ?? [],
		destination: args.outdir ?? getWranglerTmpDir(entry.projectRoot, "deploy"),
		outdir: args.outdir,
		// Deploy-only; set by mergeDeployConfigArgs.
		metafile: undefined,
	};

	return { shared, buildProps };
}

export async function mergeDeployConfigArgs(
	args: DeployArgs,
	config: Config
): Promise<{ props: DeployProps; buildProps: BuildProps }> {
	const { shared, buildProps } = await mergeSharedConfigArgs(
		"deploy",
		args,
		config
	);

	const domainRoutes = (args.domains || []).map((domain) => ({
		pattern: domain,
		custom_domain: true as const,
	}));
	const routes = args.routes
		? applyZoneArgsToRoutes(args.routes, args)
		: (config.routes ?? (config.route ? [config.route] : []));
	const normalizedContainerConfig = await getNormalizedContainerOptions(
		{ ...config, name: shared.name },
		{
			containersRollout: args.containersRollout,
			dryRun: shared.dryRun,
		}
	);

	return {
		props: {
			...shared,
			command: "deploy",
			legacyAssetPaths: getSiteAssetPaths(
				config,
				args.site,
				args.siteInclude,
				args.siteExclude
			),
			triggers: args.triggers ?? config.triggers?.crons,
			routes: [...routes, ...domainRoutes],
			logpush: args.logpush !== undefined ? args.logpush : config.logpush,
			dispatchNamespace: args.dispatchNamespace,
			oldAssetTtl: args.oldAssetTtl,
			containersRollout: args.containersRollout,
			durableObjectsCodeUpdateStrategy: resolveDurableObjectsCodeUpdateStrategy(
				args.durableObjectsCodeUpdateMode,
				config.durable_objects.code_update_strategy
			),
			containers: {
				...shared.containers,
				standard: {
					normalized: normalizedContainerConfig,
					builtImages: [],
				},
			},
		},
		buildProps: { ...buildProps, metafile: args.metafile },
	};
}

export async function mergeVersionsUploadConfigArgs(
	args: VersionsUploadArgs,
	config: Config
): Promise<{ props: VersionsUploadProps; buildProps: BuildProps }> {
	if (args.site || config.site) {
		throw new UserError(
			"Workers Sites does not support uploading versions through `wrangler versions upload`. You must use `wrangler deploy` instead.",
			{ telemetryMessage: "versions upload sites unsupported" }
		);
	}

	const { shared, buildProps } = await mergeSharedConfigArgs(
		"versions upload",
		args,
		config
	);

	const previewAlias =
		args.previewAlias ??
		(getCIGeneratePreviewAlias() === "true"
			? generatePreviewAlias(shared.name ?? "")
			: undefined);

	return {
		props: {
			...shared,
			command: "versions upload",
			previewAlias,
		},
		buildProps,
	};
}

export function cleanupDestination(
	destination: string | EphemeralDirectory
): void {
	if (typeof destination !== "string") {
		destination.remove();
	}
}

/**
 * Get the inputs for the standalone
 * `wrangler build --experimental-cf-build-output` path.
 */
export async function mergeBuildOutputProps(config: Config): Promise<{
	buildProps: BuildProps | undefined;
	assetsOptions: AssetsOptions | undefined;
}> {
	const assetsOptions = getAssetsOptions({
		args: { assets: undefined },
		config,
	});
	const isAssetsOnly =
		assetsOptions !== undefined &&
		assetsOptions.routerConfig.has_user_worker === false;

	if (isAssetsOnly) {
		return { buildProps: undefined, assetsOptions };
	}

	const entry = await getEntry({}, config, "deploy");
	const buildProps: BuildProps = {
		entry,
		name: config.name,
		compatibilityDate: config.compatibility_date,
		compatibilityFlags: config.compatibility_flags,
		uploadSourceMaps: config.upload_source_maps,
		observability: config.observability,
		jsxFactory: config.jsx_factory,
		jsxFragment: config.jsx_fragment,
		tsconfig: config.tsconfig,
		minify: config.minify,
		noBundle: config.no_bundle ?? false,
		defines: { ...config.define },
		alias: { ...config.alias },
		doBindings: config.durable_objects.bindings,
		workflowBindings: config.workflows ?? [],
		destination: getWranglerTmpDir(entry.projectRoot, "build"),
		outdir: undefined,
		metafile: undefined,
	};

	return { buildProps, assetsOptions };
}
