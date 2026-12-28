import assert from "node:assert";
import {
	DEFAULT_COMPAT_DATE,
	isNonInteractiveOrCI,
	UserError,
} from "@cloudflare/workers-utils";
import {
	configFileName,
	experimental_patchConfig,
	formatConfigSnippet,
	isDurableObjectContainerApp,
	resolveContainerClassName,
} from "@cloudflare/workers-utils/config";
import { confirm, fetchResult, logger } from "../../shared/context";
import { partitionRoutes } from "../../shared/partition-routes";
import {
	getSubdomainValues,
	validateEventTriggerTargets,
} from "../../triggers/deploy";
import { ensureQueuesExistByConfig } from "../../triggers/queue-consumers";
import { getWorkersDevSubdomainIfAccessible } from "../../triggers/subdomain";
import { checkRemoteSecretsOverride } from "./check-remote-secrets-override";
import { checkWorkflowConflicts } from "./check-workflow-conflicts";
import { getConfigPatch, getRemoteConfigDiff } from "./config-diffs";
import { getDeployConfirmFunction } from "./deploy-confirm";
import { downloadWorkerConfig } from "./download-worker-config";
import { verifyWorkerMatchesCITag } from "./match-tag";
import {
	validateDispatchNamespaceWorkflowTypes,
	validateExternalWorkflowSettings,
	validateOwnedWorkflowDeclarations,
} from "./owned-workflows";
import { validateRoutes } from "./validate-routes";
import { isWorkerNotFoundError } from "./worker-not-found-error";
import type {
	ContainerlessConfig,
	DeployProps,
	VersionsUploadProps,
} from "../../shared/types";
import type {
	AssetsOptions,
	ServiceMetadataRes,
} from "@cloudflare/workers-utils";
import type { RawConfig } from "@cloudflare/workers-utils/config";

/**
 *
 * Any validation of props (merged args and config) that does not require API calls
 * should go here, and NOT inline in deploy() or versionsUpload()
 *
 * The order should be:
 * 1. generic validation checks
 * 2. deploy or versions upload specific checks
 */
type ValidateWorkerPropsInput =
	| (DeployProps & { assetsOptions?: AssetsOptions })
	| VersionsUploadProps;

export function validateWorkerProps<T extends ValidateWorkerPropsInput>(
	props: T,
	config: ContainerlessConfig,
	command: string
): T & { name: string } {
	const { name, compatibilityDate } = props;
	const { format } = props.entry;
	if (!name) {
		throw new UserError(
			`You need to provide the name of your worker. Either pass it as a cli arg with --name <name> or in your config file as ${formatConfigSnippet({ name: "<name>" }, config.userConfigPath)}`,
			{
				telemetryMessage:
					props.command === "deploy"
						? "deploy command missing worker name"
						: "versions upload missing worker name",
			}
		);
	}

	if (!compatibilityDate) {
		const compatibilityDateStr = DEFAULT_COMPAT_DATE;
		throw new UserError(
			`A compatibility_date is required when uploading a Worker. Add the following to your ${configFileName(config.configPath, config.userConfigPath)} file:
    \`\`\`
    ${formatConfigSnippet({ compatibility_date: compatibilityDateStr }, config.configPath, false)}
    \`\`\`
    Or you could pass it in your terminal as \`--compatibility-date ${compatibilityDateStr}\`
See https://developers.cloudflare.com/workers/platform/compatibility-dates for more information.`,
			{
				telemetryMessage:
					props.command === "deploy"
						? "missing compatibility date when deploying"
						: "versions upload missing compatibility date",
			}
		);
	}

	if (config.wasm_modules && format === "modules") {
		throw new UserError(
			"You cannot configure [wasm_modules] with an ES module worker. Instead, import the .wasm module directly in your code",
			{ telemetryMessage: "wasm_modules with es module worker" }
		);
	}

	if (config.text_blobs && format === "modules") {
		throw new UserError(
			`You cannot configure [text_blobs] with an ES module worker. Instead, import the file directly in your code, and optionally configure \`[rules]\` in your ${configFileName(config.configPath, config.userConfigPath)} file`,
			{ telemetryMessage: "text_blobs with es module worker" }
		);
	}

	if (config.data_blobs && format === "modules") {
		throw new UserError(
			`You cannot configure [data_blobs] with an ES module worker. Instead, import the file directly in your code, and optionally configure \`[rules]\` in your ${configFileName(config.configPath, config.userConfigPath)} file`,
			{ telemetryMessage: "data_blobs with es module worker" }
		);
	}

	validateOwnedWorkflowDeclarations(config, name);

	const deprecatedContainers = props.containers.source?.filter((container) => {
		// Match the default and unsafe override applied to the application request.
		const policy =
			container.unsafe && "scheduling_policy" in container.unsafe
				? container.unsafe.scheduling_policy
				: (container.scheduling_policy ?? "default");
		return policy === "default";
	});
	if (deprecatedContainers?.length) {
		const applications = deprecatedContainers.map((container) => {
			const className = resolveContainerClassName(container, config.exports);
			return `  - ${container.name ?? className}${className ? ` (class: ${className})` : ""}`;
		});
		logger.warn(
			[
				"DEPRECATED: Legacy container scheduling",
				"",
				`\`${command}\` detected deprecated scheduling in your configuration:`,
				...applications,
				"",
				"The default scheduling policy is assumed when no policy is specified.",
				"",
				"Migrate to Durable Object scheduling. Existing applications need",
				"code changes and a replacement application; changing the setting alone will",
				"not migrate them.",
				"",
				"This warning does not block deployment.",
				"Migration guide: https://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/",
			].join("\n")
		);
	}

	if (props.command === "deploy") {
		validateEventTriggerTargets(config, name);
		if (props.dispatchNamespace === undefined) {
			// Dry runs also bundle projects whose real deploys ignore the older settings.
			validateExternalWorkflowSettings(
				config,
				name,
				props.dryRun ? ["type"] : undefined
			);
		} else {
			validateDispatchNamespaceWorkflowTypes(config);
		}
		const workersDevEnabled = getSubdomainValues(
			config.workers_dev,
			config.preview_urls,
			props.routes
		).workers_dev;
		validateRoutes(props.routes, props.assetsOptions, workersDevEnabled);
		assert(
			!config.site || config.site.bucket,
			"A [site] definition requires a `bucket` field with a path to the site's assets directory."
		);
		if (
			!props.isWorkersSite &&
			Boolean(props.legacyAssetPaths) &&
			format === "service-worker"
		) {
			throw new UserError(
				"You cannot use the service-worker format with an `assets` directory yet. For information on how to migrate to the module-worker format, see: https://developers.cloudflare.com/workers/learning/migrating-to-module-workers/",
				{ telemetryMessage: "deploy service worker assets unsupported" }
			);
		}
	} else {
		validateExternalWorkflowSettings(config, name, ["type"]);
		if (
			props.containers.source?.some(
				(container) => !isDurableObjectContainerApp(container)
			)
		) {
			logger.warn(
				`Your Worker has Containers configured. Container configuration changes (such as image, max_instances, etc.) will not be gradually rolled out with versions. These changes will only take effect after running \`deploy\`.`
			);
		}
	}

	return { ...props, name };
}

export type PreUploadApiChecksResult = {
	workerTag: string | null;
	tags: string[];
	workerExists: boolean;
	aborted: boolean;
};

/**
 *
 * Any validation that requires API calls should go here.
 * This is skipped on dry runs (for now)
 */
export async function preUploadApiChecks(
	props: DeployProps | VersionsUploadProps,
	config: ContainerlessConfig,
	queueCreateCommand: (queueName: string) => string
): Promise<PreUploadApiChecksResult> {
	const { accountId, name } = props;

	if (props.dryRun || !accountId || !name) {
		return {
			workerTag: null,
			tags: [],
			workerExists: true,
			aborted: false,
		};
	}

	await verifyWorkerMatchesCITag(
		config,
		accountId,
		name,
		config.configPath,
		config.userConfigPath
	);

	const deployConfirm = getDeployConfirmFunction({
		strictMode: props.strict,
		strictModeAbortMessage: props.strictModeAbortMessage,
	});

	// TODO: warn if git/hg has uncommitted changes
	let workerTag: string | null = null;
	let tags: string[] = []; // arbitrary metadata tags, not to be confused with script tag or annotations
	let workerExists = true;

	if (props.command === "deploy" && props.dispatchNamespace) {
		try {
			await fetchResult(
				config,
				`/accounts/${accountId}/workers/dispatch/namespaces/${props.dispatchNamespace}/scripts/${name}`
			);
		} catch (e) {
			if (
				typeof e === "object" &&
				e !== null &&
				"code" in e &&
				e.code === 10092
			) {
				workerExists = false;
			} else {
				throw e;
			}
		}
	} else {
		try {
			const serviceMetaData = await fetchResult<ServiceMetadataRes>(
				config,
				`/accounts/${accountId}/workers/services/${name}`
			);
			const {
				default_environment: { script },
			} = serviceMetaData;
			workerExists = Boolean(script);
			if (script) {
				workerTag = script.tag;
				tags = script.tags ?? tags;
			}

			// This non-interactive deploy could not prove the local project owns
			// the target Worker name (no config file names it, and the name was
			// either generated automatically or carried across by the
			// Pages-to-Workers delegation). A same-named remote Worker is a
			// probable collision rather than an intended redeploy, so abort instead
			// of silently overwriting it. Reuses the service-metadata fetch above;
			// the catch below only swallows not-found errors, so this UserError
			// propagates.
			if (props.command === "deploy" && props.failIfWorkerNameTaken) {
				throw new UserError(
					`A Worker named "${name}" already exists in your account. This deploy could not confirm that it should update that Worker, so it stopped instead of overwriting it. To update the existing Worker, add a ${configFileName(config.configPath, config.userConfigPath)} that names "${name}"; to deploy separately, use a different name.`,
					{ telemetryMessage: "deploy unverified worker name already exists" }
				);
			}

			if (script?.last_deployed_from === "dash") {
				// Trigger configuration is only changed by `deploy`, and only for
				// route categories present in the local configuration. Avoid requiring
				// unrelated route permissions just to compare versioned settings.
				const { routesOnly, customDomainsOnly } = partitionRoutes(
					props.command === "deploy" ? props.routes : []
				);
				const remoteWorkerConfig = await downloadWorkerConfig(
					config,
					name,
					props.entry.file,
					accountId,
					routesOnly.length > 0,
					customDomainsOnly.length > 0
				);

				const configForDiff =
					props.command === "deploy"
						? {
								...config,
								// We also want to include all the routes used for deployment
								routes: props.routes,
							}
						: config;

				const configDiff = getRemoteConfigDiff(
					remoteWorkerConfig,
					configForDiff
				);

				// If there are only additive changes (or no changes at all) there should be no problem,
				// just using the local config (and override the remote one) should be totally fine
				if (!configDiff.nonDestructive) {
					logger.warn(
						"The local configuration being used (generated from your local configuration file) differs from the remote configuration of your Worker set via the Cloudflare Dashboard:" +
							`\n${configDiff.diff}\n\n` +
							"Uploading the Worker will override the remote configuration with your local one."
					);
					if (!(await deployConfirm("Would you like to continue?"))) {
						if (
							// only patch if json/jsonc
							config.userConfigPath &&
							/\.jsonc?$/.test(config.userConfigPath) &&
							// skip the patch if we're in non-interactive mode and strict
							!(props.strict && isNonInteractiveOrCI()) &&
							(await confirm(
								"Would you like to update the local config file with the remote values?",
								{
									defaultValue: true,
									fallbackValue: true,
								}
							))
						) {
							const patchObj: RawConfig = getConfigPatch(
								configDiff.diff,
								props.env
							);

							experimental_patchConfig(config.userConfigPath, patchObj, false);
						}

						return { workerTag, tags, workerExists, aborted: true };
					}
				}
			} else if (script?.last_deployed_from === "api") {
				logger.warn(
					`You are about to upload a Worker that was last updated via the script API.\nEdits that have been made via the script API will be overridden by your local code and config.`
				);
				if (!(await deployConfirm("Would you like to continue?"))) {
					return { workerTag, tags, workerExists, aborted: true };
				}
			}
		} catch (e) {
			if (!isWorkerNotFoundError(e)) {
				throw e;
			}
			workerExists = false;
		}

		if (!workerExists && props.command === "versions upload") {
			throw new UserError(
				"You cannot upload a new version of a Worker that does not yet exist. Please run the `deploy` command first.",
				{ telemetryMessage: "versions upload worker not found" }
			);
		}
	}

	// A new Worker has no remote secrets to override.
	const remoteSecretsCheck = workerExists
		? await checkRemoteSecretsOverride(
				config,
				name,
				accountId,
				props.command === "deploy" ? props.dispatchNamespace : undefined
			)
		: undefined;

	if (remoteSecretsCheck?.override) {
		logger.warn(remoteSecretsCheck.deployErrorMessage);
		if (!(await deployConfirm("Would you like to continue?"))) {
			return { workerTag, tags, workerExists, aborted: true };
		}
	}

	const workflowCheck = await checkWorkflowConflicts(config, accountId, name);

	if (workflowCheck.hasConflicts) {
		logger.warn(workflowCheck.message);
		if (!(await deployConfirm("Do you want to continue?"))) {
			return { workerTag, tags, workerExists, aborted: true };
		}
	}

	await ensureQueuesExistByConfig(
		config,
		accountId,
		!props.resourcesProvision,
		name,
		queueCreateCommand
	);

	// Resolve whether this deploy will actually publish to workers.dev, using
	// the same logic as the triggers phase (`getSubdomainValues`): workers_dev
	// defaults to true only when there are no routes.
	const wantsWorkersDev =
		props.command === "deploy" &&
		props.dispatchNamespace === undefined &&
		getSubdomainValues(config.workers_dev, config.preview_urls, props.routes)
			.workers_dev;

	// A brand-new account has no workers.dev subdomain, and the worker upload
	// API rejects the first script upload with error 10063 until one exists.
	// Proactively fetch (and offer to register) the subdomain before uploading a
	// new Worker that targets workers.dev, so the user gets a clear prompt
	// instead of a cryptic API failure. We skip it for:
	//   - existing Workers (their account already has a subdomain),
	//   - dispatch namespace deploys, and
	//   - routes-only / `workers_dev: false` deploys, which don't publish to
	//     workers.dev and previously never required a subdomain (workflows on
	//     such deploys still get a correctly-worded prompt in the triggers phase).
	if (!workerExists && wantsWorkersDev) {
		await getWorkersDevSubdomainIfAccessible(config, accountId, {
			autoRegisterSubdomain: props.autoRegisterWorkersDevSubdomain,
			configPath: config.configPath,
		});
	}

	return { workerTag, tags, workerExists, aborted: false };
}
