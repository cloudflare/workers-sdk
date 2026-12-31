import { existsSync } from "node:fs";
import {
	cancel,
	endSection,
	log,
	startSection,
	updateStatus,
} from "@cloudflare/cli-shared-helpers";
import {
	ApiError,
	ExternalRegistryKind,
	formatError,
	getAndValidateRegistryType,
	getCloudflareContainerRegistries,
	getCloudflareContainerRegistry,
	getCloudflareContainerRegistryConfigMode,
	ImageRegistriesService,
	ImageRegistryPermissions,
	isCloudflareContainerRegistry,
	promiseSpinner,
	validateAndEncodeGarKey,
} from "@cloudflare/containers-shared";
import {
	APIError,
	getCloudflareComplianceRegion,
	readFileSync,
	UserError,
} from "@cloudflare/workers-utils";
import { isNonInteractiveOrCI } from "@cloudflare/workers-utils";
import { fillOpenAPIConfiguration } from "../cloudchamber/common";
import { createCommand, createNamespace } from "../core/create-command";
import { confirm, prompt } from "../dialogs";
import { logger } from "../logger";
import {
	createSecret,
	createStore,
	deleteSecret,
	getSecretByName,
	listStores,
} from "../secrets-store/client";
import { validateSecretName } from "../secrets-store/commands";
import { getOrSelectAccountId } from "../user";
import { readFromStdin, trimTrailingWhitespace } from "../utils/std";
import { containersScope } from ".";
import type { HandlerArgs, NamedArgDefinitions } from "../core/types";
import type {
	DeleteImageRegistryResponse,
	ImageRegistryAuth,
} from "@cloudflare/containers-shared";
import type { Config } from "@cloudflare/workers-utils/config";

const providerSpecificCredentialFlags = [
	{
		argName: "awsAccessKeyId",
		flagName: "aws-access-key-id",
		registryType: ExternalRegistryKind.ECR,
		registryName: "AWS ECR",
		telemetryMessage:
			"containers registries configure aws access key id unsupported registry",
	},
	{
		argName: "dockerhubUsername",
		flagName: "dockerhub-username",
		registryType: ExternalRegistryKind.DOCKER_HUB,
		registryName: "DockerHub",
		telemetryMessage:
			"containers registries configure dockerhub username unsupported registry",
	},
	{
		argName: "garEmail",
		flagName: "gar-email",
		registryType: ExternalRegistryKind.GAR,
		registryName: "Google Artifact Registry",
		telemetryMessage:
			"containers registries configure gar email unsupported registry",
	},
] as const;

const providerSpecificCredentialFlagNames = providerSpecificCredentialFlags.map(
	(flag) => flag.flagName
);

function providerSpecificCredentialFlagConflicts(flagName: string): string[] {
	return [
		"public-credential",
		...providerSpecificCredentialFlagNames.filter((name) => name !== flagName),
	];
}

const registryConfigureArgs = {
	DOMAIN: {
		describe: "Domain to configure for the registry",
		type: "string",
		demandOption: true,
	},
	"public-credential": {
		type: "string",
		demandOption: false,
		hidden: true,
		deprecated: true,
		conflicts: providerSpecificCredentialFlagNames,
	},
	"aws-access-key-id": {
		type: "string",
		description: "When configuring Amazon ECR, `AWS_ACCESS_KEY_ID`",
		demandOption: false,
		conflicts: providerSpecificCredentialFlagConflicts("aws-access-key-id"),
	},
	"dockerhub-username": {
		type: "string",
		description: "When configuring DockerHub, the DockerHub username",
		demandOption: false,
		conflicts: providerSpecificCredentialFlagConflicts("dockerhub-username"),
	},
	"gar-email": {
		type: "string",
		description:
			"When configuring Google Artifact Registry, the Google service account email. Must match the `client_email` in the service account key.",
		demandOption: false,
		requiresArg: true,
		conflicts: providerSpecificCredentialFlagConflicts("gar-email"),
	},
	"secret-store-id": {
		type: "string",
		description:
			"The ID of the secret store to use to store the registry credentials.",
		demandOption: false,
		conflicts: "disable-secrets-store",
	},
	"secret-name": {
		type: "string",
		description:
			"The name for the secret the private registry credentials should be stored under.",
		demandOption: false,
		conflicts: "disable-secrets-store",
	},
	"disable-secrets-store": {
		type: "boolean",
		description:
			"Whether to disable secrets store integration. This should be set iff the compliance region is FedRAMP High.",
		demandOption: false,
		conflicts: ["secret-store-id", "secret-name"],
	},
	"skip-confirmation": {
		type: "boolean",
		description: "Skip confirmation prompts",
		alias: "y",
		default: false,
	},
} as const satisfies NamedArgDefinitions;

async function registryConfigureCommand(
	configureArgs: HandlerArgs<typeof registryConfigureArgs>,
	config: Config
) {
	startSection("Configure a container registry");

	const registryType = getAndValidateRegistryType(configureArgs.DOMAIN, config);

	if (registryType.type === "cloudflare") {
		const domain = new URL(`http://${configureArgs.DOMAIN}`).hostname;
		const configMode = getCloudflareContainerRegistryConfigMode(domain, config);

		if (configMode === "non-configurable") {
			throw new UserError(
				`${domain} cannot be configured via Wrangler. It can only be enabled internally by Cloudflare.`,
				{
					telemetryMessage:
						"containers registries configure non configurable cloudflare registry",
				}
			);
		}

		if (configMode === "configurable") {
			validateProviderSpecificCredentialFlags(configureArgs, registryType.type);
			validateNoExternalRegistryFlags(configureArgs);

			await fillOpenAPIConfiguration(config, containersScope);

			log(`Configuring Cloudflare managed registry: ${domain}\n`);

			try {
				// Self-service jurisdictional managed registries (us/eu) have no
				// dedicated enable endpoint; the API lazily enables them for the
				// account on first credential generation, so request a short-lived
				// pull-only credential for that side effect and discard the token.
				await promiseSpinner(
					ImageRegistriesService.generateImageRegistryCredentials(domain, {
						expiration_minutes: 1,
						permissions: [ImageRegistryPermissions.PULL],
					})
				);
			} catch (e) {
				if (e instanceof ApiError) {
					throw new APIError({
						status: e.status,
						text: "Error configuring container registry:\n" + formatError(e),
						telemetryMessage: false,
					});
				}
				throw e;
			}

			endSection("Registry configuration completed");
			return;
		}

		log(
			"You do not need to configure credentials for Cloudflare managed registries.\n"
		);
		endSection("No configuration required");
		return;
	}

	if (
		configureArgs.skipConfirmation &&
		!configureArgs.secretName &&
		!configureArgs.disableSecretsStore
	) {
		throw new UserError(
			"--secret-name is required when using --skip-confirmation",
			{
				telemetryMessage: "containers registries configure missing secret name",
			}
		);
	}

	validateProviderSpecificCredentialFlags(configureArgs, registryType.type);

	const publicCredential =
		configureArgs.awsAccessKeyId ??
		configureArgs.dockerhubUsername ??
		configureArgs.garEmail ??
		configureArgs.publicCredential;
	if (!publicCredential) {
		const arg =
			registryType.type === ExternalRegistryKind.DOCKER_HUB
				? "dockerhub-username"
				: registryType.type === ExternalRegistryKind.ECR
					? "aws-access-key-id"
					: registryType.type === ExternalRegistryKind.GAR
						? "gar-email"
						: "public-credential";
		throw new UserError(`Missing required argument: ${arg}`, {
			telemetryMessage:
				"containers registries configure missing public credential",
		});
	}

	log(`Configuring ${registryType.name} registry: ${configureArgs.DOMAIN}\n`);

	const isFedRAMPHigh =
		getCloudflareComplianceRegion(config) === "fedramp_high";
	if (isFedRAMPHigh) {
		if (!configureArgs.disableSecretsStore) {
			throw new UserError(
				"Secrets Store is not supported in FedRAMP compliance regions. You must set --disable-secrets-store.",
				{
					telemetryMessage:
						"containers registries configure secrets store unsupported",
				}
			);
		}
	} else {
		if (configureArgs.disableSecretsStore) {
			throw new UserError(
				"Secrets Store can only be disabled in FedRAMP compliance regions.",
				{
					telemetryMessage:
						"containers registries configure disable secrets store unsupported",
				}
			);
		}
	}

	let secretStoreId = configureArgs.secretStoreId;
	if (configureArgs.secretName) {
		validateSecretName(configureArgs.secretName);
	}

	await fillOpenAPIConfiguration(config, containersScope);

	// Secret Store is not available in FedRAMP High
	let private_credential: ImageRegistryAuth["private_credential"];
	if (!isFedRAMPHigh) {
		log("\nSetting up integration with Secrets Store...\n");
		const accountId = await getOrSelectAccountId(config);

		if (!secretStoreId) {
			const stores = await listStores(config, accountId);
			if (stores.length === 0) {
				const defaultStoreName = "default_secret_store";
				if (!configureArgs.skipConfirmation) {
					const yes = await confirm(
						`No existing Secret Stores found. Create a Secret Store to store your registry credentials?`
					);

					if (!yes) {
						endSection("Cancelled.");
						return;
					}
				}
				const res = await promiseSpinner(
					createStore(config, accountId, { name: defaultStoreName })
				);
				log(`New Secret Store ${defaultStoreName} created with id: ${res.id}`);
				secretStoreId = res.id;
			} else if (stores.length > 1) {
				// note you can only have one secret store per account for now
				throw new UserError(
					`Multiple Secret Stores found. Please specify a Secret Store ID using --secret-store-id.`,
					{
						telemetryMessage:
							"containers registries configure multiple secret stores",
					}
				);
			} else {
				secretStoreId = stores[0].id;
				log(
					`Using existing Secret Store ${stores[0].name} with id: ${stores[0].id}`
				);
			}
		}

		log("\n");

		const { secretName, secretExists } = await resolveSecretSelection({
			configureArgs: configureArgs,
			config: config,
			accountId: accountId,
			storeId: secretStoreId,
			secretType: registryType.secretType,
		});

		if (!secretExists) {
			// New secret: read the private credential and store it.
			log(`Getting ${registryType.secretType}...\n`);
			const privateCredential = await resolvePrivateCredential(
				registryType.type,
				registryType.secretType,
				publicCredential
			);
			await promiseSpinner(
				createSecret(config, accountId, secretStoreId, {
					name: secretName,
					value: privateCredential,
					scopes: ["containers"],
					comment: `Created by Wrangler: credentials for image registry ${configureArgs.DOMAIN}`,
				})
			);
			log(
				`Container-scoped secret "${secretName}" created in Secrets Store.\n`
			);
		} else if (registryType.type === ExternalRegistryKind.GAR) {
			log(
				`Reusing existing secret "${secretName}". Wrangler cannot verify it matches --gar-email "${publicCredential}"; the email is validated against the key when images are pulled.\n`
			);
		}

		private_credential = {
			store_id: secretStoreId,
			secret_name: secretName,
		};
	} else {
		// If we are not using the secret store, we will be passing in the secret directly
		log(`Getting ${registryType.secretType}...\n`);
		private_credential = await resolvePrivateCredential(
			registryType.type,
			registryType.secretType,
			publicCredential
		);
	}

	try {
		await promiseSpinner(
			ImageRegistriesService.createImageRegistry({
				domain: configureArgs.DOMAIN,
				is_public: false,
				auth: {
					public_credential: publicCredential,
					private_credential,
				},
				kind: registryType.type,
			})
		);
	} catch (e) {
		if (e instanceof ApiError) {
			if (e.status === 409) {
				throw new UserError(
					`A registry with the domain ${configureArgs.DOMAIN} already exists. Use "wrangler containers registries delete ${configureArgs.DOMAIN}" to delete it first if you want to reconfigure it.`,
					{
						telemetryMessage:
							"containers registries configure registry already exists",
					}
				);
			}
			throw new APIError({
				status: e.status,
				text: "Error configuring container registry:\n" + formatError(e),
				telemetryMessage: false,
			});
		} else {
			throw e;
		}
	}

	endSection("Registry configuration completed");
}

async function promptForSecretName(secretType?: string): Promise<string> {
	while (true) {
		try {
			const res = await prompt(`Secret name:`, {
				defaultValue: `${secretType?.replaceAll(" ", "_")}`,
			});

			validateSecretName(res);
			return res;
		} catch (e) {
			log((e as Error).message);
			continue;
		}
	}
}

interface ResolveSecretSelectionOptions {
	configureArgs: HandlerArgs<typeof registryConfigureArgs>;
	config: Config;
	accountId: string;
	storeId: string;
	secretType?: string;
}

/**
 * If the Secrets Store secret already exists, it is reused by reference and no
 * private credential is read; otherwise the caller reads the private credential
 * and creates the secret.
 */
async function resolveSecretSelection(
	options: ResolveSecretSelectionOptions
): Promise<{ secretName: string; secretExists: boolean }> {
	let secretName =
		options.configureArgs.secretName ??
		(await promptForSecretName(options.secretType));

	while (true) {
		const existingSecretId = await getSecretByName(
			options.config,
			options.accountId,
			options.storeId,
			secretName
		);

		// secret doesn't exist - caller will create it
		if (!existingSecretId) {
			return { secretName, secretExists: false };
		}

		// secret exists + skipConfirmation - default to reusing the secret
		if (options.configureArgs.skipConfirmation) {
			log(
				`Using existing secret "${secretName}" from secret store with id: ${options.storeId}.\n`
			);
			return { secretName, secretExists: true };
		}

		// secret exists but not skipping confirmation - ask user if they want to reuse the secret
		startSection(
			`The provided secret name "${secretName}" is already in-use within the secret store. (Store ID: ${options.storeId})`
		);

		const reuseExisting = await confirm(
			`Do you want to reuse the existing secret? If not, then you'll be prompted to pick a new name.`
		);

		if (reuseExisting) {
			log(
				`Using existing secret "${secretName}" from secret store with id: ${options.storeId}.\n`
			);
			return { secretName, secretExists: true };
		}

		secretName = await promptForSecretName(options.secretType);
	}
}

async function promptForRegistryPrivateCredential(
	secretType?: string
): Promise<string> {
	if (isNonInteractiveOrCI()) {
		// Non-interactive mode: expect JSON input via stdin
		const stdinInput = trimTrailingWhitespace(await readFromStdin());
		if (!stdinInput) {
			throw new UserError(
				`No input provided. In non-interactive mode, please pipe in the ${secretType} secret via stdin.`,
				{
					telemetryMessage:
						"containers registries configure missing secret input",
				}
			);
		}
		return stdinInput;
	}
	const secret = await prompt(`Enter ${secretType ?? "secret"}:`, {
		isSecret: true,
	});
	if (!secret) {
		throw new UserError("Secret cannot be empty.", {
			telemetryMessage: "containers registries configure empty secret",
		});
	}
	return secret;
}

function validateProviderSpecificCredentialFlags(
	configureArgs: HandlerArgs<typeof registryConfigureArgs>,
	registryType: ExternalRegistryKind | "cloudflare"
) {
	for (const flag of providerSpecificCredentialFlags) {
		if (
			configureArgs[flag.argName] !== undefined &&
			registryType !== flag.registryType
		) {
			throw new UserError(
				`--${flag.flagName} can only be used with ${flag.registryName}.`,
				{ telemetryMessage: flag.telemetryMessage }
			);
		}
	}
}

function validateNoExternalRegistryFlags(
	configureArgs: HandlerArgs<typeof registryConfigureArgs>
) {
	const unsupportedFlag =
		configureArgs.publicCredential !== undefined
			? "--public-credential"
			: configureArgs.secretStoreId !== undefined
				? "--secret-store-id"
				: configureArgs.secretName !== undefined
					? "--secret-name"
					: configureArgs.disableSecretsStore
						? "--disable-secrets-store"
						: undefined;

	if (unsupportedFlag !== undefined) {
		throw new UserError(
			`${unsupportedFlag} cannot be used with Cloudflare managed registries.`,
			{
				telemetryMessage:
					"containers registries configure unsupported flag for cloudflare registry",
			}
		);
	}
}

async function resolvePrivateCredential(
	registryType: ExternalRegistryKind,
	secretType: string | undefined,
	publicCredential: string
): Promise<string> {
	if (registryType === ExternalRegistryKind.GAR) {
		const rawKey = await getGarServiceAccountKey(secretType);
		return validateAndEncodeGarKey(rawKey, publicCredential);
	}
	return promptForRegistryPrivateCredential(secretType);
}

/**
 * Resolves the Google service-account key contents for a GAR registry from:
 *  - stdin (non-interactive): a file path, or the key contents (raw JSON or base64).
 *  - an interactive prompt: a file path, or base64-encoded key contents.
 */
async function getGarServiceAccountKey(secretType?: string): Promise<string> {
	if (isNonInteractiveOrCI()) {
		const stdinInput = trimTrailingWhitespace(await readFromStdin());
		if (!stdinInput) {
			throw new UserError(
				"No input provided. In non-interactive mode, pipe the Google service account key (a file path, raw JSON, or base64) via stdin.",
				{
					telemetryMessage:
						"containers registries configure missing gar key input",
				}
			);
		}
		return existsSync(stdinInput)
			? readGarServiceAccountKeyFile(stdinInput)
			: stdinInput;
	}

	const input = await prompt(
		`Enter ${secretType ?? "secret"} (file path or base64):`,
		{ isSecret: true }
	);
	if (!input) {
		throw new UserError("Secret cannot be empty.", {
			telemetryMessage: "containers registries configure empty secret",
		});
	}

	const trimmed = input.trim();
	return existsSync(trimmed) ? readGarServiceAccountKeyFile(trimmed) : input;
}

function readGarServiceAccountKeyFile(path: string): string {
	try {
		return readFileSync(path);
	} catch {
		throw new UserError(
			`Could not read the Google service account key file at "${path}".`,
			{
				telemetryMessage:
					"containers registries configure gar key file unreadable",
			}
		);
	}
}

const registryListArgs = {
	json: {
		type: "boolean",
		description: "Format output as JSON",
		default: false,
	},
} as const satisfies NamedArgDefinitions;

async function registryListCommand(
	listArgs: HandlerArgs<typeof registryListArgs>
) {
	if (!listArgs.json && !isNonInteractiveOrCI()) {
		startSection("List configured container registries");
	}

	try {
		const res = await promiseSpinner(
			ImageRegistriesService.listImageRegistries()
		);
		if (listArgs.json || isNonInteractiveOrCI()) {
			logger.json(res);
		} else if (res.length === 0) {
			endSection("No registries configured for this account");
		} else {
			res.forEach((registry) => {
				updateStatus(registry.domain);
			});
			endSection(`End`);
		}
	} catch (e) {
		if (e instanceof ApiError) {
			throw new APIError({
				status: e.status,
				text: "Error listing container registries:\n" + formatError(e),
				telemetryMessage: false,
			});
		} else {
			throw e;
		}
	}
}

const registryDeleteArgs = {
	DOMAIN: {
		describe: "Domain of the registry to delete",
		type: "string",
		demandOption: true,
	},
	"skip-confirmation": {
		type: "boolean",
		description: "Skip confirmation prompts for registry and secret deletion",
		alias: "y",
		default: false,
	},
} as const satisfies NamedArgDefinitions;

async function registryDeleteCommand(
	deleteArgs: HandlerArgs<typeof registryDeleteArgs>,
	config: Config
) {
	startSection(`Delete registry ${deleteArgs.DOMAIN}`);

	if (!deleteArgs.skipConfirmation) {
		const yes = await confirm(
			`Are you sure you want to delete the registry credentials for ${deleteArgs.DOMAIN}? This action cannot be undone.`
		);
		if (!yes) {
			cancel("The operation has been cancelled");
			return;
		}
	}

	let res: DeleteImageRegistryResponse;

	try {
		res = await promiseSpinner(
			ImageRegistriesService.deleteImageRegistry(deleteArgs.DOMAIN)
		);
	} catch (e) {
		if (e instanceof ApiError) {
			if (e.status === 404) {
				throw new UserError(
					`The registry ${deleteArgs.DOMAIN} does not exist.`,
					{
						telemetryMessage: "containers registries delete registry not found",
					}
				);
			}
			throw new APIError({
				status: e.status,
				text: `Error deleting container registry:\n` + formatError(e),
				telemetryMessage: false,
			});
		} else {
			throw e;
		}
	}

	endSection(`Deleted registry ${deleteArgs.DOMAIN}\n`);

	if (res.secrets_store_ref) {
		// returned as "store-id:secret-name"
		const [storeId, secretName] = res.secrets_store_ref.split(":");

		startSection("Warning: A dangling secret was left behind.");
		if (!deleteArgs.skipConfirmation) {
			const yes = await confirm(
				`Do you want to delete the secret "${secretName}"? (Store ID: ${storeId})`
			);

			if (!yes) {
				endSection("The secret was not deleted.");
				return;
			}
		}

		const accountId = await getOrSelectAccountId(config);

		try {
			const secretId = await promiseSpinner(
				getSecretByName(config, accountId, storeId, secretName)
			);

			if (!secretId) {
				endSection(
					`Secret "${secretName}" not found in store. It may have already been deleted.`
				);
				return;
			}

			await promiseSpinner(deleteSecret(config, accountId, storeId, secretId));
		} catch (e) {
			if (e instanceof ApiError) {
				throw new APIError({
					status: e.status,
					text: `Error deleting secret:\n` + formatError(e),
					telemetryMessage: false,
				});
			} else {
				throw e;
			}
		}

		endSection(`Deleted secret ${res.secrets_store_ref}`);
	}
}

async function registryCredentialsCommand(
	credentialsArgs: {
		DOMAIN?: string;
		expirationMinutes: number;
		push?: boolean;
		pull?: boolean;
		libraryPush?: boolean;
		json?: boolean;
	},
	config: Config
) {
	const cloudflareRegistries = getCloudflareContainerRegistries(config);
	const domain = (
		credentialsArgs.DOMAIN || getCloudflareContainerRegistry(config)
	).toLowerCase();
	if (!isCloudflareContainerRegistry(domain, config)) {
		throw new UserError(
			cloudflareRegistries.length === 1
				? `The credentials command only accepts the Cloudflare managed registry (${cloudflareRegistries[0]}).`
				: "The credentials command only accepts Cloudflare managed registries.",
			{
				telemetryMessage:
					"containers registries credentials unsupported registry",
			}
		);
	}

	if (
		!credentialsArgs.pull &&
		!credentialsArgs.push &&
		!credentialsArgs.libraryPush
	) {
		throw new UserError(
			"You have to specify either --push or --pull in the command.",
			{
				telemetryMessage:
					"containers registries credentials missing permission",
			}
		);
	}

	let credentials;
	try {
		credentials = await ImageRegistriesService.generateImageRegistryCredentials(
			domain,
			{
				expiration_minutes: credentialsArgs.expirationMinutes,
				permissions: [
					...(credentialsArgs.push ? [ImageRegistryPermissions.PUSH] : []),
					...(credentialsArgs.pull ? [ImageRegistryPermissions.PULL] : []),
					...(credentialsArgs.libraryPush
						? [ImageRegistryPermissions.LIBRARY_PUSH]
						: []),
				],
			}
		);
	} catch (e) {
		if (e instanceof ApiError) {
			throw new APIError({
				status: e.status,
				text:
					"Error generating container registry credentials:\n" + formatError(e),
				telemetryMessage: false,
			});
		}
		throw e;
	}
	if (credentialsArgs.json) {
		logger.json(credentials);
	} else {
		logger.log(credentials.password);
	}
}

export const containersRegistriesNamespace = createNamespace({
	metadata: {
		description: "Configure and manage container registries",
		status: "stable",
		owner: "Product: Cloudchamber",
	},
});

export const containersRegistriesConfigureCommand = createCommand({
	metadata: {
		description: "Configure a container registry",
		status: "stable",
		owner: "Product: Cloudchamber",
	},
	args: registryConfigureArgs,
	positionalArgs: ["DOMAIN"],
	async handler(args, { config }) {
		await registryConfigureCommand(args, config);
	},
});

export const containersRegistriesListCommand = createCommand({
	metadata: {
		description: "List all configured container registries",
		status: "stable",
		owner: "Product: Cloudchamber",
	},
	behaviour: {
		printBanner: (args) => !args.json && !isNonInteractiveOrCI(),
	},
	args: registryListArgs,
	async handler(args, { config }) {
		await fillOpenAPIConfiguration(config, containersScope);
		await registryListCommand(args);
	},
});

export const containersRegistriesDeleteCommand = createCommand({
	metadata: {
		description: "Delete a configured container registry",
		status: "stable",
		owner: "Product: Cloudchamber",
	},
	args: registryDeleteArgs,
	positionalArgs: ["DOMAIN"],
	async handler(args, { config }) {
		await fillOpenAPIConfiguration(config, containersScope);
		await registryDeleteCommand(args, config);
	},
});

export const containersRegistriesCredentialsCommand = createCommand({
	metadata: {
		description: "Get a temporary password for a specific domain",
		status: "stable",
		owner: "Product: Cloudchamber",
	},
	behaviour: {
		supportTemporary: true,
		printBanner: (args) => !args.json && !isNonInteractiveOrCI(),
	},
	args: {
		DOMAIN: {
			type: "string",
			describe: "Domain to get credentials for",
		},
		"expiration-minutes": {
			type: "number",
			default: 15,
			description: "How long the credentials should be valid for (in minutes)",
		},
		push: {
			type: "boolean",
			description: "If you want these credentials to be able to push",
		},
		pull: {
			type: "boolean",
			description: "If you want these credentials to be able to pull",
		},
		"library-push": {
			type: "boolean",
			description:
				"If you want these credentials to be able to push to the public library namespace",
			hidden: true,
		},
		json: {
			type: "boolean",
			description: "Format output as JSON",
			default: false,
		},
	},
	positionalArgs: ["DOMAIN"],
	async handler(args, { config }) {
		await fillOpenAPIConfiguration(config, containersScope);
		await registryCredentialsCommand(args, config);
	},
});
