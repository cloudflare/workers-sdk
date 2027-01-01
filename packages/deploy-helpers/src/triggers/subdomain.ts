import {
	APIError,
	getComplianceRegionSubdomain,
	retryOnAPIFailure,
	UserError,
} from "@cloudflare/workers-utils";
import { configFileName } from "@cloudflare/workers-utils/config";
import chalk from "chalk";
import { WORKER_NOT_FOUND_ERR_CODE } from "../deploy/helpers/worker-not-found-error";
import { confirm, fetchResult, logger, prompt } from "../shared/context";
import type { ComplianceConfig } from "@cloudflare/workers-utils";

type WorkersDevSubdomainRegistrationContext = "workers_dev" | "workflows";

type GetWorkersDevSubdomainOptions = {
	abortSignal?: AbortSignal | undefined;
	autoRegisterSubdomain?: string | undefined;
	configPath?: string | undefined;
	registrationContext?: WorkersDevSubdomainRegistrationContext | undefined;
};

type WorkersDevSubdomainLookup =
	| { subdomain: string }
	| { unauthorizedError: APIError };

export type WorkerSubdomain = {
	enabled: boolean;
	previews_enabled: boolean;
	url?: string;
	/** Includes the leading "-" separator. */
	preview_url_suffix?: string;
	/** The email fields are returned only for an account that has the workers.dev email address. */
	email_enabled?: boolean | null;
	email_active?: boolean;
	email_inactive_reason?: string;
};

function toValidSubdomain(input: string): string {
	const subdomain = input
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/^-+/, "")
		.slice(0, 63)
		.replace(/-+$/, "");

	return subdomain || "my-worker";
}

/**
 * Gets the <user-subdomain>.(fed.)workers.dev URL for the given account.
 */
export async function getWorkersDevSubdomain(
	complianceConfig: ComplianceConfig,
	accountId: string,
	options: GetWorkersDevSubdomainOptions = {}
): Promise<string> {
	const result = await getWorkersDevSubdomainInternal(
		complianceConfig,
		accountId,
		options
	);
	if ("unauthorizedError" in result) {
		throw result.unauthorizedError;
	}
	return result.subdomain;
}

async function getWorkersDevSubdomainInternal(
	complianceConfig: ComplianceConfig,
	accountId: string,
	options: GetWorkersDevSubdomainOptions
): Promise<WorkersDevSubdomainLookup> {
	const {
		abortSignal,
		autoRegisterSubdomain,
		configPath,
		registrationContext = "workers_dev",
	} = options;

	try {
		// note: API docs say that this field is "name", but they're lying.
		const { subdomain } = await fetchResult<{ subdomain: string }>(
			complianceConfig,
			`/accounts/${accountId}/workers/subdomain`,
			undefined,
			undefined,
			abortSignal
		);
		return {
			subdomain: `${subdomain}${getComplianceRegionSubdomain(complianceConfig)}.workers.dev`,
		};
	} catch (e) {
		if (e instanceof APIError && e.code === 10000) {
			return { unauthorizedError: e };
		}

		const error = e as { code?: number };
		if (typeof error !== "object" || !error || error.code !== 10007) {
			throw e;
		}
	}

	// 10007 error code: not found
	// https://api.cloudflare.com/#worker-subdomain-get-subdomain
	logger.warn(getRegistrationWarning(registrationContext));
	if (autoRegisterSubdomain) {
		return {
			subdomain: await registerSubdomain(
				complianceConfig,
				accountId,
				configPath,
				registrationContext,
				autoRegisterSubdomain
			),
		};
	}

	const wantsToRegister = await confirm(
		"Would you like to register a workers.dev subdomain now?",
		{ fallbackValue: false }
	);
	if (!wantsToRegister) {
		throw getRegistrationDeclinedError(
			registrationContext,
			accountId,
			configPath
		);
	}

	return {
		subdomain: await registerSubdomain(
			complianceConfig,
			accountId,
			configPath,
			registrationContext
		),
	};
}

/**
 * Gets the account's workers.dev hostname when the token can read it.
 *
 * Granular Worker tokens may manage a Worker without access to account-level
 * subdomain metadata. Callers should use this helper only when the hostname is
 * optional and the Worker-scoped API can validate the requested operation.
 */
export async function getWorkersDevSubdomainIfAccessible(
	complianceConfig: ComplianceConfig,
	accountId: string,
	options: GetWorkersDevSubdomainOptions = {}
): Promise<string | undefined> {
	const result = await getWorkersDevSubdomainInternal(
		complianceConfig,
		accountId,
		options
	);
	// The Worker upload is authoritative when a granular token cannot read
	// account-level subdomain metadata.
	return "unauthorizedError" in result ? undefined : result.subdomain;
}

/**
 * Gets the Worker-scoped subdomain configuration and routable URLs.
 *
 * @param options - Allow the script subdomain fallback after a successful first upload,
 * when the Worker resource may not yet be readable.
 */
export async function getWorkerSubdomain(
	complianceConfig: ComplianceConfig,
	accountId: string,
	workerName: string,
	options: { fallbackToScriptOnNotFound?: boolean } = {}
): Promise<WorkerSubdomain> {
	let subdomain: Partial<WorkerSubdomain>;
	try {
		const worker = await retryOnAPIFailure(
			() =>
				fetchResult<{ subdomain: Partial<WorkerSubdomain> }>(
					complianceConfig,
					`/accounts/${accountId}/workers/workers/${workerName}`
				),
			logger
		);
		subdomain = worker.subdomain;
	} catch (error) {
		if (
			!options.fallbackToScriptOnNotFound ||
			!(error instanceof APIError) ||
			error.status !== 404 ||
			error.code !== WORKER_NOT_FOUND_ERR_CODE
		) {
			throw error;
		}
		subdomain = await retryOnAPIFailure(
			() =>
				fetchResult<Pick<WorkerSubdomain, "enabled" | "previews_enabled">>(
					complianceConfig,
					`/accounts/${accountId}/workers/scripts/${workerName}/subdomain`
				),
			logger
		);
	}
	return {
		...subdomain,
		enabled: subdomain.enabled ?? false,
		previews_enabled: subdomain.previews_enabled ?? false,
	};
}

function getRegistrationWarning(
	registrationContext: WorkersDevSubdomainRegistrationContext
): string {
	switch (registrationContext) {
		case "workflows":
			return "You need to register a workers.dev subdomain before deploying Workflows";
		case "workers_dev":
			return "You need to register a workers.dev subdomain before publishing to workers.dev";
		default: {
			const _exhaustive: never = registrationContext;
			return _exhaustive;
		}
	}
}

function getRegistrationDeclinedError(
	registrationContext: WorkersDevSubdomainRegistrationContext,
	accountId: string,
	configPath: string | undefined
): UserError {
	const onboardingLink = `https://dash.cloudflare.com/${accountId}/workers/onboarding`;
	switch (registrationContext) {
		case "workflows":
			return new UserError(
				`Workflows require your account to have a workers.dev subdomain. Register a workers.dev subdomain here:\n${onboardingLink}`,
				{
					telemetryMessage: "workflows workers dev registration declined",
				}
			);
		case "workers_dev": {
			const solutionMessage = `You can either deploy your worker to one or more routes by specifying them in your ${configFileName(configPath)} file, or register a workers.dev subdomain here:`;
			return new UserError(`${solutionMessage}\n${onboardingLink}`, {
				telemetryMessage: "routes workers dev registration declined",
			});
		}
		default: {
			const _exhaustive: never = registrationContext;
			return _exhaustive;
		}
	}
}

async function registerSubdomain(
	complianceConfig: ComplianceConfig,
	accountId: string,
	configPath: string | undefined,
	registrationContext: WorkersDevSubdomainRegistrationContext,
	automaticSubdomain?: string
): Promise<string> {
	let subdomain: string | undefined;
	let suggestedSubdomain = automaticSubdomain
		? toValidSubdomain(automaticSubdomain)
		: undefined;

	while (subdomain === undefined) {
		const potentialName =
			suggestedSubdomain ??
			(await prompt(
				"What would you like your workers.dev subdomain to be? It will be accessible at https://<subdomain>.workers.dev"
			));
		suggestedSubdomain = undefined;

		if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(potentialName)) {
			logger.warn(
				`${potentialName} is invalid, please choose another subdomain.`
			);
			continue;
		}

		try {
			await fetchResult<{ subdomain: string }>(
				complianceConfig,
				`/accounts/${accountId}/workers/subdomains/${potentialName}`
			);
		} catch (err) {
			const subdomainAvailabilityCheckError = err as { code?: number };

			if (
				typeof subdomainAvailabilityCheckError === "object" &&
				!!subdomainAvailabilityCheckError
			) {
				if (subdomainAvailabilityCheckError.code === 10032) {
					// oddly enough, this is a `subdomain_unavailable` error, meaning...that the subdomain
					// doesn't exist. and we can register it. this is exactly how the dashboard does it.
				} else if (subdomainAvailabilityCheckError.code === 10031) {
					if (automaticSubdomain) {
						throw new UserError(
							`Could not automatically register "${potentialName}" as your workers.dev subdomain because the name is unavailable. Register a different subdomain at https://dash.cloudflare.com/${accountId}/workers/onboarding.`,
							{
								telemetryMessage:
									"workers dev automatic registration name unavailable",
							}
						);
					}
					logger.error(
						"Subdomain is unavailable, please try a different subdomain"
					);
					continue;
				} else {
					if (automaticSubdomain) {
						throw new UserError(
							`Could not verify whether "${potentialName}" is available as your \`workers.dev\` subdomain. Register a subdomain at https://dash.cloudflare.com/${accountId}/workers/onboarding.`,
							{
								telemetryMessage:
									"workers dev automatic registration availability check failed",
							}
						);
					}
					logger.error("An unexpected error occurred, please try again.");
					continue;
				}
			}
		}

		const ok =
			automaticSubdomain !== undefined ||
			(await confirm(
				`Creating a workers.dev subdomain for your account at ${chalk.blue(
					chalk.underline(
						`https://${potentialName}${getComplianceRegionSubdomain(complianceConfig)}.workers.dev`
					)
				)}. Ok to proceed?`
			));
		if (!ok) {
			throw getRegistrationDeclinedError(
				registrationContext,
				accountId,
				configPath
			);
		}

		try {
			const result = await fetchResult<{ subdomain: string }>(
				complianceConfig,
				`/accounts/${accountId}/workers/subdomain`,
				{
					method: "PUT",
					body: JSON.stringify({ subdomain: potentialName }),
				}
			);
			subdomain = result.subdomain;
		} catch (err) {
			const subdomainCreationError = err as { code?: number };
			if (automaticSubdomain) {
				throw new UserError(
					`Could not automatically register "${potentialName}" as your \`workers.dev\` subdomain. Register a subdomain at https://dash.cloudflare.com/${accountId}/workers/onboarding.`,
					{
						telemetryMessage:
							"workers dev automatic registration creation failed",
					}
				);
			}
			if (
				typeof subdomainCreationError === "object" &&
				!!subdomainCreationError &&
				subdomainCreationError.code !== undefined
			) {
				switch (subdomainCreationError.code) {
					case 10031:
						logger.error(
							"Subdomain is unavailable, please try a different subdomain."
						);
						break;
					default:
						logger.error("An unexpected error occurred, please try again.");
						break;
				}
			}
		}
	}

	logger.log("Success! It may take a few minutes for DNS records to update.");
	logger.log(
		`Visit ${chalk.blue(
			chalk.underline(
				`https://dash.cloudflare.com/${accountId}/workers/subdomain`
			)
		)} to edit your workers.dev subdomain`
	);

	return `${subdomain}${getComplianceRegionSubdomain(complianceConfig)}.workers.dev`;
}
