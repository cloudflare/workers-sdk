import * as cli from "@cloudflare/cli-shared-helpers";
import { spinnerWhile } from "@cloudflare/cli-shared-helpers/interactive";
import {
	APIError,
	isNonInteractiveOrCI,
	UserError,
} from "@cloudflare/workers-utils";
import { createCommand } from "../../core/create-command";
import { confirm, prompt } from "../../dialogs";
import { logger } from "../../logger";
import { requireAuth } from "../../user";
import { createDeployment, fetchLatestDeployments, fetchVersion } from "../api";
import { printLatestDeployment, printVersions } from "../deploy";
import {
	durableObjectsCodeUpdateModeArg,
	resolveDurableObjectsCodeUpdateStrategy,
} from "../deployment-args";
import type { VersionId } from "../types";
import type { Config } from "@cloudflare/workers-utils/config";

export const CANNOT_ROLLBACK_WITH_MODIFIED_SECERT_CODE = 10220;

export const versionsRollbackCommand = createCommand({
	args: {
		...durableObjectsCodeUpdateModeArg,
		"version-id": {
			describe: "The ID of the Worker Version to rollback to",
			type: "string",
			demandOption: false,
		},
		name: {
			describe: "The name of your Worker",
			type: "string",
		},
		message: {
			alias: "m",
			describe: "The reason for this rollback",
			type: "string",
			default: undefined,
		},
		yes: {
			alias: "y",
			describe:
				"Automatically accept prompts, including confirming rollback when secrets have changed",
			type: "boolean",
			default: false,
		},
	},
	positionalArgs: ["version-id"],
	metadata: {
		description: "🔙 Rollback a deployment for a Worker",
		owner: "Workers: Authoring and Testing",
		status: "stable",
		category: "Compute & AI",
	},
	behaviour: {
		supportTemporary: true,
		suggestSkillsAfterHandler: true,
	},
	handler: async function handleRollback(args, { config }) {
		const accountId = await requireAuth(config);
		const workerName = args.name ?? config.name;

		if (workerName === undefined) {
			throw new UserError(
				'You need to provide a name for your Worker. Either pass it as a cli arg with `--name <name>` or in your configuration file as `name = "<name>"`',
				{ telemetryMessage: "versions rollback missing worker name" }
			);
		}

		await printLatestDeployment(config, accountId, workerName, new Map());

		const versionId =
			args.versionId ??
			(await spinnerWhile({
				promise: fetchDefaultRollbackVersionId(config, accountId, workerName),
				startMessage: "Finding latest stable Worker Version to rollback to",
				endMessage: "",
			}));

		const message = args.yes
			? (args.message ?? "Rollback")
			: await prompt(
					"Please provide an optional message for this rollback (120 characters max)",
					{
						defaultValue: args.message ?? "Rollback",
					}
				);

		const version = await fetchVersion(
			config,
			accountId,
			workerName,
			versionId
		);
		cli.warn(
			`You are about to rollback to Worker Version ${versionId}.\nThis will immediately replace the current deployment and become the active deployment across all your deployed triggers.\nHowever, your local development environment will not be affected by this rollback.\nRolling back to a previous deployment will not rollback any of the bound resources (Durable Object, D1, R2, KV, etc).`,
			{ multiline: true, shape: cli.shapes.leftT }
		);
		const rollbackTraffic = new Map([[versionId, 100]]);
		printVersions([version], rollbackTraffic);

		const confirmed =
			args.yes ||
			(await confirm(
				"Are you sure you want to deploy this Worker Version to 100% of traffic?",
				{ defaultValue: true }
			));
		if (!confirmed) {
			cli.cancel("Aborting rollback...");
			return;
		}

		logger.log("Performing rollback...");
		try {
			await createDeployment(
				config,
				accountId,
				workerName,
				rollbackTraffic,
				message,
				undefined,
				resolveDurableObjectsCodeUpdateStrategy(
					args.durableObjectsCodeUpdateMode,
					config.durable_objects.code_update_strategy
				)
			);
		} catch (e) {
			if (
				e instanceof APIError &&
				e.code === CANNOT_ROLLBACK_WITH_MODIFIED_SECERT_CODE
			) {
				// This is not great but is the best way I could think to handle for now
				const errorMsg = (e.notes[0]?.text ?? "").replace(
					` [code: ${CANNOT_ROLLBACK_WITH_MODIFIED_SECERT_CODE}]`,
					""
				);
				const targetString = "The following secrets have changed:";
				const targetIndex = errorMsg.indexOf(targetString);
				const changedSecrets =
					targetIndex === -1
						? []
						: errorMsg
								.substring(targetIndex + targetString.length + 1)
								.split(", ")
								.map((secret) => secret.trim())
								.filter(Boolean);

				const secretsHeader =
					changedSecrets.length > 0
						? `The following secrets have changed since version ${versionId} was deployed:\n` +
							`${changedSecrets.map((secret) => `  * ${secret}`).join("\n")}\n`
						: `One or more secrets have changed since version ${versionId} was deployed.\n`;
				const secretsWarning = `Rolling back will restore the previous values of these secrets, and any values set since version ${versionId} was deployed will no longer be used.`;

				let secretConfirmation: boolean;
				if (args.yes) {
					secretConfirmation = true;
				} else if (isNonInteractiveOrCI()) {
					throw new UserError(
						`${secretsHeader}${secretsWarning}\n` +
							`Re-run with \`--yes\` (\`-y\`) to confirm and continue with the rollback.`,
						{
							telemetryMessage:
								"versions rollback modified secrets requires confirmation",
						}
					);
				} else {
					secretConfirmation = await confirm(
						`${secretsHeader}${secretsWarning} ` +
							`Are you sure you want to continue with the rollback?`,
						{ defaultValue: false, fallbackValue: false }
					);
				}

				if (secretConfirmation) {
					await createDeployment(
						config,
						accountId,
						workerName,
						rollbackTraffic,
						message,
						true,
						resolveDurableObjectsCodeUpdateStrategy(
							args.durableObjectsCodeUpdateMode,
							config.durable_objects.code_update_strategy
						)
					);
				} else {
					cli.cancel("Aborting rollback...");
					return;
				}
			} else {
				throw e;
			}
		}

		cli.success(
			`Worker Version ${versionId} has been deployed to 100% of traffic.`
		);

		logger.log("\nCurrent Version ID: " + versionId);
	},
});

async function fetchDefaultRollbackVersionId(
	config: Config,
	accountId: string,
	workerName: string
): Promise<VersionId> {
	const deployments = await fetchLatestDeployments(
		config,
		accountId,
		workerName
	);

	// sort by latest first
	deployments.sort((a, b) => b.created_on.localeCompare(a.created_on));

	// we don't want to rollback to the current deployment so remove the latest (current) deployment
	deployments.shift();

	for (const deployment of deployments) {
		// we define a stable version as one deployed to 100%
		const stableVersion = deployment.versions.find(
			({ percentage }) => percentage === 100
		);

		if (stableVersion) {
			return stableVersion.version_id;
		}
	}

	// if we get here, we did not find a stable version
	throw new Error(
		"Could not find stable Worker Version to rollback to. Please try again with an explicit Version ID."
	);
}
