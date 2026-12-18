import {
	cleanupBuiltImages,
	initContainersSharedContext,
} from "@cloudflare/containers-shared";
import {
	versionsUpload,
	type AssetUploadStats,
} from "@cloudflare/deploy-helpers";
import { getDockerPath } from "@cloudflare/workers-utils";
import { getDurableObjectContainerApps } from "@cloudflare/workers-utils/config";
import { fetchPagedListResult, fetchResult } from "../cfetch";
import { fillOpenAPIConfiguration } from "../cloudchamber/common";
import { containersScope } from "../containers";
import { createCommand } from "../core/create-command";
import { provisioningRecovery } from "../deploy/provisioning-recovery";
import { assertNotVoidProject } from "../deploy/void";
import { buildDurableObjectContainerImages } from "../deployment-bundle/build-container-images";
import { assertNoCloudflareBuildOutput } from "../deployment-bundle/cf-build-output-guard";
import {
	sharedDeployVersionsArgs,
	validateDeployVersionsArgs,
} from "../deployment-bundle/deploy-args";
import { buildWorker } from "../deployment-bundle/maybe-build-worker";
import {
	cleanupDestination,
	mergeVersionsUploadConfigArgs,
} from "../deployment-bundle/merge-config-args";
import { experimentalNewConfigArg } from "../experimental-config/cli-flag";
import { logger } from "../logger";
import * as metrics from "../metrics";
import { getScriptName } from "../utils/getScriptName";

export const versionsUploadCommand = createCommand({
	metadata: {
		description: "Uploads your Worker code and config as a new Version",
		owner: "Workers: Authoring and Testing",
		status: "stable",
	},
	positionalArgs: ["path"],
	args: {
		...experimentalNewConfigArg,
		...sharedDeployVersionsArgs,
		"preview-alias": {
			describe: "Name of an alias for this Worker version",
			type: "string",
			requiresArg: true,
		},
	},
	behaviour: {
		supportTemporary: true,
		useConfigRedirectIfAvailable: true,
		overrideExperimentalFlags: (args) => ({
			MULTIWORKER: false,
			RESOURCES_PROVISION: args.experimentalProvision ?? false,
			AUTOCREATE_RESOURCES: args.experimentalAutoCreate,
		}),
		warnIfMultipleEnvsConfiguredButNoneSpecified: true,
		suggestSkillsAfterHandler: true,
	},
	validateArgs(args) {
		validateDeployVersionsArgs(args, "versions upload");
	},
	handler: async function versionsUploadHandler(args, { config }) {
		// Runs before any build or upload work. `--dry-run` is exempt: it uploads
		// nothing, so there is no version to stop.
		if (!args.dryRun) {
			assertNoCloudflareBuildOutput(
				{
					config,
					explicitConfigPath: args.config,
					scriptPath: args.script,
				},
				"versions upload"
			);
		}
		await assertNotVoidProject(
			{
				config,
				explicitConfigPath: args.config,
				scriptPath: args.script,
				assetsPath: args.assets,
			},
			"versions upload"
		);

		// Merge CLI args with config (includes Sites validation and assets validation)
		const { props, buildProps } = await mergeVersionsUploadConfigArgs(
			args,
			config
		);
		let assetUploadStats: AssetUploadStats | undefined;

		try {
			// Derive workerNameOverridden by comparing pre-merge name with post-merge name
			const preMergeName = getScriptName(args, config);
			props.workerNameOverridden =
				props.name !== undefined && props.name !== preMergeName;

			const buildResult = await buildWorker(buildProps, config);

			initContainersSharedContext({
				logger,
				fetchPagedListResult,
				fetchResult,
			});
			props.containers.durableObjects.builtImages =
				await buildDurableObjectContainerImages(props, config);
			if (
				!props.dryRun &&
				getDurableObjectContainerApps(props.containers.source).length > 0
			) {
				await fillOpenAPIConfiguration(config, containersScope);
			}
			const { assetUploadStats: uploadStats } = await versionsUpload(
				props,
				config,
				buildResult,
				{
					deployCommand: "wrangler deploy",
					versionsUploadCommand: "wrangler versions upload",
					versionsDeployCommand: "wrangler versions deploy",
					triggersDeployCommand: "wrangler triggers deploy",
					d1ListCommand: "wrangler d1 list",
					d1DeleteCommand: "wrangler d1 delete <database-name>",
					provisioningRecovery,
					queueCreateCommand: (queueName) =>
						`wrangler queues create ${queueName}`,
					versionsSecretPutCommand: "wrangler versions secret put",
				}
			);
			assetUploadStats = uploadStats;
		} finally {
			if (props.containers.durableObjects.builtImages.length > 0) {
				const dockerPath = getDockerPath();
				await cleanupBuiltImages(
					props.containers.durableObjects.builtImages,
					dockerPath
				);
			}
			metrics.sendMetricsEvent(
				"upload worker version",
				{
					usesTypeScript: /\.tsx?$/.test(props.entry.file),
					...assetUploadStats,
				},
				{
					sendMetrics: config.send_metrics,
				}
			);
			cleanupDestination(buildProps.destination);
		}
	},
});

export type VersionsUploadArgs = (typeof versionsUploadCommand)["args"];
