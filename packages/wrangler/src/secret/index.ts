import {
	fetchSecrets,
	isWorkerNotFoundError,
	parseBulkInputToObject,
} from "@cloudflare/deploy-helpers";
import {
	APIError,
	isNonInteractiveOrCI,
	UserError,
} from "@cloudflare/workers-utils";
import { configFileName } from "@cloudflare/workers-utils/config";
import { fetchResult } from "../cfetch";
import { createCommand, createNamespace } from "../core/create-command";
import { createWorkerUploadForm } from "../deployment-bundle/create-worker-upload-form";
import { confirm, prompt } from "../dialogs";
import { logger } from "../logger";
import * as metrics from "../metrics";
import { requireAuth } from "../user";
import { getLegacyScriptName } from "../utils/getLegacyScriptName";
import { readSecretFromStdin, trimTrailingWhitespace } from "../utils/std";
import type { Config } from "@cloudflare/workers-utils/config";

export const VERSION_NOT_DEPLOYED_ERR_CODE = 10215;
/** Script-settings edit on an undeployed latest version (logpush / tail_consumers). */
export const VERSION_SETTINGS_NOT_DEPLOYED_ERR_CODE = 10214;

const VERSION_NOT_DEPLOYED_ERR_CODES = [
	VERSION_NOT_DEPLOYED_ERR_CODE,
	VERSION_SETTINGS_NOT_DEPLOYED_ERR_CODE,
];

/**
 * The `wrangler secret` commands edit the currently deployed Worker. If the
 * latest version isn't deployed, the API rejects the change with 10214/10215
 * and a note about logpush/tail_consumers that doesn't mention secrets.
 *
 * @param e - Error thrown by the secrets API.
 * @param versionsCommand - The `wrangler versions secret …` command that
 *   updates secrets without deploying.
 * @param telemetryMessage - Telemetry identifier for the rewritten error.
 * @throws {UserError} When `e` is a version-not-deployed API error.
 */
function throwIfLatestVersionNotDeployed(
	e: unknown,
	versionsCommand: string,
	telemetryMessage: string
): void {
	if (
		e instanceof APIError &&
		e.code !== undefined &&
		VERSION_NOT_DEPLOYED_ERR_CODES.includes(e.code)
	) {
		throw new UserError(
			"Secret edit failed. You attempted to modify a secret, but the latest version of your Worker isn't currently deployed.\n" +
				"This limitation exists to prevent accidental deployment when using Worker versions and secrets together.\n" +
				"To resolve this, you have two options:\n" +
				`(1) use the \`${versionsCommand}\` instead, which allows you to update secrets without deploying; or\n` +
				"(2) deploy the latest version first, then modify secrets.\n" +
				"Alternatively, you can use the Cloudflare dashboard to modify secrets and deploy the version.",
			{ telemetryMessage }
		);
	}
}

type SecretBindingUpload = {
	type: "secret_text";
	name: string;
	text: string;
};

async function createDraftWorker({
	config,
	accountId,
	scriptName,
	env,
}: {
	config: Config;
	accountId: string;
	scriptName: string;
	env?: string;
}) {
	if (isNonInteractiveOrCI()) {
		throw new UserError(
			`Worker "${scriptName}"${env ? ` (env: ${env})` : ""} not found.\n\n` +
				`Wrangler will not automatically create a new Worker in non-interactive mode.\n` +
				`If this is a new Worker, deploy it first with \`wrangler deploy\` (or \`wrangler deploy --secrets-file <path>\`).\n` +
				`Otherwise, check that the Worker name is correct and you're logged into the right account.`,
			{ telemetryMessage: "secret create draft worker non interactive" }
		);
	}
	const confirmation = await confirm(
		`There doesn't seem to be a Worker called "${scriptName}". Do you want to create a new Worker with that name and add secrets to it?`,
		{ defaultValue: false, fallbackValue: false }
	);
	if (!confirmation) {
		logger.log("Aborting. No secrets added.");
		return null;
	} else {
		logger.log(`🌀 Creating new Worker "${scriptName}"...`);
	}
	await fetchResult(
		config,
		`/accounts/${accountId}/workers/scripts/${scriptName}`,
		{
			method: "PUT",
			body: createWorkerUploadForm(
				{
					name: scriptName,
					main: {
						name: scriptName,
						filePath: undefined,
						content: `export default { fetch() {} }`,
						type: "esm",
					},
					modules: [],
					migrations: undefined,
					exports: undefined,
					compatibility_date: undefined,
					compatibility_flags: undefined,
					keepVars: false, // this doesn't matter since it's a new script anyway
					keepSecrets: false, // this doesn't matter since it's a new script anyway
					logpush: false,
					sourceMaps: undefined,
					placement: undefined,
					tail_consumers: undefined,
					limits: undefined,
					assets: undefined,
					containers: undefined,
					observability: undefined,
					cache: undefined,
				},
				{}
			),
		}
	);
}
export const secretNamespace = createNamespace({
	metadata: {
		description: "🤫 Generate a secret that can be referenced in a Worker",
		status: "stable",
		owner: "Workers: Deploy and Config",
		category: "Compute & AI",
	},
});
export const secretPutCommand = createCommand({
	metadata: {
		description: "Create or update a secret for a Worker",
		status: "stable",
		owner: "Workers: Deploy and Config",
	},
	positionalArgs: ["key"],
	behaviour: {
		supportTemporary: true,
		warnIfMultipleEnvsConfiguredButNoneSpecified: true,
		suggestSkillsAfterHandler: true,
	},
	args: {
		key: {
			describe: "The variable name to be accessible in the Worker",
			type: "string",
			demandOption: true,
		},
		name: {
			describe:
				"Name of the Worker. If this is not specified, it will default to the name specified in your Wrangler config file.",
			type: "string",
			requiresArg: true,
		},
	},
	async handler(args, { config }) {
		if (config.pages_build_output_dir) {
			throw new UserError(
				"It looks like you've run a Workers-specific command in a Pages project.\n" +
					"For Pages, please run `wrangler pages secret put` instead.",
				{ telemetryMessage: "secret put pages project" }
			);
		}

		const scriptName = getLegacyScriptName(args, config);
		if (!scriptName) {
			throw new UserError(
				`Required Worker name missing. Please specify the Worker name in your ${configFileName(config.configPath)} file, or pass it as an argument with \`--name <worker-name>\``,
				{ telemetryMessage: "secret put missing worker name" }
			);
		}

		const accountId = await requireAuth(config);

		const isInteractive = process.stdin.isTTY;
		const secretValue = trimTrailingWhitespace(
			isInteractive
				? await prompt("Enter a secret value:", { isSecret: true })
				: await readSecretFromStdin()
		);

		logger.log(`🌀 Creating the secret for the Worker "${scriptName}"`);

		async function submitSecret() {
			const url = `/accounts/${accountId}/workers/scripts/${scriptName}/secrets`;

			try {
				return await fetchResult(config, url, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						name: args.key,
						text: secretValue,
						type: "secret_text",
					}),
				});
			} catch (e) {
				throwIfLatestVersionNotDeployed(
					e,
					"wrangler versions secret put",
					"secret put version not deployed"
				);
				throw e;
			}
		}

		try {
			await submitSecret();
			metrics.sendMetricsEvent(
				"create encrypted variable",
				{
					secretOperation: "single",
					secretSource: isInteractive ? "interactive" : "stdin",
					hasEnvironment: Boolean(args.env),
				},
				{
					sendMetrics: config.send_metrics,
				}
			);
		} catch (e) {
			if (isWorkerNotFoundError(e)) {
				// create a draft worker and try again
				const result = await createDraftWorker({
					config,
					accountId,
					scriptName,
					env: args.env,
				});
				if (result === null) {
					return;
				}
				await submitSecret();
				// TODO: delete the draft worker if this failed too?
			} else {
				throw e;
			}
		}

		logger.log(`✨ Success! Uploaded secret ${args.key}`);
	},
});

export const secretDeleteCommand = createCommand({
	metadata: {
		description: "Delete a secret from a Worker",
		status: "stable",
		owner: "Workers: Deploy and Config",
	},
	positionalArgs: ["key"],
	behaviour: {
		supportTemporary: true,
		warnIfMultipleEnvsConfiguredButNoneSpecified: true,
		suggestSkillsAfterHandler: true,
	},
	args: {
		key: {
			describe: "The variable name to be accessible in the Worker",
			type: "string",
			demandOption: true,
		},
		name: {
			describe:
				"Name of the Worker. If this is not specified, it will default to the name specified in your Wrangler config file.",
			type: "string",
			requiresArg: true,
		},
		force: {
			describe: "Skip confirmation prompt",
			type: "boolean",
			alias: "y",
			default: false,
		},
	},
	async handler(args, { config }) {
		if (config.pages_build_output_dir) {
			throw new UserError(
				"It looks like you've run a Workers-specific command in a Pages project.\n" +
					"For Pages, please run `wrangler pages secret delete` instead.",
				{ telemetryMessage: "secret delete pages project" }
			);
		}

		const scriptName = getLegacyScriptName(args, config);
		if (!scriptName) {
			throw new UserError(
				`Required Worker name missing. Please specify the Worker name in your ${configFileName(config.configPath)} file, or pass it as an argument with \`--name <worker-name>\``,
				{ telemetryMessage: "secret delete missing worker name" }
			);
		}

		const accountId = await requireAuth(config);

		let confirmed: boolean;
		if (args.force) {
			confirmed = true;
		} else if (isNonInteractiveOrCI()) {
			throw new UserError(
				`Cannot permanently delete the secret "${args.key}" on the Worker "${scriptName}" in non-interactive mode without confirmation.\n` +
					`Re-run with \`--force\` (\`-y\`) to confirm deletion.`,
				{ telemetryMessage: "secret delete non interactive requires force" }
			);
		} else {
			confirmed = await confirm(
				`Are you sure you want to permanently delete the secret ${args.key} on the Worker ${scriptName}?`,
				{ defaultValue: false, fallbackValue: false }
			);
		}

		if (!confirmed) {
			logger.log("Aborting. Secret was not deleted.");
			return;
		}

		logger.log(
			`🌀 Deleting the secret ${args.key} on the Worker ${scriptName}`
		);

		const url = `/accounts/${accountId}/workers/scripts/${scriptName}/secrets`;

		await fetchResult(
			config,
			`${url}/${encodeURIComponent(args.key)}`,
			{ method: "DELETE" },
			new URLSearchParams({
				url_encoded: "true",
			})
		);
		metrics.sendMetricsEvent("delete encrypted variable", {
			sendMetrics: config.send_metrics,
		});
		logger.log(`✨ Success! Deleted secret ${args.key}`);
	},
});

export const secretListCommand = createCommand({
	metadata: {
		description: "List all secrets for a Worker",
		status: "stable",
		owner: "Workers: Deploy and Config",
	},
	args: {
		name: {
			describe:
				"Name of the Worker. If this is not specified, it will default to the name specified in your Wrangler config file.",

			type: "string",
			requiresArg: true,
		},
		format: {
			default: "json",
			choices: ["json", "pretty"],
			describe: "The format to print the secrets in",
		},
	},
	behaviour: {
		supportTemporary: true,
		printBanner: (args) => args.format === "pretty",
		suggestSkillsAfterHandler: (args) => args.format === "pretty",
	},
	async handler(args, { config }) {
		if (config.pages_build_output_dir) {
			throw new UserError(
				"It looks like you've run a Workers-specific command in a Pages project.\n" +
					"For Pages, please run `wrangler pages secret list` instead.",
				{ telemetryMessage: "secret list pages project" }
			);
		}

		const scriptName = getLegacyScriptName(args, config);
		if (!scriptName) {
			throw new UserError(
				`Required Worker name missing. Please specify the Worker name in your ${configFileName(config.configPath)} file, or pass it as an argument with \`--name <worker-name>\``,
				{ telemetryMessage: "secret list missing worker name" }
			);
		}

		const accountId = await requireAuth(config);
		let secrets: Awaited<ReturnType<typeof fetchSecrets>>;

		try {
			secrets = await fetchSecrets(config, scriptName, accountId);
		} catch (e) {
			if (isWorkerNotFoundError(e)) {
				throw new UserError(
					`Worker "${scriptName}"${args.env ? ` (env: ${args.env})` : ""} not found.\n\n` +
						`If this is a new Worker, run \`wrangler deploy\` first to create it.\n` +
						`Otherwise, check that the Worker name is correct and you're logged into the right account.`,
					{ telemetryMessage: "secret list worker not found" }
				);
			}

			throw e;
		}

		if (args.format === "pretty") {
			for (const workerSecret of secrets) {
				logger.log(`Secret Name: ${workerSecret.name}\n`);
			}
		} else {
			logger.log(JSON.stringify(secrets, null, "  "));
		}
		metrics.sendMetricsEvent("list encrypted variables", {
			sendMetrics: config.send_metrics,
		});
	},
});

async function putBulkSecrets(
	config: Config,
	accountId: string,
	scriptName: string,
	content: Record<string, string | null>
): Promise<[unknown, Array<string>, Array<string>]> {
	const url = `/accounts/${accountId}/workers/scripts/${scriptName}/secrets-bulk`;
	// Build the merge-patch body using JSON Merge Patch (RFC 7396) semantics:
	// - Included secrets are created or updated
	// - Omitted secrets are left unchanged
	// - Secrets set to null are deleted
	const secretEntries = Object.entries(content);
	const secrets: Record<string, SecretBindingUpload | null> = {};
	const toCreate: Array<string> = [];
	const toDelete: Array<string> = [];
	for (const [key, value] of secretEntries) {
		if (value != null) {
			toCreate.push(key);
			secrets[key] = { name: key, text: value, type: "secret_text" };
		} else {
			toDelete.push(key);
			secrets[key] = null;
		}
	}
	try {
		const resp = await fetchResult(config, url, {
			method: "PATCH",
			headers: { "Content-Type": "application/merge-patch+json" },
			body: JSON.stringify({ secrets }),
		});
		return [resp, toCreate, toDelete];
	} catch (e) {
		throwIfLatestVersionNotDeployed(
			e,
			"wrangler versions secret bulk",
			"secret bulk version not deployed"
		);
		throw e;
	}
}

export const secretBulkCommand = createCommand({
	metadata: {
		description:
			"Create, update, or delete multiple secrets for a Worker in a single request, with up to 100 secrets per command.",
		status: "stable",
		owner: "Workers: Deploy and Config",
	},
	positionalArgs: ["file"],
	behaviour: {
		supportTemporary: true,
		warnIfMultipleEnvsConfiguredButNoneSpecified: true,
		suggestSkillsAfterHandler: true,
	},
	args: {
		file: {
			describe: `The file of key-value pairs to create, update, or delete, as JSON in form {"key": "value", ...} or .env file in the form KEY=VALUE. Set a key to null in the JSON file to delete it. Deletion is not supported with .env files. If omitted, Wrangler expects to receive input from stdin rather than a file.`,
			type: "string",
		},
		name: {
			describe:
				"Name of the Worker. If this is not specified, it will default to the name specified in your Wrangler config file.",

			type: "string",
			requiresArg: true,
		},
	},
	async handler(args, { config }) {
		if (config.pages_build_output_dir) {
			throw new UserError(
				"It looks like you've run a Workers-specific command in a Pages project.\n" +
					"For Pages, please run `wrangler pages secret bulk` instead.",
				{ telemetryMessage: "secret bulk pages project" }
			);
		}

		const scriptName = getLegacyScriptName(args, config);
		if (!scriptName) {
			const error = new UserError(
				`Required Worker name missing. Please specify the Worker name in your ${configFileName(config.configPath)} file, or pass it as an argument with \`--name <worker-name>\``,
				{ telemetryMessage: "secret bulk missing worker name" }
			);
			logger.error(error.message);
			throw error;
		}

		const accountId = await requireAuth(config);

		logger.log(`🌀 Processing the secrets for the Worker "${scriptName}"`);

		const result = await parseBulkInputToObject(args.file, true);

		if (!result) {
			return logger.error(`🚨 No content found in file, or piped input.`);
		}

		const { content, secretSource, secretFormat } = result;
		const hasSecretsToCreate = Object.values(content).some(
			(value) => value != null
		);

		let created: Array<string> = [];
		let deleted: Array<string> = [];
		try {
			try {
				[, created, deleted] = await putBulkSecrets(
					config,
					accountId,
					scriptName,
					content
				);
			} catch (e) {
				if (!isWorkerNotFoundError(e)) {
					throw e;
				}
				if (!hasSecretsToCreate) {
					throw e;
				}
				// Worker doesn't exist yet — create a draft worker, then retry
				const draftWorkerResult = await createDraftWorker({
					config,
					accountId,
					scriptName,
					env: args.env,
				});
				if (draftWorkerResult === null) {
					return;
				}
				[, created, deleted] = await putBulkSecrets(
					config,
					accountId,
					scriptName,
					content
				);
			}
		} catch (e) {
			logger.log("");
			logger.log(`🚨 Secrets failed to upload`);
			throw e;
		}

		for (const key of deleted) {
			logger.log(`💥 Successfully deleted secret for key: ${key}`);
		}
		for (const key of created) {
			logger.log(`✨ Successfully created secret for key: ${key}`);
		}

		logger.log("");
		logger.log("Finished processing secrets file:");
		const hasChanges = deleted.length + created.length > 0;
		if (hasChanges) {
			if (deleted.length > 0) {
				logger.log(`💥 ${deleted.length} secrets successfully deleted`);
			}
			if (created.length > 0) {
				logger.log(`✨ ${created.length} secrets successfully created`);
			}
		} else {
			logger.log(`No secrets were created or deleted`);
		}

		metrics.sendMetricsEvent(
			"create encrypted variable",
			{
				secretOperation: "bulk",
				secretSource,
				secretFormat,
				hasEnvironment: Boolean(args.env),
			},
			{
				sendMetrics: config.send_metrics,
			}
		);
	},
});

export {
	validateFileSecrets,
	NoInputError,
	parseBulkInputToObject,
} from "@cloudflare/deploy-helpers";
export type {
	BulkInputResult,
	BulkInputNullableResult,
} from "@cloudflare/deploy-helpers";
