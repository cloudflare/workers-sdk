import assert from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { blue, gray } from "@cloudflare/cli-shared-helpers/colors";
import {
	APIError,
	formatTime,
	ParseError,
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
import { fetchResult, logger } from "../shared/context";
import { getWorkerSubdomain } from "../triggers/subdomain";
import { resolveAssetOptions, syncAssets } from "./helpers/assets";
import { renderBindingDependsOnExportError } from "./helpers/binding-depends-on-export";
import {
	getSize,
	printBundleSize,
	type BundleSize,
} from "./helpers/bundle-reporter";
import { getContainerMetadata } from "./helpers/container-metadata";
import { createWorkerUploadForm } from "./helpers/create-worker-upload-form";
import {
	deployDurableObjectContainerApplications,
	prepareDurableObjectContainerApplications,
} from "./helpers/durable-object-container-applications";
import {
	applyServiceAndEnvironmentTags,
	tagsAreEqual,
	warnOnErrorUpdatingServiceAndEnvironmentTags,
} from "./helpers/environments";
import { ACTOR_BINDING_DEPENDS_ON_EXPORT_CODE } from "./helpers/error-codes";
import { resolveExportsUploadPayload } from "./helpers/exports";
import { helpIfErrorIsSizeOrScriptStartup } from "./helpers/friendly-validator-errors";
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
import { patchNonVersionedScriptSettings } from "./helpers/versions-api";
import type {
	ContainerlessConfig,
	VersionsUploadProps,
	WorkerBuildResult,
} from "../shared/types";
import type { AssetUploadStats } from "./helpers/assets";
import type { ProvisioningRecovery } from "./helpers/provision-bindings";
import type { RetrieveSourceMapFunction } from "./helpers/sourcemap";
import type { CfWorkerInit } from "@cloudflare/workers-utils";
import type { FormData } from "undici";

export type VersionsUploadOptions = {
	deployCommand: string;
	versionsUploadCommand: string;
	versionsDeployCommand: string;
	triggersDeployCommand: string;
	d1ListCommand: string;
	d1DeleteCommand: string;
	provisioningRecovery?: ProvisioningRecovery;
	queueCreateCommand: (queueName: string) => string;
	versionsSecretPutCommand: string;
	/**
	 * @deprecated Startup profiling is provided by deploy-helpers automatically.
	 */
	analyseBundle?: (
		workerBundle: string | FormData
	) => Promise<Record<string, unknown>>;
};

type VersionsUploadResult = {
	versionId: string | null;
	workerTag: string | null;
	assetUploadStats?: AssetUploadStats;
	versionPreviewUrl?: string | undefined;
	versionPreviewAliasUrl?: string | undefined;
	bundleSize?: BundleSize;
};

export default async function versionsUpload(
	props: VersionsUploadProps,
	config: ContainerlessConfig,
	buildResult: WorkerBuildResult,
	options: VersionsUploadOptions
): Promise<VersionsUploadResult> {
	// DO NOT put anything in this function, this is just a thin wrapper to call writeOutput at the end

	const result = await uploadWorkerVersion(props, config, buildResult, options);

	writeOutput({
		type: "version-upload",
		version: 1,
		worker_name: props.name ?? null,
		worker_tag: result.workerTag,
		version_id: result.versionId,
		preview_url: result.versionPreviewUrl,
		preview_alias_url: result.versionPreviewAliasUrl,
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

async function uploadWorkerVersion(
	props: VersionsUploadProps,
	config: ContainerlessConfig,
	buildResult: WorkerBuildResult,
	options: VersionsUploadOptions
): Promise<VersionsUploadResult> {
	const { entry, compatibilityDate, compatibilityFlags, keepVars, accountId } =
		props;

	const assetsOptions = resolveAssetOptions(props, config);

	// Any validation that does not require API calls should go in validateWorkerProps()
	const { name } = validateWorkerProps(
		props,
		config,
		options.versionsUploadCommand
	);

	// any validation that DOES require API calls should go in preUploadApiChecks()
	const { workerTag, tags, aborted } = await preUploadApiChecks(
		props,
		config,
		options.queueCreateCommand
	);
	if (aborted) {
		return { versionId: null, workerTag };
	}

	let versionId: string | null = null;
	const scriptName = name;

	const start = Date.now();
	const workerName = scriptName;
	const workerUrl = `/accounts/${accountId}/workers/scripts/${scriptName}`;

	const projectRoot = entry.projectRoot;

	let hasPreview = false;

	const {
		modules,
		dependencies,
		resolvedEntryPointPath,
		bundleType,
		content,
		sourceMaps,
	} = buildResult;
	const bindings = getBindings(config);

	// Vars from the CLI (--var) are hidden so their values aren't logged to the terminal
	for (const [bindingName, value] of Object.entries(props.cliVars)) {
		bindings[bindingName] = {
			type: "plain_text",
			value,
			hidden: true,
		};
	}

	// Resolve which Durable Object lifecycle payload to forward — either
	// the legacy `migrations` steps or the declarative `exports` map. The
	// server's versions POST controller persists `exports` on the new
	// script_version row with `SkipDeploy:true`, so reconciliation is
	// deferred to the subsequent deploy (either `wrangler deploy` or
	// `wrangler versions deploy <id>`).
	const {
		migrations,
		exports,
		headers: exportsHeaders,
	} = await resolveExportsUploadPayload({
		scriptName,
		isDryRun: props.dryRun,
		accountId,
		config,
		dispatchNamespace: undefined,
	});
	if (migrations !== undefined) {
		throw new UserError(
			`This Worker has a pending Durable Object migration, which cannot be applied by \`${options.versionsUploadCommand}\`. Durable Object migrations must be applied with \`${options.deployCommand}\`. Run \`${options.deployCommand}\` to apply the migration, then retry \`${options.versionsUploadCommand}\`.`,
			{ telemetryMessage: "versions upload pending durable object migration" }
		);
	}
	const durableObjectContainerConfig = getDurableObjectContainerApps(
		props.containers.source
	);

	const preparedContainerImages =
		await prepareDurableObjectContainerApplications(
			config,
			durableObjectContainerConfig,
			props.containers.durableObjects.builtImages,
			{
				accountId,
				dryRun: Boolean(props.dryRun),
				scriptName,
				requireExistingImageLessApplications: true,
				deployCommand: options.deployCommand,
				versionsUploadCommand: options.versionsUploadCommand,
			}
		);

	// Upload assets if assets is being used
	const assetsUploadResult =
		assetsOptions && !props.dryRun
			? await syncAssets(config, accountId, assetsOptions.directory, scriptName)
			: undefined;
	const assetsJwt = assetsUploadResult?.jwt;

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

	addRequiredSecretsInheritBindings(config, bindings, { type: "upload" });

	const placement = parseConfigPlacement(config.placement);

	const entryPointName = path.basename(resolvedEntryPointPath);
	const main = {
		name: entryPointName,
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
		containers: getContainerMetadata(
			props.containers.source,
			preparedContainerImages,
			{ exports: config.exports }
		),
		sourceMaps,
		compatibility_date: compatibilityDate,
		compatibility_flags: compatibilityFlags,
		keepVars,
		// we never delete secret bindings when uploading, even if we are setting secrets from a file
		// so inherit all unchanged secrets from the previous Worker Version
		keepSecrets: true,
		placement,
		tail_consumers: config.tail_consumers,
		limits: config.limits,
		annotations: {
			"workers/message": props.message,
			"workers/tag": props.tag,
			"workers/alias": props.previewAlias,
		},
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
		logpush: undefined, // logpush and observability are non-versioned settings
		observability: undefined,
		cache: config.cache, // cache is a versioned setting
		package_dependencies:
			config.dependencies_instrumentation?.enabled !== false && projectRoot
				? await collectPackageDependencies(
						projectRoot,
						config.dependencies_instrumentation?.exclude_packages
					)
				: undefined,
	};

	const bundleSize = await getSize([...modules, { content }]);
	printBundleSize(bundleSize);

	let workerBundle: FormData;

	if (props.dryRun) {
		workerBundle = createWorkerUploadForm(worker, bindings, {
			dryRun: true,
			unsafe: config.unsafe,
		});
		printBindings(bindings, {
			log: logger.log,
			tailConsumers: config.tail_consumers,
			streamingTailConsumers: config.streaming_tail_consumers,
			unsafeMetadata: config.unsafe?.metadata,
		});
	} else {
		assert(accountId, "Missing accountId");
		let provisionBindingsResult:
			| Awaited<ReturnType<typeof provisionBindings>>
			| undefined;
		if (assetsOptions?.routerConfig.has_user_worker === false) {
			logger.debug("skipping provisioning on assets-only project");
		} else if (props.resourcesProvision) {
			provisionBindingsResult = await provisionBindings(
				bindings,
				accountId,
				scriptName,
				props.experimentalAutoCreate,
				config,
				{
					skipConfigWriteback: props.skipProvisioningConfigWriteback,
					d1ListCommand: options.d1ListCommand,
					d1DeleteCommand: options.d1DeleteCommand,
					provisioningRecovery: options.provisioningRecovery,
				}
			);
		}
		workerBundle = createWorkerUploadForm(worker, bindings, {
			unsafe: config.unsafe,
		});

		let bindingsPrinted = false;

		// Upload the version.
		try {
			const result = await retryOnAPIFailure(
				async () =>
					fetchResult<{
						id: string;
						startup_time_ms: number;
						metadata: {
							has_preview: boolean;
						};
					}>(
						config,
						`${workerUrl}/versions`,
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

			logger.log("Worker Startup Time:", result.startup_time_ms, "ms");
			bindingsPrinted = true;
			printBindings(bindings, {
				log: logger.log,
				tailConsumers: config.tail_consumers,
				streamingTailConsumers: config.streaming_tail_consumers,
				unsafeMetadata: config.unsafe?.metadata,
			});
			provisionBindingsResult?.warnOnSkippedProvisioning();
			versionId = result.id;
			hasPreview = result.metadata.has_preview;
		} catch (err) {
			if (!bindingsPrinted) {
				printBindings(bindings, {
					log: logger.log,
					tailConsumers: config.tail_consumers,
					streamingTailConsumers: config.streaming_tail_consumers,
					unsafeMetadata: config.unsafe?.metadata,
				});
			}

			// A binding references a DO class declared in `exports` but not yet
			// provisioned. Declarative `exports` reconcile at deploy time, so
			// the namespace can't exist when the version is merely uploaded.
			// EWC's message already spells out the remediation, so surface it
			// verbatim (stripping the trailing ` [code: N]` the cfetch layer
			// appended) rather than the generic upload failure.
			if (
				err instanceof APIError &&
				err.code === ACTOR_BINDING_DEPENDS_ON_EXPORT_CODE
			) {
				err.preventReport();
				const serverMessage =
					err.notes[0]?.text
						.replace(` [code: ${ACTOR_BINDING_DEPENDS_ON_EXPORT_CODE}]`, "")
						.trim() ?? "";
				throw new UserError(renderBindingDependsOnExportError(serverMessage), {
					telemetryMessage:
						"versions upload binding depends on unprovisioned export",
				});
			}

			const message = await helpIfErrorIsSizeOrScriptStartup(
				err,
				dependencies,
				workerBundle,
				projectRoot,
				// eslint-disable-next-line @typescript-eslint/no-deprecated -- compatibility callback for existing deploy-helpers consumers
				options.analyseBundle
			);
			if (message) {
				logger.error(message);
			}

			handleMissingSecretsError(err, config, {
				type: "upload",
				secretPutCommand: options.versionsSecretPutCommand,
				uploadCommand: options.versionsUploadCommand,
			});

			// Apply source mapping to validation startup errors if possible
			if (
				err instanceof ParseError &&
				"code" in err &&
				err.code === 10021 /* validation error */ &&
				err.notes.length > 0
			) {
				const maybeNameToFilePath = (moduleName: string) => {
					// If this is a service worker, always return the entrypoint path.
					// Service workers can't have additional JavaScript modules.
					if (bundleType === "commonjs") {
						return resolvedEntryPointPath;
					}
					// Similarly, if the name matches the entrypoint, return its path
					if (moduleName === entryPointName) {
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

		// Update service and environment tags when using environments

		const nextTags = applyServiceAndEnvironmentTags(config, tags);
		if (!tagsAreEqual(tags, nextTags)) {
			try {
				await patchNonVersionedScriptSettings(config, accountId, scriptName, {
					tags: nextTags,
				});
			} catch {
				warnOnErrorUpdatingServiceAndEnvironmentTags();
			}
		}
	}
	if (props.outfile) {
		// we're using a custom output file,
		// so let's first ensure it's parent directory exists
		mkdirSync(path.dirname(props.outfile), { recursive: true });

		const serializedFormData = await new Response(workerBundle).arrayBuffer();

		writeFileSync(props.outfile, Buffer.from(serializedFormData));
	}

	if (props.dryRun) {
		logger.log(`--dry-run: exiting now.`);
		return { versionId, workerTag, bundleSize };
	}
	assert(accountId);
	// Declarative exports are reconciled only when this version is deployed, so
	// only migration-managed namespaces can be resolved during version upload.
	if (
		!hasDurableObjectExports(config.exports) &&
		durableObjectContainerConfig.length > 0
	) {
		assert(versionId);
		await deployDurableObjectContainerApplications(
			config,
			durableObjectContainerConfig.filter(
				(container) => Object.keys(container.images ?? {}).length > 0
			),
			{
				versionId,
				accountId,
				scriptName,
				updateExisting: false,
			}
		);
	}

	const uploadMs = Date.now() - start;

	logger.log("Uploaded", workerName, formatTime(uploadMs));
	logger.log("Worker Version ID:", versionId);

	let versionPreviewUrl: string | undefined = undefined;
	let versionPreviewAliasUrl: string | undefined = undefined;

	if (versionId && hasPreview) {
		const workerSubdomain = await getWorkerSubdomain(
			config,
			accountId,
			workerName
		);

		if (
			workerSubdomain.previews_enabled &&
			workerSubdomain.preview_url_suffix
		) {
			const shortVersion = versionId.slice(0, 8);
			// The API-provided suffix includes the leading "-" separator.
			versionPreviewUrl = `https://${shortVersion}${workerSubdomain.preview_url_suffix}`;
			logger.log(`Version Preview URL: ${versionPreviewUrl}`);

			if (props.previewAlias) {
				versionPreviewAliasUrl = `https://${props.previewAlias}${workerSubdomain.preview_url_suffix}`;
				logger.log(`Version Preview Alias URL: ${versionPreviewAliasUrl}`);
			}
		} else if (
			config.preview_urls === true &&
			!workerSubdomain.previews_enabled
		) {
			// `versions upload` reads the Worker's subdomain settings but never
			// applies them, so a newly enabled `preview_urls` stays off until a
			// command that runs the trigger deploy does.
			logger.warn(
				"This version has no preview URL, although `preview_urls` is enabled in your configuration, because Preview URLs are disabled for this Worker. " +
					`\`${options.versionsUploadCommand}\` does not apply that setting; run \`${options.triggersDeployCommand}\` or \`${options.deployCommand}\` to turn them on.`
			);
		}
	} else if (versionId && config.preview_urls === true) {
		// The API reports `has_preview: false` without a reason. The documented
		// one is a Worker that implements a Durable Object (including Containers
		// and Sandboxes), which never gets Version URLs.
		logger.warn(
			"This version has no preview URL, although `preview_urls` is enabled in your configuration. " +
				"Version URLs are not generated for Workers that implement a Durable Object, including Containers and Sandboxes: " +
				"https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/#limitations"
		);
	}

	const cmdVersionsDeploy = blue(options.versionsDeployCommand);
	const cmdTriggersDeploy = blue(options.triggersDeployCommand);
	logger.info(
		gray(`
To deploy this version to production traffic use the command ${cmdVersionsDeploy}

Changes to non-versioned settings (config properties 'logpush' or 'tail_consumers') take effect after your next deployment using the command ${cmdVersionsDeploy}

Changes to triggers (routes, custom domains, cron schedules, etc) must be applied with the command ${cmdTriggersDeploy}
`)
	);

	return {
		versionId,
		workerTag,
		assetUploadStats: assetsUploadResult?.assetUploadStats,
		versionPreviewUrl,
		versionPreviewAliasUrl,
		bundleSize,
	};
}
