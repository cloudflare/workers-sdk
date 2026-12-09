import {
	addCustomApiHeaders,
	COMPLIANCE_REGION_CONFIG_PUBLIC,
	FatalError,
	getCloudflareApiBaseUrl,
	UserError,
} from "@cloudflare/workers-utils";
import { Headers } from "undici";
import { fetchAuthEndpoint } from "./auth-fetch";
import { POW_MAX_ITERATIONS, solveChallenge } from "./pow";
import type { BufferedResponse } from "./auth-fetch";
import type {
	TemporaryAccountStorage,
	TemporaryPreviewAccount,
} from "./config-file/temporary";
import type {
	TemporaryAccountLogger,
	TemporaryAccountRequest,
} from "./context";
import type { PowSolution } from "./pow";

/** Flag spelling used by consumers that don't specify their own. */
export const DEFAULT_TEMPORARY_ACCOUNT_FLAG = "--temporary-account";

export const TEMPORARY_TERMS_URLS = {
	termsOfService: "https://www.cloudflare.com/terms/",
	privacyPolicy: "https://www.cloudflare.com/privacypolicy/",
} as const;

export const TEMPORARY_TERMS_PROMPT = `You must accept Cloudflare's Terms of Service (${TEMPORARY_TERMS_URLS.termsOfService}) and Privacy Policy (${TEMPORARY_TERMS_URLS.privacyPolicy}) in order to continue. By typing "yes", you agree to these terms. Type "yes" to continue.`;
export const TEMPORARY_TERMS_NOTICE = `Continuing means you accept Cloudflare's Terms of Service (${TEMPORARY_TERMS_URLS.termsOfService}) and Privacy Policy (${TEMPORARY_TERMS_URLS.privacyPolicy}).`;

type TemporaryAccountPayload = {
	account?: {
		id?: string;
		name?: string;
		type?: string;
		apiToken?: string;
		tokenId?: string;
		expiresAt?: string;
	};
	claim?: {
		token?: string;
		url?: string;
		expiresAt?: string;
	};
	eventCodeAccepted?: boolean;
};

type TemporaryAccountResponse = {
	result?: TemporaryAccountPayload;
};

const EVENT_ACCOUNT_ERRORS = new Map<
	number,
	{ message: string; telemetryMessage: string; fatal?: true }
>([
	[
		1035,
		{
			message: "The event code is malformed. Check it and try again.",
			telemetryMessage: "deploy temporary event code invalid",
		},
	],
	[
		1036,
		{
			message: "The event code was not found. Check it and try again.",
			telemetryMessage: "deploy temporary event not found",
		},
	],
	[
		1037,
		{
			message: "This event has not started yet.",
			telemetryMessage: "deploy temporary event not started",
		},
	],
	[
		1038,
		{
			message: "This event has ended.",
			telemetryMessage: "deploy temporary event expired",
		},
	],
	[
		1039,
		{
			message: "This event is disabled. Contact the event organizer.",
			telemetryMessage: "deploy temporary event disabled",
		},
	],
	[
		1040,
		{
			message: "This event has no temporary accounts remaining.",
			telemetryMessage: "deploy temporary event exhausted",
		},
	],
	[
		1041,
		{
			message:
				"The event account could not be prepared. Try again later or contact the event organizer.",
			telemetryMessage: "deploy temporary event provisioning unavailable",
			fatal: true,
		},
	],
]);

function getResponseErrorCode(body: unknown): number | undefined {
	if (typeof body !== "object" || body === null || !("errors" in body)) {
		return undefined;
	}

	const { errors } = body;
	if (!Array.isArray(errors) || errors.length === 0) {
		return undefined;
	}

	const [error] = errors;
	if (typeof error !== "object" || error === null || !("code" in error)) {
		return undefined;
	}

	return typeof error.code === "number" ? error.code : undefined;
}

function getEventAccountError(
	response: BufferedResponse
): UserError | FatalError | undefined {
	let body: unknown;
	try {
		body = JSON.parse(response.text);
	} catch {
		return undefined;
	}

	const errorCode = getResponseErrorCode(body);
	if (errorCode === undefined) {
		return undefined;
	}

	const eventError = EVENT_ACCOUNT_ERRORS.get(errorCode);
	if (!eventError) {
		return undefined;
	}

	const options = { telemetryMessage: eventError.telemetryMessage };
	if (eventError.fatal) {
		return new FatalError(eventError.message, options);
	}
	return new UserError(eventError.message, options);
}

function getTemporaryPreviewUrl(): string {
	return `${getCloudflareApiBaseUrl(COMPLIANCE_REGION_CONFIG_PUBLIC)}/provisioning/previews`;
}

function getTemporaryPreviewChallengeUrl(): string {
	return `${getTemporaryPreviewUrl()}/challenge`;
}

function isFutureTimestamp(timestamp: string): boolean {
	const parsed = Date.parse(timestamp);
	return !Number.isNaN(parsed) && parsed > Date.now();
}

/**
 * Read the cached temporary preview account from the injected storage,
 * validating that it has all required fields and that neither the account nor
 * the claim has expired. Returns `undefined` when there is no usable cache.
 */
export function getCachedTemporaryPreviewAccount(
	storage: TemporaryAccountStorage
): TemporaryPreviewAccount | undefined {
	// `storage.read()` returns `undefined` for the empty state per the
	// `ConfigStorage<T>` contract. Genuine errors (e.g. filesystem
	// permission failures) propagate so the user sees them rather than
	// silently being treated as "no temporary account cached".
	const temporaryPreviewAccount = storage.read();

	if (!temporaryPreviewAccount) {
		return undefined;
	}

	if (
		!temporaryPreviewAccount.account?.id ||
		!temporaryPreviewAccount.account?.apiToken ||
		!temporaryPreviewAccount.account?.name ||
		!temporaryPreviewAccount.claim?.url ||
		!isFutureTimestamp(temporaryPreviewAccount.account?.expiresAt ?? "") ||
		!isFutureTimestamp(temporaryPreviewAccount.claim?.expiresAt ?? "")
	) {
		return undefined;
	}

	return temporaryPreviewAccount;
}

type PowChallengeResponse = {
	result?: {
		challengeToken?: string;
		seed?: string;
		k?: number;
		g?: number;
	};
};

/**
 * Requests and solves the proof-of-work challenge required for provisioning.
 *
 * @param temporaryAccountLogger Logger used to report challenge progress.
 * @param cliDisplayName Consumer name used in actionable errors.
 * @returns The proof-of-work solution required by the provisioning request.
 */
async function requestPowSolution(
	temporaryAccountLogger: TemporaryAccountLogger,
	cliDisplayName: string
): Promise<PowSolution> {
	const headers = new Headers({ "Content-Type": "application/json" });
	addCustomApiHeaders(headers);
	const response = await fetchAuthEndpoint(
		getTemporaryPreviewChallengeUrl(),
		{
			method: "POST",
			headers,
			body: "{}",
		},
		{
			messagePrefix: "Could not reach the Cloudflare temporary account service",
			telemetryMessage: "deploy temporary account challenge unreachable",
			createError: (message, options) => new FatalError(message, options),
		}
	);

	if (!response.ok) {
		throw new FatalError(
			`Failed to request a proof-of-work challenge (${response.status} ${response.statusText}).`,
			{ telemetryMessage: "deploy temporary account challenge failed" }
		);
	}

	let body: PowChallengeResponse;
	try {
		body = JSON.parse(response.text) as PowChallengeResponse;
	} catch {
		throw new FatalError(
			`Failed to request a proof-of-work challenge. Received an invalid response (${response.status} ${response.statusText}).`,
			{
				telemetryMessage: "deploy temporary account challenge invalid response",
			}
		);
	}

	const { challengeToken, seed, k, g } = body.result ?? {};
	if (
		challengeToken === undefined ||
		seed === undefined ||
		k === undefined ||
		g === undefined
	) {
		throw new FatalError(
			"Failed to request a proof-of-work challenge because the response was missing required fields.",
			{ telemetryMessage: "deploy temporary account challenge incomplete" }
		);
	}

	if (
		!Number.isInteger(k) ||
		!Number.isInteger(g) ||
		k <= 0 ||
		g <= 0 ||
		k * g > POW_MAX_ITERATIONS ||
		Buffer.from(seed, "base64url").length !== 32
	) {
		throw new FatalError(
			`The proof-of-work challenge is not supported by this version of ${cliDisplayName}.`,
			{
				telemetryMessage:
					"deploy temporary account challenge difficulty unsupported",
			}
		);
	}

	temporaryAccountLogger.log("Solving proof-of-work challenge…");
	return solveChallenge({ challengeToken, seed, k, g });
}

/**
 * Provision a brand new temporary preview account from the public provisioning
 * endpoint.
 *
 * @param temporaryAccountLogger Logger used to report provisioning progress.
 * @param request Optional inputs for event-scoped account provisioning.
 * @param cliDisplayName Consumer name used in actionable errors.
 * @returns The newly provisioned temporary preview account.
 */
export async function createTemporaryPreviewAccount(
	temporaryAccountLogger: TemporaryAccountLogger,
	request?: TemporaryAccountRequest,
	cliDisplayName = "Wrangler"
): Promise<TemporaryPreviewAccount> {
	const pow = await requestPowSolution(temporaryAccountLogger, cliDisplayName);

	const headers = new Headers({ "Content-Type": "application/json" });
	addCustomApiHeaders(headers);
	const response = await fetchAuthEndpoint(
		getTemporaryPreviewUrl(),
		{
			method: "POST",
			headers,
			body: JSON.stringify({
				termsOfService: TEMPORARY_TERMS_URLS.termsOfService,
				privacyPolicy: TEMPORARY_TERMS_URLS.privacyPolicy,
				acceptTermsOfService: "yes",
				challengeToken: pow.challengeToken,
				solution: pow.solution,
				...(request?.eventCode ? { eventCode: request.eventCode } : {}),
			}),
		},
		{
			messagePrefix: "Could not reach the Cloudflare temporary account service",
			telemetryMessage: "deploy temporary account create unreachable",
			createError: (message, options) => new FatalError(message, options),
		}
	);

	if (!response.ok) {
		if (request?.eventCode) {
			const eventError = getEventAccountError(response);
			if (eventError) {
				throw eventError;
			}
		}
		throw new FatalError(
			`Failed to create a temporary preview account (${response.status} ${response.statusText}).`,
			{ telemetryMessage: "deploy temporary account create failed" }
		);
	}

	let responseBody: TemporaryAccountResponse;

	try {
		responseBody = JSON.parse(response.text) as TemporaryAccountResponse;
	} catch {
		throw new FatalError(
			`Failed to create a temporary preview account. Received an invalid response (${response.status} ${response.statusText}).`,
			{ telemetryMessage: "deploy temporary account invalid response" }
		);
	}

	const previewAccount = responseBody.result;
	const accountId = previewAccount?.account?.id;
	const accountName = previewAccount?.account?.name;
	const apiToken = previewAccount?.account?.apiToken;
	const accountExpiresAt = previewAccount?.account?.expiresAt;
	const claimUrl = previewAccount?.claim?.url;
	const claimExpiresAt = previewAccount?.claim?.expiresAt;
	const eventCodeAccepted = previewAccount?.eventCodeAccepted;

	if (
		accountId === undefined ||
		accountName === undefined ||
		apiToken === undefined ||
		accountExpiresAt === undefined ||
		claimUrl === undefined ||
		claimExpiresAt === undefined
	) {
		throw new FatalError(
			"Failed to create a temporary preview account because the response was missing required fields.",
			{ telemetryMessage: "deploy temporary account response incomplete" }
		);
	}

	if (request?.eventCode && eventCodeAccepted !== true) {
		throw new FatalError(
			"Failed to create a temporary preview account because the response did not acknowledge the event code.",
			{
				telemetryMessage: "deploy temporary event acknowledgement missing",
			}
		);
	}

	return {
		account: {
			id: accountId,
			name: accountName,
			apiToken,
			expiresAt: accountExpiresAt,
		},
		claim: {
			url: claimUrl,
			expiresAt: claimExpiresAt,
		},
	};
}

/**
 * Return the cached temporary preview account if one is still valid, otherwise
 * mint a fresh one after terms acceptance and persist it to the injected
 * storage.
 *
 * @param options Storage, prompting, logging, and consumer presentation inputs.
 * @returns The active temporary preview account and whether it came from cache.
 */
export async function getOrCreateTemporaryPreviewAccount(options: {
	storage: TemporaryAccountStorage;
	prompt: (question: string, notice: string) => Promise<boolean>;
	temporaryAccountLogger: TemporaryAccountLogger;
	/** Consumer name used in temporary-account errors. */
	cliDisplayName?: string;
	/** Consumer temporary-account flag spelling. Defaults to `--temporary-account`. */
	temporaryAccountFlag?: string;
	/** Consumer command used to clear a cached temporary account. */
	logoutCommand?: string;
	request?: TemporaryAccountRequest;
}): Promise<{
	account: TemporaryPreviewAccount;
	cached: boolean;
}> {
	const cachedPreviewAccount = getCachedTemporaryPreviewAccount(
		options.storage
	);
	if (cachedPreviewAccount) {
		if (options.request?.eventCode) {
			throw new UserError(
				`A temporary account is already cached. Rerun without --event-code to reuse it, or run \`${options.logoutCommand ?? "wrangler logout"}\` and retry to create an account for this event.`,
				{
					telemetryMessage: "deploy temporary event cache conflict",
				}
			);
		}
		return { account: cachedPreviewAccount, cached: true };
	}

	const termsAccepted = await options.prompt(
		TEMPORARY_TERMS_PROMPT,
		TEMPORARY_TERMS_NOTICE
	);

	if (!termsAccepted) {
		throw new UserError(
			`You must accept Cloudflare's Terms of Service (${TEMPORARY_TERMS_URLS.termsOfService}) and Privacy Policy (${TEMPORARY_TERMS_URLS.privacyPolicy}) to use ${options.temporaryAccountFlag ?? DEFAULT_TEMPORARY_ACCOUNT_FLAG}.`,
			{ telemetryMessage: "user temporary terms not accepted" }
		);
	}

	const temporaryPreviewAccount = await createTemporaryPreviewAccount(
		options.temporaryAccountLogger,
		options.request,
		options.cliDisplayName
	);
	options.storage.write(temporaryPreviewAccount);

	return { account: temporaryPreviewAccount, cached: false };
}
