import assert from "node:assert";
import { isIP } from "node:net";
import { ApiError } from "@cloudflare/containers-shared";
import {
	AuthenticationError,
	ErrorAuthServerUnreachable,
} from "@cloudflare/workers-auth/wrangler";
import {
	APIError,
	CommandLineArgsError,
	COMPLIANCE_REGION_CONFIG_UNKNOWN,
	JsonFriendlyFatalError,
	ParseError,
	parseRetryAfterValue,
	renderError,
	UserError,
} from "@cloudflare/workers-utils";
import chalk from "chalk";
import { Cloudflare } from "cloudflare";
import dedent from "ts-dedent";
import { createCLIParser } from "..";
import { readConfig } from "../config";
import {
	isBuildFailure,
	isBuildFailureFromCause,
} from "../deployment-bundle/build-failures";
import { logBuildFailure, logger } from "../logger";
import { captureGlobalException } from "../sentry";
import { getAuthFromEnv } from "../user";
import { whoami } from "../user/whoami";
import { logDidYouMean } from "../utils/did-you-mean";
import { logPossibleBugMessage } from "../utils/logPossibleBugMessage";
import type { ReadConfigCommandArgs } from "../config";
import type { ComplianceConfig } from "@cloudflare/workers-utils";

/**
 * SSL/TLS certificate error messages that indicate a corporate proxy or VPN
 * may be intercepting HTTPS traffic with a custom root certificate.
 */
const SSL_ERROR_SELF_SIGNED_CERT =
	"self-signed certificate in certificate chain";
const SSL_ERROR_UNABLE_TO_VERIFY = "unable to verify the first certificate";
const SSL_ERROR_UNABLE_TO_GET_ISSUER = "unable to get local issuer certificate";

const SSL_CERT_ERROR_MESSAGES = [
	SSL_ERROR_SELF_SIGNED_CERT,
	SSL_ERROR_UNABLE_TO_VERIFY,
	SSL_ERROR_UNABLE_TO_GET_ISSUER,
];

const SSL_CERT_ERROR_CODES = new Set([
	"UNABLE_TO_GET_ISSUER_CERT",
	"UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
	"UNABLE_TO_VERIFY_LEAF_SIGNATURE",
	"SELF_SIGNED_CERT_IN_CHAIN",
	"CERT_UNTRUSTED",
]);

const DEPTH_ZERO_SELF_SIGNED_CERT_CODE = "DEPTH_ZERO_SELF_SIGNED_CERT";

const MAX_CAUSE_DEPTH = 10;

function readErrorCode(e: unknown): string | undefined {
	if (
		e !== null &&
		typeof e === "object" &&
		"code" in e &&
		typeof e.code === "string" &&
		e.code.length > 0
	) {
		return e.code;
	}
	return undefined;
}

function collectErrorChain(
	e: unknown,
	options?: { includeAggregateErrors?: boolean }
): unknown[] {
	const includeAggregateErrors = options?.includeAggregateErrors ?? true;
	const chain: unknown[] = [];
	const seen = new Set<unknown>();

	function visit(current: unknown, depth: number): void {
		if (
			current === undefined ||
			current === null ||
			seen.has(current) ||
			depth >= MAX_CAUSE_DEPTH
		) {
			return;
		}
		seen.add(current);
		chain.push(current);
		if (includeAggregateErrors && current instanceof AggregateError) {
			for (const entry of current.errors) {
				visit(entry, depth + 1);
			}
		}
		// Follow `cause` on Error instances as well as plain error-like wrappers
		// (such as StartDevWorker `ErrorEvent` and `SerializedError` objects).
		if (typeof current === "object" && "cause" in current) {
			visit(current.cause, depth + 1);
		}
	}

	visit(e, 0);
	return chain;
}

/**
 * Multi-step operations (such as partial trigger deployments) throw a
 * `UserError` whose direct `cause` is an `AggregateError` listing every failed
 * step. Single-cause early-return handlers (DNS, timeout, permission, ENOENT)
 * must not hijack these composite summaries and hide sibling failures.
 */
function isCompositeUserError(e: unknown): boolean {
	return (
		e instanceof UserError &&
		!(e instanceof ErrorAuthServerUnreachable) &&
		e.cause instanceof AggregateError
	);
}

function findErrorPath(e: unknown): string | null {
	for (const entry of collectErrorChain(e, { includeAggregateErrors: false })) {
		if (
			entry !== null &&
			typeof entry === "object" &&
			"path" in entry &&
			typeof entry.path === "string" &&
			entry.path.length > 0
		) {
			return entry.path;
		}
	}
	return null;
}

/**
 * Extract curated user-facing messages (`UserError` and any nested
 * `ErrorAuthServerUnreachable`) so early-return network error handlers keep
 * actionable context (such as post-deploy warnings, auth-refresh hints, or
 * failing endpoint URLs) without dumping raw `TypeError("fetch failed")`
 * wrapper text.
 */
function collectUserFacingDetails(e: unknown): string[] {
	const detailLines: string[] = [];
	const pushUnique = (message: string | undefined) => {
		const trimmed = message?.trim();
		if (
			trimmed &&
			!detailLines.some((existing) => existing.includes(trimmed))
		) {
			detailLines.push(trimmed);
		}
	};

	const chain = collectErrorChain(e);
	const firstUserError = chain.find(
		(entry): entry is UserError => entry instanceof UserError
	);
	if (firstUserError) {
		pushUnique(firstUserError.message);
	}
	const unreachableCause = chain.find(
		(entry): entry is ErrorAuthServerUnreachable =>
			entry instanceof ErrorAuthServerUnreachable
	);
	if (unreachableCause) {
		pushUnique(unreachableCause.message);
	}
	return detailLines;
}

/**
 * Check if an error (or any error in its cause chain) is related to SSL/TLS
 * certificate validation, which commonly occurs when a corporate proxy or VPN
 * intercepts HTTPS traffic.
 */
function isCertificateError(e: unknown): boolean {
	const chain = collectErrorChain(e);
	let hasDepthZeroSelfSignedCert = false;
	for (const entry of chain) {
		const code = readErrorCode(entry);
		if (code && SSL_CERT_ERROR_CODES.has(code)) {
			return true;
		}
		if (code === DEPTH_ZERO_SELF_SIGNED_CERT_CODE) {
			hasDepthZeroSelfSignedCert = true;
		}
		const message = entry instanceof Error ? entry.message : String(entry);
		if (
			SSL_CERT_ERROR_MESSAGES.some((errorText) => message.includes(errorText))
		) {
			return true;
		}
	}
	// A depth-0 self-signed leaf certificate commonly comes from a local HTTPS
	// dev server or custom origin, so only attribute it to a corporate proxy or
	// VPN when the failing request targeted a Cloudflare endpoint.
	return (
		hasDepthZeroSelfSignedCert &&
		chain.some((entry) => isCloudflareEndpoint(entry))
	);
}

/**
 * Permission errors (EPERM, EACCES) are caused by file system
 * permissions that users need to fix outside of their code, so we present
 * a helpful message instead of reporting to Sentry.
 *
 * @param e - The error to check
 * @returns `true` if the error is a permission error, `false` otherwise
 */
function isPermissionError(e: unknown): boolean {
	if (isCompositeUserError(e)) {
		return false;
	}
	return collectErrorChain(e, { includeAggregateErrors: false }).some(
		(entry) => {
			const code = readErrorCode(entry);
			return (
				(code === "EPERM" || code === "EACCES") &&
				typeof entry === "object" &&
				entry !== null &&
				"message" in entry
			);
		}
	);
}

/**
 * File not found errors (ENOENT) occur when users reference files or directories
 * that don't exist. We present a helpful message instead of reporting to Sentry.
 *
 * @param e - The error to check
 * @returns `true` if the error is a file not found error, `false` otherwise
 */
function isFileNotFoundError(e: unknown): boolean {
	if (isCompositeUserError(e)) {
		return false;
	}
	return collectErrorChain(e, { includeAggregateErrors: false }).some(
		(entry) => {
			return (
				readErrorCode(entry) === "ENOENT" &&
				typeof entry === "object" &&
				entry !== null &&
				"message" in entry
			);
		}
	);
}

/**
 * Check if a text string contains a reference to Cloudflare's API domains.
 * This is a safety precaution to only handle errors related to Cloudflare's
 * infrastructure, not user endpoints.
 *
 * @param text - The text to check for Cloudflare API references
 * @returns `true` if the text contains a Cloudflare API domain, `false` otherwise
 */
function isCloudflareAPI(text: string): boolean {
	return (
		text.includes("api.cloudflare.com") || text.includes("dash.cloudflare.com")
	);
}

/**
 * Check if an error entry explicitly names a Cloudflare API or OAuth endpoint
 * rather than merely containing a dashboard help link (such as
 * `https://dash.cloudflare.com/?to=...`). Used when falling back to outer
 * wrapper messages for URL-less `TimeoutError` or host-less `ENOTFOUND` causes.
 */
function isCloudflareEndpoint(entry: unknown): boolean {
	const message = entry instanceof Error ? entry.message : String(entry);
	if (entry instanceof ErrorAuthServerUnreachable) {
		return isCloudflareAPI(message);
	}
	return (
		message.includes("api.cloudflare.com") ||
		message.includes("dash.cloudflare.com/oauth2")
	);
}

/**
 * DNS resolution failures (ENOTFOUND) to Cloudflare's API are
 * caused by network connectivity or DNS problems, so we present
 * a helpful message instead of reporting to Sentry.
 *
 * @param e - The error to check
 * @returns `true` if the error is a DNS resolution failure to Cloudflare's API, `false` otherwise
 */
function isCloudflareAPIDNSError(e: unknown): boolean {
	if (isCompositeUserError(e)) {
		return false;
	}
	// Only handle DNS errors to Cloudflare APIs
	const chain = collectErrorChain(e);
	const dnsEntries = chain.filter(
		(entry) => readErrorCode(entry) === "ENOTFOUND"
	);
	if (dnsEntries.length === 0) {
		return false;
	}

	let hasIndeterminateHost = false;
	for (const dnsEntry of dnsEntries) {
		// If the DNS error explicitly identifies the hostname that failed lookup
		// (e.g. a broken HTTPS_PROXY host), use that rather than an outer wrapper
		// message that names the intended Cloudflare URL.
		if (
			typeof dnsEntry === "object" &&
			dnsEntry !== null &&
			"hostname" in dnsEntry &&
			typeof dnsEntry.hostname === "string" &&
			dnsEntry.hostname.length > 0
		) {
			if (isCloudflareAPI(dnsEntry.hostname)) {
				return true;
			}
			continue;
		}

		const dnsMessage =
			dnsEntry instanceof Error ? dnsEntry.message : String(dnsEntry);
		if (isCloudflareAPI(dnsMessage)) {
			return true;
		}
		if (/\bENOTFOUND\s+\S+/i.test(dnsMessage)) {
			continue;
		}
		hasIndeterminateHost = true;
	}

	if (!hasIndeterminateHost) {
		return false;
	}

	return chain.some((entry) => isCloudflareEndpoint(entry));
}

function extractHostFromAddress(rawAddress: string): string | undefined {
	const trimmed = rawAddress.trim();
	if (!trimmed) {
		return undefined;
	}
	const bracketed = trimmed.match(/^\[([^\]]+)\](?::\d+)?$/);
	if (bracketed) {
		return bracketed[1];
	}
	if (isIP(trimmed) !== 0) {
		return trimmed;
	}
	const withoutPort = trimmed.replace(/:\d+$/, "");
	return withoutPort.length > 0 ? withoutPort : undefined;
}

/**
 * Check whether a timeout error's own message explicitly names a non-Cloudflare
 * target (such as a broken corporate proxy URL or an undici 7
 * `attempted address: proxy.invalid:8080` hostname). Raw IP literals remain
 * indeterminate so direct Cloudflare API connect timeouts still match via an
 * outer wrapper.
 */
function hasExplicitNonCloudflareTimeoutTarget(message: string): boolean {
	if (/https?:\/\/\S+/i.test(message)) {
		return true;
	}
	const attemptedMatch = message.match(
		/\battempted address(?:es)?:\s*([^)]+?)(?:,\s*timeout:|\)|$)/i
	);
	if (attemptedMatch) {
		for (const rawEntry of attemptedMatch[1].split(",")) {
			const host = extractHostFromAddress(rawEntry);
			if (host && isIP(host) === 0 && !isCloudflareAPI(host)) {
				return true;
			}
		}
	}
	return false;
}

/**
 * Connection timeouts to Cloudflare's API are caused by slow networks or
 * connectivity problems, so we present a helpful message instead of
 * reporting to Sentry.
 *
 * @param e - The error to check
 * @returns `true` if the error is a connection timeout to Cloudflare's API, `false` otherwise
 */
function isCloudflareAPIConnectionTimeoutError(e: unknown): boolean {
	if (isCompositeUserError(e)) {
		return false;
	}
	// Only handle timeouts to Cloudflare APIs - timeouts to user endpoints
	// (e.g., in dev server or user's own APIs) may indicate actual bugs
	const chain = collectErrorChain(e);
	const timeoutEntries = chain.filter(
		(entry) =>
			readErrorCode(entry) === "UND_ERR_CONNECT_TIMEOUT" ||
			(entry instanceof Error && entry.name === "TimeoutError")
	);
	if (timeoutEntries.length === 0) {
		return false;
	}

	let hasIndeterminateTarget = false;
	for (const timeoutEntry of timeoutEntries) {
		const message =
			timeoutEntry instanceof Error
				? timeoutEntry.message
				: String(timeoutEntry);
		if (isCloudflareAPI(message)) {
			return true;
		}
		// If the timeout error itself explicitly names a non-Cloudflare URL or
		// hostname (e.g. a broken corporate proxy), do not blame Cloudflare via an
		// outer wrapper.
		if (hasExplicitNonCloudflareTimeoutTarget(message)) {
			continue;
		}
		hasIndeterminateTarget = true;
	}

	if (!hasIndeterminateTarget) {
		return false;
	}

	return chain.some((entry) => isCloudflareEndpoint(entry));
}

/**
 * Generic "fetch failed" TypeErrors are network errors
 * caused by network connectivity problems. We show a helpful message instead
 * of sending to Sentry.
 *
 * @param e - The error to check
 * @returns `true` if the error is a network fetch failure, `false` otherwise
 */
function isNetworkFetchFailedError(e: unknown): boolean {
	return collectErrorChain(e).some(
		(entry) =>
			entry instanceof TypeError && entry.message.includes("fetch failed")
	);
}

/**
 * Is this a Containers/Cloudchamber-based auth error?
 *
 * Containers uses custom OpenAPI-based generated client that throws an error that has a different structure to standard cfetch auth errors.
 */
function isContainersAuthenticationError(e: unknown): e is UserError {
	return (
		e instanceof UserError &&
		e.cause instanceof ApiError &&
		e.cause.status === 403
	);
}

/**
 * Cloudflare API error codes that indicate an authentication problem.
 *
 * - 9106: "Authentication failed" — token not recognized (invalid or malformed).
 * - 10000: "Authentication error" — token is structurally valid but rejected
 *          (expired, revoked server-side, or wrong scope).
 */
const AUTHENTICATION_ERROR_CODES = [9106, 10000];

/**
 * Checks whether `e` is a standard Cloudflare API authentication error.
 *
 * @param e - the error to inspect
 * @returns whether the error is an APIError with an auth error code
 */
export function isAuthenticationError(e: unknown): e is ParseError {
	if (!(e instanceof ParseError)) {
		return false;
	}
	const code = (e as { code?: number }).code;
	return code !== undefined && AUTHENTICATION_ERROR_CODES.includes(code);
}

/**
 * Determines the error type for telemetry purposes, or `undefined` if it cannot be determined.
 */
export function getErrorType(e: unknown): string | undefined {
	if (isCloudflareAPIDNSError(e)) {
		return "DNSError";
	}
	if (isPermissionError(e)) {
		return "PermissionError";
	}
	if (isFileNotFoundError(e)) {
		return "FileNotFoundError";
	}
	if (isCloudflareAPIConnectionTimeoutError(e)) {
		return "ConnectionTimeout";
	}
	if (isAuthenticationError(e) || isContainersAuthenticationError(e)) {
		return "AuthenticationError";
	}
	if (isBuildFailure(e) || isBuildFailureFromCause(e)) {
		return "BuildFailure";
	}
	// Account lookup used UserError before exposing structured auth failures.
	if (e instanceof AuthenticationError) {
		return "UserError";
	}
	return e instanceof Error ? e.constructor.name : undefined;
}

/**
 * Handles an error thrown during command execution.
 *
 * This can involve filtering, transforming and logging the error appropriately.
 */
export async function handleError(
	e: unknown,
	args: ReadConfigCommandArgs,
	subCommandParts: string[],
	commandResolver?: (path: string[]) => Set<string> | undefined
): Promise<void> {
	let mayReport = true;
	let loggableException = e;

	logger.log(""); // Just adds a bit of space

	const certificateError = isCertificateError(e);
	// Log a helpful warning for SSL certificate errors caused by corporate proxies/VPNs
	if (certificateError) {
		logger.warn(
			"Wrangler detected that a corporate proxy or VPN might be enabled on your machine, " +
				"resulting in API calls failing due to a certificate mismatch. " +
				"It is likely that you need to install the missing system roots provided by your corporate proxy vendor."
		);
	}

	// Handle DNS resolution errors to Cloudflare API with a user-friendly message
	if (isCloudflareAPIDNSError(e)) {
		mayReport = false;
		const detailLines = collectUserFacingDetails(e);
		if (detailLines.length > 0) {
			logger.debug(`DNS error: ${detailLines.join(" | ")}`);
		}
		const details =
			detailLines.length > 0 ? `\n\n${detailLines.join("\n")}` : "";
		logger.error(
			`Unable to resolve Cloudflare's API hostname (api.cloudflare.com or dash.cloudflare.com).${details}\n\n` +
				"This is typically caused by:\n" +
				"  - No internet connection or network connectivity issues\n" +
				"  - DNS resolver not configured or not responding\n" +
				"  - Firewall or VPN blocking DNS requests\n" +
				"  - Corporate network with restricted DNS\n\n" +
				"Please check your network connection and DNS settings."
		);
		return;
	}

	// Handle permission errors with a user-friendly message
	if (isPermissionError(e)) {
		mayReport = false;

		// Extract the error message and path, checking the error and its cause chain
		const errorMessage = e instanceof Error ? e.message : String(e);
		const path = findErrorPath(e);

		// Always log the full error message in debug
		logger.debug(`Permission error: ${errorMessage}`);

		// Include path in main error if available, otherwise include the error message.
		// When a UserError wraps the filesystem error, keep its context too.
		const userMessage = e instanceof UserError ? e.message.trim() : "";
		const errorDetails = path
			? userMessage
				? `\n${userMessage}\n\nAffected path: ${path}\n`
				: `\nAffected path: ${path}\n`
			: `\nError: ${errorMessage}\n`;

		logger.error(dedent`
			A permission error occurred while accessing the file system.
			${errorDetails}
			This is typically caused by:
			  - Insufficient file or directory permissions
			  - Files or directories being locked by another process
			  - Antivirus or security software blocking access

			Please check the file permissions and try again.
		`);
		return;
	}

	// Handle file not found errors with a user-friendly message
	if (isFileNotFoundError(e)) {
		mayReport = false;

		// Extract the error message and path, checking the error and its cause chain
		const errorMessage = e instanceof Error ? e.message : String(e);
		const path = findErrorPath(e);

		logger.debug(`File not found error: ${errorMessage}`);

		// Include path in main error if available, otherwise include the error message.
		// When a UserError wraps the filesystem error, keep its context too.
		const userMessage = e instanceof UserError ? e.message.trim() : "";
		const errorDetails = path
			? userMessage
				? `\n${userMessage}\n\nMissing file or directory: ${path}\n`
				: `\nMissing file or directory: ${path}\n`
			: `\nError: ${errorMessage}\n`;

		logger.error(dedent`
			A file or directory could not be found.
			${errorDetails}
			This is typically caused by:
			  - The file or directory does not exist
			  - A typo in the file path
			  - The file was moved or deleted

			Please check the file path and try again.
		`);
		return;
	}

	// Handle connection timeout errors to Cloudflare API with a user-friendly message
	if (isCloudflareAPIConnectionTimeoutError(e)) {
		mayReport = false;
		const detailLines = collectUserFacingDetails(e);
		if (detailLines.length > 0) {
			logger.debug(`Connection timeout error: ${detailLines.join(" | ")}`);
		}
		const details =
			detailLines.length > 0 ? `\n\n${detailLines.join("\n")}\n` : "";
		logger.error(
			`The request to Cloudflare's API timed out.${details}\n` +
				"This is likely due to network connectivity issues or slow network speeds.\n" +
				"Please check your internet connection and try again."
		);
		return;
	}

	// Handle generic "fetch failed" / "Failed to fetch" network errors
	if (isNetworkFetchFailedError(e)) {
		mayReport = false;
		if (!certificateError) {
			logger.warn(dedent`
				A fetch request failed, likely due to a connectivity issue.

				Common causes:
				  - No internet connection or network connectivity problems
				  - Firewall or VPN blocking the request
				  - Network proxy configuration issues

				Please check your network connection and try again.
			`);
		}
	}

	if (e instanceof CommandLineArgsError) {
		logger.error(e.message);
		// We are not able to ask the `wrangler` CLI parser to show help for a subcommand programmatically.
		// The workaround is to re-run the parsing with an additional `--help` flag, which will result in the correct help message being displayed.
		// The `wrangler` object is "frozen"; we cannot reuse that with different args, so we must create a new CLI parser to generate the help message.

		const nonFlagArgs = subCommandParts.filter(
			(arg) => !arg.startsWith("-") && arg !== ""
		);

		const isUnknownArgOrCommand =
			e.message.includes("Unknown argument") ||
			e.message.includes("Unknown command");

		const unknownArgsMatch = e.message.match(
			/Unknown (?:arguments?|command): (.+)/
		);
		const unknownArgs = unknownArgsMatch
			? unknownArgsMatch[1].split(",").map((a) => a.trim())
			: [];

		// Check if any of the unknown args match the first non-flag argument
		// If so, it's an unknown command (not an unknown flag on a valid command)
		// Note: we check !arg.startsWith("-") to exclude flag-like args,
		// but command names can contain dashes (e.g., "dispatch-namespace")
		const isUnknownCommand = unknownArgs.some(
			(arg) => arg === nonFlagArgs[0] && !arg.startsWith("-")
		);

		const isRootLevelError = isUnknownArgOrCommand && isUnknownCommand;

		const { wrangler, showHelpWithCategories } = createCLIParser([
			...(isRootLevelError ? [] : nonFlagArgs),
			"--help",
		]);

		if (isRootLevelError) {
			if (commandResolver && unknownArgs.length > 0) {
				const knownCommands = commandResolver([]);
				if (knownCommands) {
					logDidYouMean(unknownArgs[0], knownCommands, "wrangler");
				}
			}
			await showHelpWithCategories();
			return;
		}

		// For non-root-level errors, check if the unknown arg is a subcommand typo.
		// e.g. "wrangler kv namespase" -> unknownArgs=["namespase"], nonFlagArgs=["kv","namespase"]
		// The parent path is the valid command segments before the typo.
		if (isUnknownArgOrCommand && commandResolver && unknownArgs.length > 0) {
			const unknownArg = unknownArgs[0];
			const typoIndex = nonFlagArgs.indexOf(unknownArg);
			if (typoIndex > 0) {
				const parentPath = nonFlagArgs.slice(0, typoIndex);
				const trailingArgs = nonFlagArgs.slice(typoIndex + 1);
				const knownSubcommands = commandResolver(parentPath);
				if (knownSubcommands) {
					const prefix = ["wrangler", ...parentPath].join(" ");
					logDidYouMean(unknownArg, knownSubcommands, prefix, trailingArgs);
				}
			}
		}

		await wrangler.parse();
	} else if (isAuthenticationError(e) || isContainersAuthenticationError(e)) {
		mayReport = false;
		if (e.cause instanceof ApiError) {
			logger.error(e.cause);
		} else {
			assert(isAuthenticationError(e));
			logger.error(e);
		}
		const envAuth = getAuthFromEnv();
		if (envAuth !== undefined && "apiToken" in envAuth) {
			const message =
				"📎 It looks like you are authenticating Wrangler via a custom API token set in an environment variable.\n" +
				"Please ensure it has the correct permissions for this operation.\n";
			logger.log(chalk.yellow(message));
		}
		const accountTag = (e as APIError)?.accountTag;
		let complianceConfig: ComplianceConfig = COMPLIANCE_REGION_CONFIG_UNKNOWN;
		let configAccountId: string | undefined;
		try {
			const config = await readConfig(args, {
				hideWarnings: true,
			});
			complianceConfig = config;
			configAccountId = config.account_id;
		} catch {
			// Ignore errors reading config
		}
		await whoami(complianceConfig, accountTag, configAccountId);
	} else if (e instanceof ParseError) {
		e.notes.push({
			text: "\nIf you think this is a bug, please open an issue at: https://github.com/cloudflare/workers-sdk/issues/new/choose",
		});
		logger.error(e);
	} else if (e instanceof JsonFriendlyFatalError) {
		logger.log(e.message);
	} else if (
		e instanceof Error &&
		e.message.includes("Raw mode is not supported on")
	) {
		// the current terminal doesn't support raw mode, which Ink needs to render
		// Ink doesn't throw a typed error or subclass or anything, so we just check the message content.
		// https://github.com/vadimdemedes/ink/blob/546fe16541fd05ad4e638d6842ca4cbe88b4092b/src/components/App.tsx#L138-L148
		mayReport = false;

		const currentPlatform = process.platform;

		const thisTerminalIsUnsupported = "This terminal doesn't support raw mode.";
		const soWranglerWontWork =
			"Wrangler uses raw mode to read user input and write output to the terminal, and won't function correctly without it.";
		const tryRunningItIn =
			"Try running your previous command in a terminal that supports raw mode";
		const oneOfThese =
			currentPlatform === "win32"
				? ", such as Command Prompt or Powershell."
				: currentPlatform === "darwin"
					? ", such as Terminal.app or iTerm."
					: "."; // linux user detected, hand holding disengaged.

		logger.error(
			`${thisTerminalIsUnsupported}\n${soWranglerWontWork}\n${tryRunningItIn}${oneOfThese}`
		);
	} else if (isBuildFailure(e)) {
		mayReport = false;
		logBuildFailure(e.errors, e.warnings);
	} else if (isBuildFailureFromCause(e)) {
		mayReport = false;
		logBuildFailure(e.cause.errors, e.cause.warnings);
	} else if (e instanceof Cloudflare.APIError) {
		const retryAfterMs = parseRetryAfterValue(e.headers?.["retry-after"]);
		const notes = [...e.errors.map((err) => ({ text: renderError(err) }))];
		if (retryAfterMs !== undefined) {
			notes.push({
				text: `The API responded with a "Retry-After" header indicating you should wait ${Math.ceil(retryAfterMs / 1000)} second(s) before retrying.`,
			});
		}
		notes.push({
			text: "\nIf you think this is a bug, please open an issue at: https://github.com/cloudflare/workers-sdk/issues/new/choose",
		});
		logger.error(
			new APIError({
				text: `A request to the Cloudflare API failed.`,
				notes,
				status: e.status,
				retryAfterMs,
				telemetryMessage: false,
			})
		);
	} else {
		if (
			// Is this a StartDevEnv error event? If so, unwrap the cause, which is usually the user-recognisable error
			e &&
			typeof e === "object" &&
			"type" in e &&
			e.type === "error" &&
			"cause" in e &&
			e.cause instanceof Error
		) {
			loggableException = e.cause;
		}

		logger.error(
			loggableException instanceof Error
				? loggableException.message
				: loggableException
		);
		if (loggableException instanceof Error) {
			logger.debug(loggableException.stack);
		}

		if (!(loggableException instanceof UserError)) {
			await logPossibleBugMessage();
		}
	}

	if (
		// Only report the error if we didn't just handle it
		mayReport &&
		// ...and it's not a user error
		!(loggableException instanceof UserError) &&
		// ...and it's not an un-reportable API error
		!(loggableException instanceof APIError && !loggableException.reportable)
	) {
		await captureGlobalException(loggableException);
	}
}
