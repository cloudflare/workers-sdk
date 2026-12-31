import { statSync } from "node:fs";
import { initDeployHelpersContext } from "@cloudflare/deploy-helpers/context";
import { UserError } from "@cloudflare/workers-utils";
import { defaultWranglerConfig } from "@cloudflare/workers-utils/config";
import {
	fetchKVGetValue,
	fetchListResult,
	fetchPagedListResult,
	fetchResult,
} from "../cfetch";
import { readConfig } from "../config";
import { runDeployCommandHandler, type DeployArgs } from "../deploy";
import { confirm, prompt, select } from "../dialogs";
import { run } from "../experimental-flags";
import { logger } from "../logger";
import {
	recordPagesToWorkersDelegateFailure,
	recordPagesToWorkersDelegateSuccess,
	type PagesToWorkersDelegateResult,
} from "./delegate-to-workers";

export async function runPagesToWorkersDeploy(
	delegation: Extract<PagesToWorkersDelegateResult, { delegate: true }>
): Promise<void> {
	// This path invokes the deploy handler directly, bypassing yargs, so it must
	// supply every `DeployArgs` field the parser would otherwise populate. Fields
	// without a yargs default are set to `undefined` (what a real `wrangler
	// deploy` produces when the flag is absent); the few with a default mirror
	// the values from the `wrangler deploy` command definition. Using `satisfies
	// DeployArgs` rather than casting makes the compiler flag this object if the
	// command's arg shape ever changes.
	const deployArgs = {
		_: ["deploy"],
		$0: "wrangler",
		// Defaults mirrored from the `wrangler deploy` command definition.
		autoconfig: true,
		experimentalAutoCreate: true,
		installSkills: false,
		experimentalDeployHelpers: false,
		experimentalNewConfig: false,
		latest: false,
		keepVars: false,
		noBundle: false,
		strict: false,
		// No yargs default: an absent flag parses as `undefined`.
		v: undefined,
		cwd: undefined,
		config: undefined,
		env: undefined,
		envFile: undefined,
		experimentalProvision: undefined,
		profile: undefined,
		triggers: undefined,
		routes: undefined,
		zone: undefined,
		zoneId: undefined,
		experimentalRouteZones: false,
		domains: undefined,
		metafile: undefined,
		logpush: undefined,
		oldAssetTtl: undefined,
		dispatchNamespace: undefined,
		containersRollout: undefined,
		durableObjectsCodeUpdateMode: undefined,
		path: undefined,
		script: undefined,
		name: undefined,
		tag: undefined,
		message: undefined,
		bundle: undefined,
		outdir: undefined,
		outfile: undefined,
		compatibilityDate: undefined,
		compatibilityFlags: undefined,
		assets: undefined,
		site: undefined,
		siteInclude: undefined,
		siteExclude: undefined,
		var: undefined,
		define: undefined,
		alias: undefined,
		jsxFactory: undefined,
		jsxFragment: undefined,
		tsconfig: undefined,
		minify: undefined,
		uploadSourceMaps: undefined,
		nodeCompat: undefined,
		dryRun: undefined,
		secretsFile: undefined,
		// The agent's explicit inputs (name, compatibility date/flags) override
		// the `undefined` placeholders above.
		...delegation.deployArgs,
	} satisfies DeployArgs;
	const experimentalFlags = {
		MULTIWORKER: false,
		RESOURCES_PROVISION: deployArgs.experimentalProvision ?? false,
		AUTOCREATE_RESOURCES: deployArgs.experimentalAutoCreate ?? true,
	};

	try {
		// Validate before autoconfig can write files, while preserving delegation
		// failure telemetry and agent guidance for invalid directories.
		const { assetsDirectory } = delegation;
		if (assetsDirectory !== undefined) {
			assertAssetsDirectoryExists(assetsDirectory);
		}
		const foundConfig = readConfig(deployArgs, {
			useRedirectIfAvailable: true,
		});
		const foreignWorkerName = getForeignWorkerName(
			foundConfig,
			deployArgs.name
		);
		if (foreignWorkerName !== undefined && assetsDirectory === undefined) {
			// Without a requested directory there is nothing to deploy but the other
			// Worker's project, and autoconfig would rewrite its config file.
			throw new UserError(
				`The Wrangler configuration file "${foundConfig.configPath}" belongs to the Worker "${foreignWorkerName}", not "${deployArgs.name}", so it was not deployed as the new project.\n` +
					"Run this command from a directory that does not contain another Worker's configuration, or re-run it with `--force` to create a Pages project.",
				{
					telemetryMessage: "pages to workers delegation foreign worker config",
				}
			);
		}
		// A config for a different Worker must not be deployed under the new
		// project's name: its code, bindings and routes (including Custom Domains)
		// belong to that Worker. Deploy only the requested directory instead.
		// It keeps the account the Pages command checked the project against.
		const config =
			foreignWorkerName !== undefined
				? { ...defaultWranglerConfig, account_id: delegation.accountId }
				: foundConfig;
		const hasWorkersConfig =
			config.configPath !== undefined && !config.pages_build_output_dir;
		// Existing configs skip autoconfig, so override their assets directory
		// directly. Workers Sites requires --site instead of --assets.
		const handlerArgs =
			foreignWorkerName !== undefined
				? // Autoconfig would merge its output into the other Worker's config
					// file, so skip it; the handler applies the requested directory.
					{ ...deployArgs, autoconfig: false }
				: assetsDirectory !== undefined && hasWorkersConfig
					? config.site
						? { ...deployArgs, site: assetsDirectory }
						: { ...deployArgs, assets: assetsDirectory }
					: deployArgs;
		const autoConfigOutputDir = hasWorkersConfig ? undefined : assetsDirectory;

		await run(experimentalFlags, async () => {
			initDeployHelpersContext({
				logger,
				fetchResult,
				fetchListResult,
				fetchPagedListResult,
				fetchKVGetValue,
				confirm,
				prompt,
				select,
			});

			await runDeployCommandHandler(handlerArgs, {
				config,
				pagesToWorkersDelegation: true,
				autoConfigOutputDir,
			});
		});
	} catch (error) {
		recordPagesToWorkersDelegateFailure(
			delegation.command,
			delegation.deployArgs,
			delegation.agentId,
			error
		);
		throw error;
	}

	recordPagesToWorkersDelegateSuccess(
		delegation.command,
		delegation.deployArgs,
		delegation.agentId
	);
}

/**
 * Returns the name of the Worker a found Workers config belongs to when it
 * names a different Worker than the project being deployed, else undefined.
 * Pages configs, nameless configs and configs for the same name are the
 * project's own.
 */
function getForeignWorkerName(
	config: {
		configPath?: string;
		pages_build_output_dir?: string;
		name?: string;
	},
	projectName: string | undefined
): string | undefined {
	if (
		config.configPath === undefined ||
		config.pages_build_output_dir ||
		config.name === undefined ||
		projectName === undefined ||
		config.name === projectName
	) {
		return undefined;
	}
	return config.name;
}

/**
 * Throws a user error unless `directory` exists and is a directory, mirroring
 * the check a direct Pages deploy makes before uploading.
 */
function assertAssetsDirectoryExists(directory: string): void {
	let isDirectory = false;
	try {
		isDirectory = statSync(directory).isDirectory();
	} catch {
		// Missing or inaccessible: reported below.
	}
	if (!isDirectory) {
		throw new UserError(
			`The directory "${directory}" passed to \`wrangler pages deploy\` does not exist or is not a directory.`,
			{ telemetryMessage: "pages to workers delegation directory not found" }
		);
	}
}
