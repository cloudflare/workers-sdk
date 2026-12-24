import { spawn } from "node:child_process";
import { isNonInteractiveOrCI, UserError } from "@cloudflare/workers-utils";
import { fetch } from "undici";
import {
	getAccessClientIdFromEnv,
	getAccessClientSecretFromEnv,
	getAuthDomainFromEnv,
	getCfAuthorizationTokenFromEnv,
} from "./env-vars";
import type { OAuthFlowLogger } from "./context";

const headersCache: Record<string, Record<string, string>> = {};

const usesAccessCache = new Map<string, boolean>();

function buildProbeUrl(domain: string, previewToken?: string): string {
	const url = new URL(`https://${domain}`);
	if (previewToken) {
		url.searchParams.set("cf_workers_preview_token", previewToken);
	}
	return url.toString();
}

/**
 * Clear internal caches. Exported for use in tests only.
 */
export function clearAccessCaches(): void {
	for (const key of Object.keys(headersCache)) {
		delete headersCache[key];
	}
	usesAccessCache.clear();
}

/**
 * Whether a `WWW-Authenticate` header is the challenge Cloudflare Access sends
 * for a non-browser request when Managed OAuth is enabled: a `Bearer` challenge
 * whose `resource_metadata` URL points at Access's well-known resource on the
 * probed host. Other `Bearer` challenges, and metadata for another host or path,
 * don't count, so ordinary OAuth-protected apps aren't mistaken for Access.
 */
function isAccessManagedOAuthChallenge(
	wwwAuthenticate: string | null,
	domain: string
): boolean {
	if (!wwwAuthenticate || !/^\s*Bearer(\s|$)/i.test(wwwAuthenticate)) {
		return false;
	}
	const metadata = /[\s,]resource_metadata\s*=\s*"([^"]*)"/i.exec(
		wwwAuthenticate
	)?.[1];
	if (!metadata) {
		return false;
	}
	try {
		const url = new URL(metadata);
		return (
			url.protocol === "https:" &&
			url.host === domain &&
			!url.username &&
			!url.password &&
			!url.search &&
			!url.hash &&
			(url.pathname === "/.well-known/cloudflare-access-protected-resource" ||
				url.pathname.startsWith(
					"/.well-known/cloudflare-access-protected-resource/"
				))
		);
	} catch {
		return false;
	}
}

/**
 * Probe a domain to detect whether it is sitting behind Cloudflare Access.
 *
 * A 302 to `cloudflareaccess.com` is the canonical signal. With Managed OAuth
 * enabled, Access instead answers a non-browser request with a 401 and a
 * `WWW-Authenticate` challenge naming its protected-resource metadata, which is
 * also recognised. Service-auth-only
 * Access applications return a hard 403 instead and are therefore not detected
 * here — see {@link getAccessHeaders} for how this is handled.
 *
 * When `previewToken` is supplied it is added as the `cf_workers_preview_token`
 * query parameter so the probe activates an unpublished worker's edge-preview
 * route (otherwise the anonymous probe 404s and Access is never triggered). The
 * cache is keyed on whether a token was supplied so token-authenticated and
 * anonymous probes of the same host don't poison each other.
 */
export async function domainUsesAccess(
	domain: string,
	logger: OAuthFlowLogger,
	previewToken?: string
): Promise<boolean> {
	logger.debug("Checking if domain has Access enabled:", domain);

	const cacheKey = JSON.stringify([domain, Boolean(previewToken)]);

	if (usesAccessCache.has(cacheKey)) {
		logger.debug(
			"Using cached Access switch for:",
			domain,
			usesAccessCache.get(cacheKey)
		);
		return usesAccessCache.get(cacheKey) ?? false;
	}
	logger.debug("Access switch not cached for:", domain);
	try {
		const controller = new AbortController();
		const cancel = setTimeout(() => {
			controller.abort();
		}, 1000);

		const output = await fetch(buildProbeUrl(domain, previewToken), {
			redirect: "manual",
			signal: controller.signal,
		});
		clearTimeout(cancel);
		const usesAccess =
			!!(
				output.status === 302 &&
				output.headers.get("location")?.includes("cloudflareaccess.com")
			) ||
			(output.status === 401 &&
				isAccessManagedOAuthChallenge(
					output.headers.get("www-authenticate"),
					domain
				));
		// A token-bearing probe can miss Access if its preview route isn't live
		// yet, and refreshed tokens reuse the same host. Only cache positive
		// results for those probes so a later token is probed again.
		if (usesAccess || !previewToken) {
			logger.debug("Caching access switch for:", domain);
			usesAccessCache.set(cacheKey, usesAccess);
		}
		return usesAccess;
	} catch {
		// Don't cache errors, or else transient failures will continue to fail forever
		logger.debug("Access probe failed for:", domain);
		return false;
	}
}

/**
 * Get the headers needed to authenticate with an Access-protected domain.
 *
 * @param domain The hostname of the Access-protected domain (e.g. `"example.com"`).
 * @param options Logger, interactivity, CLI presentation, cancellation, and
 *   optional preview-token inputs for Access authentication.
 * @returns
 * - Service token headers (`CF-Access-Client-Id` + `CF-Access-Client-Secret`) if env vars are set
 * - A `Cookie: CF_Authorization=...` header if obtained via `cloudflared` (interactive only)
 * - An empty object if the domain is not behind Access
 * @throws {UserError} If the response does not contain a `CF_Authorization` cookie,
 *   indicating the service token is invalid, expired, or lacks a Service Auth policy.
 *   Also throws in non-interactive environments when the domain is behind Access
 *   but no service token credentials are configured.
 */
export async function getAccessHeaders(
	domain: string,
	options: {
		logger: OAuthFlowLogger;
		isNonInteractiveOrCI?: () => boolean;
		/** Consumer name used in actionable error messages. */
		cliDisplayName: string;
		/** Aborts a pending `cloudflared` authorization and kills its process. */
		signal?: AbortSignal;
		/**
		 * Workers preview token forwarded to the Access probe and to
		 * `cloudflared access login` so detection works on unpublished
		 * `<name>.workers.dev` hosts.
		 */
		previewToken?: string;
	}
): Promise<Record<string, string>> {
	const logger = options.logger;

	// 1. If Access Service Token credentials are provided, use them directly.
	//
	// This check intentionally comes before `domainUsesAccess()`, which detects
	// Access by looking for a 302 redirect to `cloudflareaccess.com`. When an
	// Access application is configured to only allow Service Auth tokens (no
	// interactive user authentication), the domain responds with a hard 403
	// instead of redirecting, so `domainUsesAccess()` returns false. If we
	// gated the env var check on `domainUsesAccess()` we would never attach
	// the service token headers and the request would fail with a 403.
	const clientId = getAccessClientIdFromEnv();
	const clientSecret = getAccessClientSecretFromEnv();

	if (clientId && clientSecret) {
		logger.debug("Using Access Service Token headers for domain:", domain);
		return {
			"CF-Access-Client-Id": clientId,
			"CF-Access-Client-Secret": clientSecret,
		};
	}

	// Warn if only one of the two env vars is set
	if (clientId !== undefined || clientSecret !== undefined) {
		logger.warn(
			"Both CLOUDFLARE_ACCESS_CLIENT_ID and CLOUDFLARE_ACCESS_CLIENT_SECRET must be set to use Access Service Token authentication. " +
				`Only ${
					clientId !== undefined
						? "CLOUDFLARE_ACCESS_CLIENT_ID"
						: "CLOUDFLARE_ACCESS_CLIENT_SECRET"
				} was found.`
		);
	}

	if (!(await domainUsesAccess(domain, logger, options.previewToken))) {
		return {};
	}
	logger.debug("Getting Access headers for domain:", domain);
	if (headersCache[domain]) {
		logger.debug("Using cached Access headers for domain:", domain);
		return headersCache[domain];
	}

	// 2. If non-interactive (CI), error with actionable message
	if ((options.isNonInteractiveOrCI ?? isNonInteractiveOrCI)()) {
		throw new UserError(
			`The domain "${domain}" is behind Cloudflare Access, but no Access Service Token credentials were found ` +
				`and the current environment is non-interactive.\n` +
				`Set the CLOUDFLARE_ACCESS_CLIENT_ID and CLOUDFLARE_ACCESS_CLIENT_SECRET environment variables ` +
				`to authenticate with an Access Service Token.\n` +
				`See https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/`,
			{
				telemetryMessage: "user access missing service token non interactive",
			}
		);
	}

	// 3. Interactive: fall back to cloudflared
	logger.debug("Spawning cloudflared to get Access token for domain:");

	// Knowledge of the preview token allows you to route to the unpublished
	// worker (which may have production bindings and production cache) so in some
	// sense it's a secret.
	//
	// During the Access login flow, the preview token may be visible to other
	// processes on the machine. It will also appear in browser history and may be
	// sent to third parties like the identity provider. Are these leaks safe?
	//
	// I argue yes! The preview worker is protected by Access, or we wouldn't be
	// trying to log into it. So the preview token is necessary but not sufficient
	// to reach it.
	const output = await spawnCloudflaredAccessLogin(
		buildProbeUrl(domain, options.previewToken),
		options.signal
	);
	if (output.error) {
		throw new UserError(
			`To use ${options.cliDisplayName} with Cloudflare Access, please install \`cloudflared\` from https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/install-and-setup/installation`,
			{ telemetryMessage: "user access missing cloudflared" }
		);
	}
	const stringOutput = output.stdout;
	logger.debug("cloudflared output:", stringOutput);
	const matches = stringOutput.match(/fetched your token:\n\n(.*)/m);
	if (matches && matches.length >= 2) {
		const headers = { Cookie: `CF_Authorization=${matches[1]}` };
		headersCache[domain] = headers;
		logger.debug("Caching Access headers for domain:", domain);
		return headers;
	}
	throw new Error("Failed to authenticate with Cloudflare Access");
}

/**
 * Run `cloudflared access login <domain>` without blocking the event loop.
 *
 * `cloudflared` only exits once the user completes the authorization flow in
 * the browser, which can take arbitrarily long (or never happen). Waiting for
 * it synchronously would prevent any SIGINT or keypress handler from running,
 * making it impossible to interrupt wrangler with ctrl+c. The `exit` hook
 * makes sure a still-waiting `cloudflared` does not outlive the process.
 *
 * A spawn failure (e.g. `cloudflared` is not installed) is reported via the
 * `error` property, mirroring the `spawnSync` API, so that the caller can
 * surface an installation hint.
 */
function spawnCloudflaredAccessLogin(
	loginTarget: string,
	signal?: AbortSignal
): Promise<{ error?: Error; stdout: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn("cloudflared", ["access", "login", loginTarget], {
			signal,
		});
		const stdoutChunks: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
		child.stderr.resume();
		const killChild = () => child.kill();
		process.once("exit", killChild);
		child.on("error", (error) => {
			process.removeListener("exit", killChild);
			if (signal?.aborted) {
				// The runtime aborted the authorization; the signal has already
				// killed the child, so propagate the AbortError to the caller.
				reject(error);
				return;
			}
			resolve({ error, stdout: "" });
		});
		child.on("close", () => {
			process.removeListener("exit", killChild);
			if (signal?.aborted) {
				// The abort kill also fires `close`; whichever of `close` and
				// `error` arrives first must settle the promise as aborted.
				reject(signal.reason ?? new Error("The operation was aborted"));
				return;
			}
			resolve({ stdout: Buffer.concat(stdoutChunks).toString() });
		});
	});
}

/**
 * Get headers needed to authenticate with the Cloudflare OAuth auth domain
 * (the OAuth `WRANGLER_AUTH_DOMAIN`, which is `dash.cloudflare.com` by default
 * and `dash.staging.cloudflare.com` in staging).
 *
 * Checks `WRANGLER_CF_AUTHORIZATION_TOKEN` first, then falls back to
 * {@link getAccessHeaders} against the configured auth domain.
 *
 * @param options Logger, interactivity, CLI presentation, and cancellation inputs.
 * @returns Headers for authenticating with the configured OAuth auth domain.
 */
export async function getCloudflareAccessHeaders(options: {
	logger: OAuthFlowLogger;
	isNonInteractiveOrCI: () => boolean;
	cliDisplayName: string;
	signal?: AbortSignal;
}): Promise<Record<string, string>> {
	const cfAuthToken = getCfAuthorizationTokenFromEnv();

	// If the environment variable is defined, go ahead and use it.
	if (cfAuthToken !== undefined) {
		// Don't include the token value in the log — if debug logging is enabled
		// and logs are persisted, the raw token would leak as a credential.
		options.logger.debug(
			"Using WRANGLER_CF_AUTHORIZATION_TOKEN from environment"
		);
		return { Cookie: `CF_Authorization=${cfAuthToken}` };
	}

	return getAccessHeaders(getAuthDomainFromEnv(), options);
}
