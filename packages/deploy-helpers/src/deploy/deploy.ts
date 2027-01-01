import assert from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { URLSearchParams } from "node:url";
import { cancel } from "@cloudflare/cli-shared-helpers";
import {
	deployContainers,
	initContainersSharedContext,
	pushBuiltContainerImage,
} from "@cloudflare/containers-shared";
import {
	APIError,
	formatTime,
	getDockerPath,
	parseNonHyphenedUuid,
	printBindings,
	retryOnAPIFailure,
	UserError,
	writeOutput,
} from "@cloudflare/workers-utils";
import {
	getBindings,
	getDurableObjectContainerApps,
	hasDurableObjectExports,
} from "@cloudflare/workers-utils/config";
import { parseAndExpandDotEnv } from "@cloudflare/workers-utils/local-env";
import { Response } from "undici";
import { fetchPagedListResult, fetchResult, logger } from "../shared/context";
import { triggersDeploy } from "../triggers/deploy";
import {
	buildAssetManifest,
	resolveAssetOptions,
	syncAssets,
} from "./helpers/assets";
import {
	getSize,
	printBundleSize,
	type BundleSize,
} from "./helpers/bundle-reporter";
import {
	confirmLatestDeploymentOverwriteAndGetLatest,
	getActiveTrafficSplit,
	getLatestDeploymentForOverwrite,
} from "./helpers/confirm-latest-deployment-overwrite";
import {
	getContainerMetadata,
	getContainerMetadataForRolloutSkip,
} from "./helpers/container-metadata";
import { createWorkerUploadForm } from "./helpers/create-worker-upload-form";
import { deployWfpUserWorker } from "./helpers/deploy-wfp";
import {
	deployDurableObjectContainerApplications,
	prepareDurableObjectContainerApplications,
} from "./helpers/durable-object-container-applications";
import {
	applyServiceAndEnvironmentTags,
	tagsAreEqual,
	warnOnErrorUpdatingServiceAndEnvironmentTags,
} from "./helpers/environments";
import {
	EXPORTS_RECONCILIATION_ERROR_CODE,
	WORKFLOW_CRON_REQUIRES_PAID_PLAN_CODE,
} from "./helpers/error-codes";
import { resolveExportsUploadPayload } from "./helpers/exports";
import {
	isExportsReconciliationErrorDetails,
	renderExportsReconciliationError,
	renderExportsReconciliationSuccess,
} from "./helpers/exports-reconciliation";
import { helpIfErrorIsSizeOrScriptStartup } from "./helpers/friendly-validator-errors";
import { applyImagesUrlTransformations } from "./helpers/images-url-transformations";
import { printOidcIdentity } from "./helpers/oidc-tokens";
import { collectPackageDependencies } from "./helpers/package-dependencies";
import { parseBulkInputToObject } from "./helpers/parse-bulk-input";
import { parseConfigPlacement } from "./helpers/placement";
import { provisionBindings } from "./helpers/provision-bindings";
import {
	addRequiredSecretsInheritBindings,
	handleMissingSecretsError,
} from "./helpers/secrets-validation";
import {
	getSourceMappedString,
	maybeRetrieveFileSourceMap,
} from "./helpers/sourcemap";
import {
	preUploadApiChecks,
	validateWorkerProps,
} from "./helpers/validate-worker-props";
import {
	createDeployment,
	patchNonVersionedScriptSettings,
} from "./helpers/versions-api";
import { addWorkersSitesBindings } from "./helpers/workers-sites-bindings";
import type {
	ContainerlessConfig,
	DeployProps,
	WorkerBuildResult,
} from "../shared/types";
import type { AssetUploadStats } from "./helpers/assets";
import type { ConfirmTrafficSplitReplacement } from "./helpers/confirm-latest-deployment-overwrite";
import type { ProvisioningRecovery } from "./helpers/provision-bindings";
import type { RetrieveSourceMapFunction } from "./helpers/sourcemap";
import type {
	ApiDeployment,
	ApiVersion,
	Percentage,
	VersionId,
} from "./helpers/versions-types";
import type { ResolvedContainerDeployment } from "@cloudflare/containers-shared";
import type {
	CfModule,
	CfWorkerInit,
	ComplianceConfig,
	ExportsReconciliationResult,
	LegacyAssetPaths,
} from "@cloudflare/workers-utils";
import type { FormData } from "undici";

/**
 * Consumer-specific values and integrations injected into `deploy()`.
 */
export type DeployOptions = {
	deployCommand: string;
	versionsDeployCommand: string;
	/** Opt in to deciding whether to replace an active traffic split before deploy side effects. */
	confirmTrafficSplitReplacement?: ConfirmTrafficSplitReplacement;
	d1ListCommand: string;
	d1DeleteCommand: string;
	provisioningRecovery?: ProvisioningRecovery;
	queueCreateCommand: (queueName: string) => string;
	secretPutCommand: string;
	workersDevConfigFieldName: string;
	workersDevConfigAssignment: (value: boolean) => string;
	previewUrlsConfigFieldName: string;
	previewUrlsConfigAssignment: (value: boolean) => string;
	configFileName: string;
	observabilityTargetPercentageField: string;
	observabilityTargetCountField: string;
	syncWorkersSite:
		| ((
				complianceConfig: ComplianceConfig,
				accountId: string | undefined,
				scriptName: string,
				siteAssets: LegacyAssetPaths | undefined,
				preview: boolean,
				dryRun: boolean | undefined,
				oldAssetTTL: number | undefined
		  ) => Promise<{
				manifest: { [filePath: string]: string } | undefined;
				namespace: string | undefined;
		  }>)
		| undefined;
	/**
	 * @deprecated Startup profiling is provided by deploy-helpers automatically.
	 */
	analyseBundle?: (
		workerBundle: string | FormData
	) => Promise<Record<string, unknown>>;
};

type DeployResult = {
	sourceMapSize?: number;
	versionId: string | null;
	workerTag: string | null;
	trafficSplitReplacementDeclined?: true;
	assetUploadStats?: AssetUploadStats;
	targets?: string[];
	bundleSize?: BundleSize;
};

export default async function deploy(
	props: DeployProps,
	config: ContainerlessConfig,
	buildResult: WorkerBuildResult,
	options: DeployOptions
): Promise<DeployResult> {
	// DO NOT put anything in this function, this is just a thin wrapper to call writeOutput at the end

	const result = await deployWorker(props, config, buildResult, options);
	if (result.trafficSplitReplacementDeclined) {
		return result;
	}

	writeOutput({
		type: "deploy",
		version: 1,
		worker_name: props.name ?? null,
		worker_tag: result.workerTag,
		version_id: result.versionId,
		targets: result.targets,
		wrangler_environment: props.env,
		worker_name_overridden: props.workerNameOverridden ?? false,
		bundle_size: result.bundleSize
			? {
					raw_bytes: result.bundleSize.size,
					gzip_bytes: result.bundleSize.gzipSize,
				}
			: undefined,
	});

	return result;
}

async function deployWorker(
	props: DeployProps,
	config: ContainerlessConfig,
	buildResult: WorkerBuildResult,
	options: DeployOptions
): Promise<DeployResult> {
	const { entry, compatibilityDate, compatibilityFlags, keepVars, accountId } =
		props;

	const assetsOptions = resolveAssetOptions(props, config);

	// Any validation that does not require API calls should go in validateWorkerProps()
	const { name } = validateWorkerProps(
		{ ...props, assetsOptions },
		config,
		options.deployCommand,
		options.workersDevConfigFieldName
	);
	const scriptName = name;
	let latestDeployment: ApiDeployment | undefined;

	if (
		options.confirmTrafficSplitReplacement &&
		!props.dryRun &&
		!props.dispatchNamespace &&
		accountId &&
		scriptName
	) {
		const confirmation = await confirmLatestDeploymentOverwriteAndGetLatest(
			config,
			accountId,
			scriptName,
			options.deployCommand,
			options.versionsDeployCommand,
			options.confirmTrafficSplitReplacement
		);
		latestDeployment = confirmation.latestDeployment;
		if (!confirmation.confirmed) {
			return {
				versionId: null,
				workerTag: null,
				trafficSplitReplacementDeclined: true,
			};
		}
	}

	// any validation that DOES require API calls should go in preUploadApiChecks()
	const { workerTag, tags, workerExists, aborted } = await preUploadApiChecks(
		props,
		config,
		options.queueCreateCommand
	);

	if (aborted) {
		return { versionId: null, workerTag };
	}

	let versionId: string | null = null;
	// A Worker's first upload creates its tag, so the upload response has it.
	let uploadedWorkerTag = workerTag;

	const start = Date.now();
	const workerName = scriptName;
	const workerUrl = props.dispatchNamespace
		? `/accounts/${accountId}/workers/dispatch/namespaces/${props.dispatchNamespace}/scripts/${scriptName}`
		: `/accounts/${accountId}/workers/scripts/${scriptName}`;

	const { format } = entry;
	const { projectRoot } = entry;

	if (
		!options.confirmTrafficSplitReplacement &&
		!props.dispatchNamespace &&
		accountId &&
		scriptName
	) {
		const confirmation = await confirmLatestDeploymentOverwriteAndGetLatest(
			config,
			accountId,
			scriptName,
			options.deployCommand,
			options.versionsDeployCommand
		);
		latestDeployment = confirmation.latestDeployment;
		if (!confirmation.confirmed) {
			cancel("Aborting deploy...");
			return { versionId, workerTag };
		}
	}

	const isDryRun = props.dryRun;

	const normalisedContainerConfig = props.containers.standard.normalized;
	const builtContainerImages = props.containers.standard.builtImages;
	const durableObjectContainerConfig = getDurableObjectContainerApps(
		props.containers.source
	);
	const shouldDeployContainers =
		normalisedContainerConfig.length > 0 && props.containersRollout !== "none";
	const {
		modules,
		dependencies,
		resolvedEntryPointPath,
		mainModuleName,
		bundleType,
		content,
		sourceMaps,
	} = buildResult;
	const skipContainerChanges = props.containersRollout === "none";
	const preparedContainerImages = skipContainerChanges
		? undefined
		: await prepareDurableObjectContainerApplications(
				config,
				durableObjectContainerConfig,
				props.containers.durableObjects.builtImages,
				{
					accountId,
					dryRun: Boolean(isDryRun),
					scriptName,
					dispatchNamespace: props.dispatchNamespace,
				}
			);
	const rolloutSkipContainerState = skipContainerChanges
		? await getContainerMetadataForRolloutSkip(
				config,
				props.containers.source,
				{
					accountId,
					scriptName,
					dispatchNamespace: props.dispatchNamespace,
					workerExists,
					latestDeployment,
					dryRun: isDryRun,
				}
			)
		: undefined;
	const containerMetadata = rolloutSkipContainerState
		? rolloutSkipContainerState.containers
		: getContainerMetadata(props.containers.source, preparedContainerImages, {
				exports: config.exports,
			});
	// Durable Object lifecycle is expressed through either legacy `migrations`
	// or the declarative `exports` map. Only one is sent on each upload.
	const {
		migrations,
		exports,
		headers: exportsHeaders,
	} = await resolveExportsUploadPayload({
		scriptName,
		isDryRun,
		accountId,
		config,
		dispatchNamespace: props.dispatchNamespace,
	});

	// Upload assets if assets is being used
	const assetsUploadResult =
		assetsOptions && !isDryRun
			? await syncAssets(
					config,
					accountId,
					assetsOptions.directory,
					scriptName,
					{ dispatchNamespace: props.dispatchNamespace }
				)
			: undefined;
	const assetsJwt = assetsUploadResult?.jwt;
	const assetUploadStats = assetsUploadResult?.assetUploadStats;

	// validate asset directory
	if (assetsOptions && isDryRun) {
		await buildAssetManifest(assetsOptions.directory);
	}

	const workersSitesAssets = options.syncWorkersSite
		? await options.syncWorkersSite(
				config,
				accountId,
				scriptName,
				props.legacyAssetPaths,
				false,
				isDryRun,
				props.oldAssetTtl
			)
		: { manifest: undefined, namespace: undefined };

	const bindings = getBindings(config);

	// Vars from the CLI (--var) are hidden so their values aren't logged to the terminal
	for (const [bindingName, value] of Object.entries(props.cliVars)) {
		bindings[bindingName] = {
			type: "plain_text",
			value,
			hidden: true,
		};
	}

	if (props.secretsFile) {
		const secretsResult = await parseBulkInputToObject(
			props.secretsFile,
			false,
			parseAndExpandDotEnv
		);
		if (secretsResult) {
			for (const [secretName, secretValue] of Object.entries(
				secretsResult.content
			)) {
				bindings[secretName] = {
					type: "secret_text",
					value: secretValue,
				};
			}
		}
	}

	addRequiredSecretsInheritBindings(config, bindings, {
		type: "deploy",
		workerExists,
		secretPutCommand: options.secretPutCommand,
		uploadCommand: options.deployCommand,
	});

	if (workersSitesAssets.manifest) {
		modules.push({
			name: "__STATIC_CONTENT_MANIFEST",
			filePath: undefined,
			content: JSON.stringify(workersSitesAssets.manifest),
			type: "text",
		});
	}

	const placement = parseConfigPlacement(config.placement);

	const main: CfModule = {
		name: mainModuleName,
		filePath: resolvedEntryPointPath,
		content: content,
		type: bundleType,
	};
	const worker: CfWorkerInit = {
		name: scriptName,
		main,
		migrations,
		exports,
		modules,
		containers: containerMetadata,
		sourceMaps,
		compatibility_date: compatibilityDate,
		compatibility_flags: compatibilityFlags,
		keepVars,
		// Never delete secret bindings when deploying. Inherit unchanged secrets
		// from the previous Worker Version, including secrets absent from config.
		keepSecrets: true,
		logpush: props.logpush,
		placement,
		tail_consumers: config.tail_consumers,
		streaming_tail_consumers: config.streaming_tail_consumers,
		limits: config.limits,
		annotations:
			props.tag || props.message
				? {
						"workers/message": props.message,
						"workers/tag": props.tag,
					}
				: undefined,
		assets:
			assetsOptions && assetsJwt
				? {
						jwt: assetsJwt,
						routerConfig: assetsOptions.routerConfig,
						assetConfig: assetsOptions.assetConfig,
						_redirects: assetsOptions._redirects,
						_headers: assetsOptions._headers,
						run_worker_first: assetsOptions.run_worker_first,
					}
				: undefined,
		observability: config.observability,
		cache: config.cache,
		package_dependencies:
			config.dependencies_instrumentation?.enabled !== false && projectRoot
				? await collectPackageDependencies(
						projectRoot,
						config.dependencies_instrumentation?.exclude_packages
					)
				: undefined,
	};

	const sourceMapSize = worker.sourceMaps?.reduce(
		(acc, m) => acc + m.content.length,
		0
	);

	const bundleSize = await getSize([...modules, { content }]);
	printBundleSize(bundleSize);

	// We can use the new versions/deployments APIs if we:
	// * are uploading a worker that already exists
	// * aren't a dispatch namespace deploy
	// * aren't a service Worker
	// * we don't have DO migrations or Durable Object `exports`.
	//   Worker exports do not apply lifecycle changes, so they can use this path.
	// * we aren't an fpw
	// * not a container worker
	const canUseNewVersionsDeploymentsApi =
		workerExists &&
		props.dispatchNamespace === undefined &&
		format === "modules" &&
		migrations === undefined &&
		!hasDurableObjectExports(config.exports) &&
		!config.first_party_worker &&
		props.containers.source === undefined &&
		// Rollout skip can recover Container metadata absent from local config.
		containerMetadata === undefined;
	if (!canUseNewVersionsDeploymentsApi) {
		worker.code_update_strategy = props.durableObjectsCodeUpdateStrategy;
	}

	let workerBundle: FormData;
	const dockerPath = getDockerPath();

	if (isDryRun) {
		workerBundle = createWorkerUploadForm(
			worker,
			addWorkersSitesBindings(
				bindings ?? {},
				workersSitesAssets.namespace,
				workersSitesAssets.manifest,
				format
			),
			{
				dryRun: true,
				unsafe: config.unsafe,
			}
		);

		printBindings(bindings, {
			log: logger.log,
			tailConsumers: config.tail_consumers,
			streamingTailConsumers: config.streaming_tail_consumers,
			containers: props.containers.source,
			warnIfNoBindings: true,
			unsafeMetadata: config.unsafe?.metadata,
		});
	} else {
		assert(accountId, "Missing accountId");
		async function verifyTrafficSplitHasNotChanged(targetAccountId: string) {
			const currentDeployment = await getLatestDeploymentForOverwrite(
				config,
				targetAccountId,
				scriptName
			);
			if (
				getActiveTrafficSplit(currentDeployment) &&
				currentDeployment?.id !== latestDeployment?.id
			) {
				throw new UserError(
					`A different traffic split became active while deploying. No traffic was changed by this deploy. Rerun \`${options.deployCommand}\` to review the current rollout.`,
					{ telemetryMessage: "deploy active traffic split changed" }
				);
			}
		}
		const shouldRecheckTrafficSplit =
			options.confirmTrafficSplitReplacement && !props.dispatchNamespace;
		let provisionBindingsResult:
			| Awaited<ReturnType<typeof provisionBindings>>
			| undefined;

		if (assetsOptions?.routerConfig.has_user_worker === false) {
			logger.debug("skipping provisioning on assets-only project");
		} else if (props.resourcesProvision) {
			provisionBindingsResult = await provisionBindings(
				bindings ?? {},
				accountId,
				scriptName,
				props.experimentalAutoCreate,
				config,
				{
					skipConfigWriteback: props.skipProvisioningConfigWriteback,
					d1ListCommand: options.d1ListCommand,
					d1DeleteCommand: options.d1DeleteCommand,
					provisioningRecovery: options.provisioningRecovery,
					dispatchNamespace: props.dispatchNamespace,
				}
			);
		}

		workerBundle = createWorkerUploadForm(
			worker,
			addWorkersSitesBindings(
				bindings ?? {},
				workersSitesAssets.namespace,
				workersSitesAssets.manifest,
				format
			),
			{
				unsafe: config.unsafe,
			}
		);

		let bindingsPrinted = false;

		// Upload the script so it has time to propagate.
		try {
			let result: {
				id: string | null;
				etag: string | null;
				pipeline_hash: string | null;
				mutable_pipeline_id: string | null;
				deployment_id: string | null;
				startup_time_ms?: number;
			};

			// If we're using the new APIs, first upload the version
			if (canUseNewVersionsDeploymentsApi) {
				// Upload new version
				const versionResult = await retryOnAPIFailure(
					async () =>
						fetchResult<ApiVersion>(
							config,
							`/accounts/${accountId}/workers/scripts/${scriptName}/versions`,
							{
								method: "POST",
								body: workerBundle,
								headers: {
									...exportsHeaders,
									...(props.sendMetrics && { metricsEnabled: "true" }),
								},
							},
							new URLSearchParams({ bindings_inherit: "strict" })
						),
					logger
				);

				// Deploy new version to 100%
				const versionMap = new Map<VersionId, Percentage>();
				versionMap.set(versionResult.id, 100);
				const unsafeMetadata = config.unsafe?.metadata;
				const codeUpdateStrategy =
					unsafeMetadata !== undefined &&
					"code_update_strategy" in unsafeMetadata
						? unsafeMetadata.code_update_strategy
						: props.durableObjectsCodeUpdateStrategy;
				if (shouldRecheckTrafficSplit) {
					await verifyTrafficSplitHasNotChanged(accountId);
				}
				await createDeployment(
					config,
					accountId,
					scriptName,
					versionMap,
					props.message,
					undefined,
					codeUpdateStrategy
				);

				// Update service and environment tags when using environments
				const nextTags = applyServiceAndEnvironmentTags(config, tags);

				try {
					// Update tail consumers, logpush, and observability settings
					await patchNonVersionedScriptSettings(config, accountId, scriptName, {
						tail_consumers: worker.tail_consumers,
						logpush: worker.logpush,
						// If the user hasn't specified observability assume that they want it disabled if they have it on.
						// This is a no-op in the event that they don't have observability enabled, but will remove observability
						// if it has been removed from their Wrangler configuration file
						observability: worker.observability ?? { enabled: false },
						tags: nextTags,
					});
				} catch {
					warnOnErrorUpdatingServiceAndEnvironmentTags();
				}

				result = {
					id: null, // fpw - ignore
					etag: versionResult.resources.script.etag,
					pipeline_hash: null, // fpw - ignore
					mutable_pipeline_id: null, // fpw - ignore
					deployment_id: versionResult.id, // version id not deployment id but easier to adapt here
					startup_time_ms: versionResult.startup_time_ms,
				};
			} else {
				const uploadResult = await retryOnAPIFailure(async () => {
					if (shouldRecheckTrafficSplit) {
						await verifyTrafficSplitHasNotChanged(accountId);
					}
					return fetchResult<{
						id: string | null;
						etag: string | null;
						pipeline_hash: string | null;
						mutable_pipeline_id: string | null;
						deployment_id: string | null;
						startup_time_ms: number;
						tag?: string;
						exports_reconciliation?: ExportsReconciliationResult;
					}>(
						config,
						workerUrl,
						{
							method: "PUT",
							body: workerBundle,
							headers: {
								...exportsHeaders,
								...(props.sendMetrics && { metricsEnabled: "true" }),
							},
						},
						new URLSearchParams({
							// pass excludeScript so the whole body of the
							// script doesn't get included in the response
							excludeScript: "true",
							bindings_inherit: "strict",
						})
					);
				}, logger);
				result = uploadResult;
				uploadedWorkerTag ??= uploadResult.tag ?? null;
				if (uploadResult.exports_reconciliation) {
					renderExportsReconciliationSuccess(
						uploadResult.exports_reconciliation
					);
				}

				// Update service and environment tags when using environments
				const nextTags = applyServiceAndEnvironmentTags(config, tags);
				if (!tagsAreEqual(tags, nextTags)) {
					try {
						await patchNonVersionedScriptSettings(
							config,
							accountId,
							scriptName,
							{
								tags: nextTags,
							}
						);
					} catch {
						warnOnErrorUpdatingServiceAndEnvironmentTags();
					}
				}
			}

			if (result.startup_time_ms) {
				logger.log("Worker Startup Time:", result.startup_time_ms, "ms");
			}
			bindingsPrinted = true;

			printBindings(bindings, {
				log: logger.log,
				tailConsumers: config.tail_consumers,
				streamingTailConsumers: config.streaming_tail_consumers,
				containers: props.containers.source,
				unsafeMetadata: config.unsafe?.metadata,
			});
			provisionBindingsResult?.warnOnSkippedProvisioning();

			versionId = parseNonHyphenedUuid(result.deployment_id);

			if (config.first_party_worker) {
				// Print some useful information returned after publishing
				// Not all fields will be populated for every worker
				// These fields are likely to be scraped by tools, so do not rename
				if (result.id) {
					logger.log("Worker ID: ", result.id);
				}
				if (result.etag) {
					logger.log("Worker ETag: ", result.etag);
				}
				if (result.pipeline_hash) {
					logger.log("Worker PipelineHash: ", result.pipeline_hash);
				}
				if (result.mutable_pipeline_id) {
					logger.log(
						"Worker Mutable PipelineID (Development ONLY!):",
						result.mutable_pipeline_id
					);
				}
			}
		} catch (err) {
			if (!bindingsPrinted) {
				printBindings(bindings, {
					log: logger.log,
					tailConsumers: config.tail_consumers,
					streamingTailConsumers: config.streaming_tail_consumers,
					containers: props.containers.source,
					unsafeMetadata: config.unsafe?.metadata,
				});
			}

			// Reconciliation errors include structured per-class details.
			if (
				err instanceof APIError &&
				err.code === EXPORTS_RECONCILIATION_ERROR_CODE &&
				isExportsReconciliationErrorDetails(err.meta?.details)
			) {
				err.preventReport();
				throw new UserError(
					renderExportsReconciliationError(err.meta.details),
					{ telemetryMessage: "deploy do exports reconciliation failed" }
				);
			}

			// Workflow exports are provisioned on deploy, so this can come back here
			// as well as from `triggers deploy`.
			if (
				err instanceof APIError &&
				err.code === WORKFLOW_CRON_REQUIRES_PAID_PLAN_CODE
			) {
				err.preventReport();
				throw new UserError(
					`A Workflow has "schedules" configured, but scheduled Workflows require a paid Workers plan.`,
					{
						cause: err,
						telemetryMessage: "deploy workflow cron requires paid plan",
					}
				);
			}

			const message = await helpIfErrorIsSizeOrScriptStartup(
				err,
				dependencies,
				workerBundle,
				projectRoot,
				// eslint-disable-next-line @typescript-eslint/no-deprecated -- compatibility callback for existing deploy-helpers consumers
				options.analyseBundle
			);
			if (message !== null) {
				logger.error(message);
			}

			handleMissingSecretsError(err, config, {
				type: "deploy",
				workerExists,
				secretPutCommand: options.secretPutCommand,
				uploadCommand: options.deployCommand,
			});

			// Apply source mapping to validation startup errors if possible
			if (
				err instanceof APIError &&
				"code" in err &&
				err.code === 10021 /* validation error */ &&
				err.notes.length > 0
			) {
				err.preventReport();

				if (
					err.notes[0].text ===
					"binding DB of type d1 must have a valid `id` specified [code: 10021]"
				) {
					throw new UserError(
						`You must use a real database in the database_id configuration. You can find your databases using '${options.d1ListCommand}', or read how to develop locally with D1 here: https://developers.cloudflare.com/d1/configuration/local-development`,
						{ telemetryMessage: "deploy d1 database binding invalid id" }
					);
				}

				const maybeNameToFilePath = (moduleName: string) => {
					// If this is a service worker, always return the entrypoint path.
					// Service workers can't have additional JavaScript modules.
					if (bundleType === "commonjs") {
						return resolvedEntryPointPath;
					}
					// Similarly, if the name matches the entrypoint, return its path
					if (moduleName === mainModuleName) {
						return resolvedEntryPointPath;
					}
					// Otherwise, return the file path of the matching module (if any)
					for (const module of modules) {
						if (moduleName === module.name) {
							return module.filePath;
						}
					}
				};
				const retrieveSourceMap: RetrieveSourceMapFunction = (moduleName) =>
					maybeRetrieveFileSourceMap(maybeNameToFilePath(moduleName));

				err.notes[0].text = getSourceMappedString(
					err.notes[0].text,
					retrieveSourceMap
				);
			}

			throw err;
		}
	}
	if (props.outfile) {
		// we're using a custom output file,
		// so let's first ensure it's parent directory exists
		mkdirSync(path.dirname(props.outfile), { recursive: true });

		const serializedFormData = await new Response(workerBundle).arrayBuffer();

		writeFileSync(props.outfile, Buffer.from(serializedFormData));
	}

	if (isDryRun) {
		logger.log(`--dry-run: exiting now.`);
		return { versionId, workerTag, bundleSize };
	}

	const uploadMs = Date.now() - start;

	logger.log("Uploaded", workerName, formatTime(uploadMs));

	if (shouldDeployContainers) {
		assert(versionId && accountId);
		initContainersSharedContext({
			logger,
			fetchPagedListResult,
			fetchResult,
		});
		const containerDeployments: ResolvedContainerDeployment[] = [];
		for (const container of normalisedContainerConfig) {
			if ("dockerfile" in container) {
				const builtImage = builtContainerImages.find(
					(image) => image.container === container
				);
				assert(
					builtImage,
					"Expected container image to be built before upload"
				);
				containerDeployments.push({
					container,
					imageRef: await pushBuiltContainerImage(
						builtImage,
						versionId,
						dockerPath,
						accountId,
						config
					),
				});
			} else {
				containerDeployments.push({
					container,
					imageRef: { newTag: container.image_uri },
				});
			}
		}
		await deployContainers(
			{ ...config, containers: props.containers.source },
			containerDeployments,
			{
				versionId,
				accountId,
				scriptName,
				dispatchNamespace: props.dispatchNamespace,
				configFileName: options.configFileName,
				observabilityTargetPercentageField:
					options.observabilityTargetPercentageField,
				observabilityTargetCountField: options.observabilityTargetCountField,
			}
		);
	}
	if (!skipContainerChanges && durableObjectContainerConfig.length > 0) {
		assert(versionId && accountId);
		try {
			await deployDurableObjectContainerApplications(
				config,
				durableObjectContainerConfig,
				{
					versionId,
					accountId,
					scriptName,
					dispatchNamespace: props.dispatchNamespace,
				}
			);
		} catch (error) {
			throw new UserError(
				`The Worker version was deployed, but its Durable Object-managed Container application settings were not fully applied. Re-run the same \`${options.deployCommand}\` command to retry and finish deployment.`,
				{
					telemetryMessage:
						"deploy durable object container application creation failed after deployment",
					cause: error,
				}
			);
		}
	}

	// An assets-only upload sends no bindings, whatever the config has.
	const uploadedBindings =
		assetsOptions?.routerConfig.has_user_worker === false ? {} : bindings;

	// Early exit for WfP since it doesn't need the below code
	if (props.dispatchNamespace !== undefined) {
		if (props.triggers?.length) {
			logger.warn(
				"Cron triggers are not supported with --dispatch-namespace and will be ignored."
			);
		}
		deployWfpUserWorker(props.dispatchNamespace, versionId);
		printOidcIdentity(uploadedBindings, accountId, uploadedWorkerTag);
		return { versionId, workerTag, assetUploadStats, bundleSize };
	}
	assert(accountId);
	// deploy triggers
	const targets = await triggersDeploy({
		config,
		accountId,
		scriptName,
		workerTag,
		crons: props.triggers,
		firstDeploy: !workerExists,
		routes: props.routes,
		validated: true,
		dryRun: false,
		queueCreateCommand: options.queueCreateCommand,
		workersDevConfigFieldName: options.workersDevConfigFieldName,
		workersDevConfigAssignment: options.workersDevConfigAssignment,
		previewUrlsConfigFieldName: options.previewUrlsConfigFieldName,
		previewUrlsConfigAssignment: options.previewUrlsConfigAssignment,
	});

	// Before the Images update, which can throw after the Worker is deployed.
	printOidcIdentity(uploadedBindings, accountId, uploadedWorkerTag);

	await applyImagesUrlTransformations(
		config,
		accountId,
		scriptName,
		options.deployCommand
	);

	logger.log("Current Version ID:", versionId);

	return {
		sourceMapSize,
		versionId,
		workerTag,
		assetUploadStats,
		targets: targets ?? [],
		bundleSize,
	};
}
