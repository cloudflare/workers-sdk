import {
	getCloudflareComplianceRegion,
	UserError,
} from "@cloudflare/workers-utils";
import dedent from "ts-dedent";
import { fetch } from "undici";
import { getCloudflareAccessHeaders } from "./access";
import {
	describeNetworkErrorDetail,
	REVOKE_REQUEST_TIMEOUT_MS,
} from "./auth-fetch";
import { getOauthToken } from "./callback-server";
import { getAPIToken, requireApiToken } from "./credentials";
import { getOauthTokenViaDeviceFlow } from "./device-flow";
import {
	getAuthDomainFromEnv,
	getCfAuthorizationTokenFromEnv,
	getRevokeUrlFromEnv,
} from "./env-vars";
import { ErrorAuthServerUnreachable } from "./errors";
import { generateAuthUrl as defaultGenerateAuthUrl } from "./generate-auth-url";
import { generateRandomState as defaultGenerateRandomState } from "./generate-random-state";
import { readStoredAuthState, type OAuthFlowState } from "./state";
import { getOrCreateTemporaryPreviewAccount } from "./temporary";
import { exchangeRefreshTokenForAccessToken } from "./token-exchange";
import type { AuthConfigStorage } from "./config-file/auth";
import type { TemporaryPreviewAccount } from "./config-file/temporary";
import type { OAuthFlowContext, TemporaryAccountRequest } from "./context";
import type {
	ApiCredentials,
	ComplianceConfig,
} from "@cloudflare/workers-utils";
import type { Response } from "undici";

const DEFAULT_PUBLIC_AUTH_DOMAIN = "dash.cloudflare.com";

/**
 * Reason why {@link OAuthFlowAPI.loginOrRefreshIfRequired} could not
 * authenticate the user.
 */
export type LoginOrRefreshFailureReason =
	/** no stored credentials and the environment is non-interactive (CI, piped stdin, etc.) so a browser login cannot be started. */
	| "no-credentials-non-interactive"
	/** stored credentials and the interactive login attempt was unsuccessful (user cancelled, etc.). */
	| "no-credentials-login-failed"
	/** the stored token has expired, refresh failed, and the environment is non-interactive so a browser login cannot be started. */
	| "token-expired-non-interactive"
	/** the stored token has expired, refresh failed, and the interactive login attempt was unsuccessful. */
	| "token-expired-login-failed"
	/** the stored token has expired and the auth server could not be reached to refresh it; the stored credentials were left untouched and no login was attempted. */
	| "token-refresh-unreachable";

/**
 * Discriminated union returned by {@link OAuthFlowAPI.loginOrRefreshIfRequired}.
 *
 * When `loggedIn` is `true` the caller can proceed. When `false`, `reason`
 * describes why authentication failed so the caller can surface a
 * targeted error message.
 */
export type LoginOrRefreshResult =
	| { loggedIn: true }
	| {
			loggedIn: false;
			reason: Exclude<LoginOrRefreshFailureReason, "token-refresh-unreachable">;
	  }
	| {
			loggedIn: false;
			reason: "token-refresh-unreachable";
			error?: ErrorAuthServerUnreachable;
	  };

/**
 * Options for an interactive OAuth login.
 */
export interface LoginProps {
	complianceConfig: ComplianceConfig;
	/**
	 * The OAuth scopes to request. The catalog of valid scope keys is
	 * consumer-defined; this package treats scopes as opaque strings.
	 */
	scopes: string[];
	/**
	 * Whether to open the authorize URL in a browser. Defaults to `true`.
	 * When `false` the URL is printed for the user to copy/paste.
	 */
	browser?: boolean;
	/** Host the local callback server listens on. Defaults to `localhost`. */
	callbackHost?: string;
	/** Port the local callback server listens on. Defaults to `8976`. */
	callbackPort?: number;
	/**
	 * Named auth profile to store the token under. When omitted, the default
	 * profile (`default.toml`) is used.
	 * Only for use by 'auth create', not exposed to the user
	 */
	profile?: string;
	/**
	 * When `true`, authenticate using the OAuth 2.0 Device Authorization Grant
	 * (RFC 8628) instead of the authorization-code-with-PKCE callback flow. The
	 * device flow does not start a local callback server and works in
	 * environments where the consumer's loopback callback URL
	 * ({@link OAuthFlowContext.redirectUri}) is unreachable from the user's
	 * browser (containers, remote SSH sessions, Codespaces). `callbackHost` and
	 * `callbackPort` are ignored when this is set.
	 */
	device?: boolean;
}

/**
 * Public surface returned by {@link createOAuthFlow}.
 */
export interface OAuthFlowAPI {
	/**
	 * Set the active auth profile for all subsequent storage lookups.
	 *
	 * Called once at top of command dispatch by the consumer after resolving the
	 * active profile. `"default"` if never called.
	 */
	setProfile(profile: string): void;

	getActiveProfile(): string;

	/**
	 * Open the authorize URL in the user's browser, wait for the callback to be
	 * hit on the local HTTP server, exchange the code for an access token, and
	 * persist the result to disk.
	 *
	 * Refuses to start when `ctx.hasEnvCredentials()` returns `true`.
	 * Refuses to start when the compliance region is `fedramp_high`.
	 *
	 * When `props.profile` is set, the token is stored under that profile
	 * instead of the active one. This is used by `auth create <name>`.
	 *
	 * @returns `true` on success, `false` when env credentials are present.
	 */
	login(props: LoginProps): Promise<boolean>;

	/**
	 * Attempt best-effort revocation of the stored refresh token at the
	 * Cloudflare OAuth endpoint (bounded to 10 seconds), then clear local
	 * credentials and consumer caches.
	 *
	 * If remote revocation fails due to a network/TLS error, timeout, or non-2xx
	 * HTTP status, local credentials and caches are still cleared and a warning
	 * is logged instead of throwing.
	 *
	 * No-op when `ctx.hasEnvCredentials()` returns `true` (env credentials
	 * cannot be revoked).
	 *
	 * When `profile` is passed, operates on that profile instead of the
	 * active one. This is used by `auth delete <name>`.
	 */
	logout(profile?: string): Promise<void>;

	/**
	 * If the user has no stored OAuth token, attempt an interactive login.
	 * If they have one but it is expired, attempt a refresh; if refresh fails,
	 * fall back to an interactive login.
	 *
	 * Scopes are required in case an interactive login is triggered — the
	 * consumer's scope catalog lives outside this package.
	 *
	 * @returns `{ loggedIn: true }` when the user is authenticated (or env
	 * credentials are present). When authentication fails, returns
	 * `{ loggedIn: false, reason }` describing why — see
	 * {@link LoginOrRefreshFailureReason}.
	 */
	loginOrRefreshIfRequired(props: LoginProps): Promise<LoginOrRefreshResult>;

	/**
	 * Read the OAuth access token from local state, refreshing it first if
	 * needed. Returns `undefined` when there is no stored OAuth token or when
	 * refreshing or saving an expired token fails (for example, when the auth
	 * server rejects the refresh token or persisting the refreshed token fails).
	 * Throws {@link ErrorAuthServerUnreachable} (with the underlying network/TLS
	 * error on `cause`) when the auth server cannot be reached to refresh an
	 * expired token.
	 *
	 * This intentionally does NOT consult env credentials — callers that want
	 * env-or-OAuth resolution should check env first themselves.
	 */
	getOAuthTokenFromLocalState(): Promise<string | undefined>;

	/**
	 * Resolve API credentials, preferring an active temporary preview account
	 * (when one has been latched via {@link activateTemporaryAccount}) over the
	 * env / stored-OAuth resolution performed by the shared credential resolver.
	 *
	 * Returns `undefined` when no credentials are available.
	 */
	getAPIToken(): ApiCredentials | undefined;

	/**
	 * Like {@link getAPIToken}, but throws a `UserError` when no credentials are
	 * available.
	 */
	requireApiToken(): ApiCredentials;

	/**
	 * Return the scopes granted to the stored OAuth token for the active
	 * profile, or `undefined` when no OAuth token is stored.
	 */
	getScopes(): string[] | undefined;

	/**
	 * Establish whether `--temporary` is permitted for this invocation. Called
	 * once at command dispatch by the consumer. Also drops any temporary account
	 * latched by a previous dispatch, so that — when multiple commands share a
	 * process (e.g. in tests) — each invocation starts a fresh temporary session.
	 * No-op when the flow was created without a `temporary` context.
	 */
	setTemporaryAllowed(
		allowed: boolean,
		request?: TemporaryAccountRequest
	): void;

	/**
	 * Whether `--temporary` is permitted for this invocation (see
	 * {@link setTemporaryAllowed}). Always `false` without a `temporary` context.
	 */
	isTemporaryAllowed(): boolean;

	/**
	 * The temporary preview account latched for this invocation, or `undefined`.
	 * Only set after {@link activateTemporaryAccount} has run.
	 */
	getActiveTemporaryAccount(): TemporaryPreviewAccount | undefined;

	/**
	 * The sole creator of the temporary-account latch: mint a fresh temporary
	 * preview account (or reuse a cached one), latch it for this invocation, and
	 * return it. Requires a `temporary` context.
	 */
	activateTemporaryAccount(): Promise<{
		account: TemporaryPreviewAccount;
		cached: boolean;
	}>;
}

/**
 * Build an instance of the OAuth flow bound to the given context.
 *
 * The returned object owns module-private state (the transient OAuth flow
 * state and the deprecated-v1 warning latch). In practice consumers create
 * exactly one instance per process.
 */
export function createOAuthFlow(ctx: OAuthFlowContext): OAuthFlowAPI {
	const oauthFlowState: OAuthFlowState = {};
	const generators = {
		generateAuthUrl: ctx.generateAuthUrl ?? defaultGenerateAuthUrl,
		generateRandomState: ctx.generateRandomState ?? defaultGenerateRandomState,
	};

	let activeProfile = "default";

	function getStorage(profile?: string): AuthConfigStorage {
		return ctx.storageFactory(profile ?? activeProfile);
	}

	const getClientId = () =>
		typeof ctx.clientId === "function" ? ctx.clientId() : ctx.clientId;
	const consent = ctx.consent;

	let temporaryRequest: TemporaryAccountRequest | undefined;
	let activeTemporaryAccount: TemporaryPreviewAccount | undefined;

	const redirectUrl = new URL(ctx.redirectUri);
	const defaultCallbackHost = redirectUrl.hostname;
	const defaultCallbackPort = Number(redirectUrl.port);

	async function login(props: LoginProps): Promise<boolean> {
		if (ctx.hasEnvCredentials()) {
			// Env credentials override any login details, so no point in allowing
			// the user to login.
			ctx.logger.error(
				"You are logged in with an API Token. Unset the CLOUDFLARE_API_TOKEN in the " +
					"environment to log in via OAuth."
			);
			return false;
		}

		const complianceRegion = getCloudflareComplianceRegion(
			props.complianceConfig
		);
		if (complianceRegion === "fedramp_high") {
			// Name the variable whenever it's set: cf passes the region it
			// resolved from the variable as the configured region
			const configurationSource =
				process.env.CLOUDFLARE_COMPLIANCE_REGION !== undefined ||
				!props.complianceConfig?.compliance_region
					? "`CLOUDFLARE_COMPLIANCE_REGION` environment variable"
					: "`compliance_region` configuration property";
			throw new UserError(
				dedent`
				OAuth login is not supported in the \`${complianceRegion}\` compliance region.
				Please use a Cloudflare API token (\`CLOUDFLARE_API_TOKEN\` environment variable) or remove the ${configurationSource}.
			`,
				{
					telemetryMessage: "user login unsupported compliance region",
				}
			);
		}

		let oauth;
		if (props.device) {
			ctx.logger.log(
				"Attempting to login via OAuth Device Authorization Grant..."
			);
			oauth = await getOauthTokenViaDeviceFlow(
				{
					browser: props.browser ?? true,
					scopes: props.scopes,
					clientId: getClientId(),
				},
				ctx
			);
		} else {
			ctx.logger.log("Attempting to login via OAuth...");

			oauth = await getOauthToken(
				{
					browser: props.browser ?? true,
					scopes: props.scopes,
					clientId: getClientId(),
					redirectUri: ctx.redirectUri,
					denied: consent.denied,
					granted: consent.granted,
					callbackHost: props.callbackHost ?? defaultCallbackHost,
					callbackPort: props.callbackPort ?? defaultCallbackPort,
				},
				oauthFlowState,
				ctx,
				generators
			);
		}

		getStorage(props.profile).write({
			oauth_token: oauth.token?.value ?? "",
			expiration_time: oauth.token?.expiry,
			refresh_token: oauth.refreshToken?.value,
			scopes: oauth.scopes,
		});

		ctx.logger.log(`Successfully logged in.`);

		clearTemporaryAccount();
		ctx.purgeOnLoginOrLogout?.();

		return true;
	}

	function isRefreshNeeded(profile?: string): boolean {
		if (ctx.hasEnvCredentials()) {
			return false;
		}
		const { accessToken } = readStoredAuthState({
			warningLogger: ctx.logger,
			storage: getStorage(profile),
		});
		return Boolean(accessToken && new Date() >= new Date(accessToken.expiry));
	}

	type RefreshResult =
		| { status: "refreshed" }
		| { status: "rejected" }
		| { status: "unreachable"; error: ErrorAuthServerUnreachable };

	/**
	 * `"unreachable"` means no response arrived from the token endpoint, so the
	 * refresh token may well still be valid: callers must not ask for a new login.
	 */
	async function refreshToken(profile?: string): Promise<RefreshResult> {
		const storage = getStorage(profile);

		try {
			// A sibling may have refreshed since the caller checked expiry. Use
			// one fresh snapshot for both the expiry decision and the exchange.
			const stored = readStoredAuthState({
				warningLogger: ctx.logger,
				storage,
			});
			if (
				stored.accessToken &&
				new Date() < new Date(stored.accessToken.expiry)
			) {
				// Reusing credentials must not write an older snapshot back to disk.
				return { status: "refreshed" };
			}

			const {
				token: { value: oauth_token, expiry: expiration_time } = {
					value: "",
					expiry: "",
				},
				refreshToken: { value: refresh_token } = {},
				scopes,
			} = await exchangeRefreshTokenForAccessToken(
				ctx.logger,
				ctx.isNonInteractiveOrCI,
				getClientId(),
				stored.refreshToken,
				ctx.cliDisplayName
			);
			storage.write({
				oauth_token,
				expiration_time,
				refresh_token,
				scopes,
			});
			return { status: "refreshed" };
		} catch (e) {
			ctx.logger.debug(
				`Token refresh failed: ${e instanceof Error ? e.message : String(e)}`
			);
			if (e instanceof ErrorAuthServerUnreachable) {
				return { status: "unreachable", error: e };
			}
			return { status: "rejected" };
		}
	}

	async function loginOrRefreshIfRequired(
		props: LoginProps
	): Promise<LoginOrRefreshResult> {
		// If env credentials are present, the consumer's credential resolver
		// will use those rather than the stored OAuth token, so we don't need
		// to refresh or log in.
		if (ctx.hasEnvCredentials()) {
			return { loggedIn: true };
		}
		// TODO: ask permission before opening browser
		const stored = readStoredAuthState({
			warningLogger: ctx.logger,
			storage: getStorage(props.profile),
		});
		// eslint-disable-next-line @typescript-eslint/no-deprecated -- deprecatedApiToken is a deprecated property, but still needs to be supported for backwards compatibility so we need to handle appropriately here */
		if (!stored.accessToken && !stored.deprecatedApiToken) {
			// Not logged in.
			// If we are not interactive, we cannot ask the user to login
			if (ctx.isNonInteractiveOrCI()) {
				return {
					loggedIn: false,
					reason: "no-credentials-non-interactive",
				};
			}
			if (await login(props)) {
				return { loggedIn: true };
			}
			return { loggedIn: false, reason: "no-credentials-login-failed" };
		} else if (isRefreshNeeded(props.profile)) {
			// We're logged in, but the refresh token seems to have expired,
			// so let's try to refresh it
			const refreshed = await refreshToken(props.profile);
			if (refreshed.status === "refreshed") {
				// The token was refreshed, so we're done here
				return { loggedIn: true };
			}
			if (refreshed.status === "unreachable") {
				// A network failure says nothing about the refresh token, and a
				// browser login would need the same unreachable server.
				return {
					loggedIn: false,
					reason: "token-refresh-unreachable",
					error: refreshed.error,
				};
			}
			// If the refresh token isn't valid, then we ask the user to login again
			if (ctx.isNonInteractiveOrCI()) {
				return {
					loggedIn: false,
					reason: "token-expired-non-interactive",
				};
			}
			if (await login(props)) {
				return { loggedIn: true };
			}
			return { loggedIn: false, reason: "token-expired-login-failed" };
		} else {
			return { loggedIn: true };
		}
	}

	async function logout(profile?: string): Promise<void> {
		const clearedTemporary = clearTemporaryAccount();

		if (ctx.hasEnvCredentials()) {
			// Env credentials override any login details, so we cannot log out.
			ctx.logger.log(
				"You are logged in with an API Token. Unset the CLOUDFLARE_API_TOKEN in the " +
					"environment to log out."
			);
			return;
		}

		const storedRefreshToken = readStoredAuthState({
			warningLogger: ctx.logger,
			storage: getStorage(profile),
		}).refreshToken;
		if (!storedRefreshToken) {
			ctx.logger.log(
				clearedTemporary
					? "Cleared temporary preview account."
					: "Not logged in, exiting..."
			);
			return;
		}

		const body =
			`client_id=${encodeURIComponent(getClientId())}&` +
			`token_type_hint=refresh_token&` +
			`token=${encodeURIComponent(storedRefreshToken.value || "")}`;

		const revokeUrl = getRevokeUrlFromEnv();
		let revokeFailure: string | undefined;
		let response: Response | undefined;
		try {
			const signal = AbortSignal.timeout(REVOKE_REQUEST_TIMEOUT_MS);
			const headers: Record<string, string> = {
				"Content-Type": "application/x-www-form-urlencoded",
			};
			const authDomain = getAuthDomainFromEnv();
			const normalizedAuthHost = new URL(`https://${authDomain}`).host;
			const revokeHost = new URL(revokeUrl).host;
			if (
				revokeHost === normalizedAuthHost &&
				(getCfAuthorizationTokenFromEnv() !== undefined ||
					normalizedAuthHost !== DEFAULT_PUBLIC_AUTH_DOMAIN)
			) {
				// Staging and custom auth domains may sit behind Cloudflare Access
				// (302 redirect or service-auth-only 403). Skip probing the public
				// `dash.cloudflare.com` host to avoid extra requests on normal
				// logouts and avoid sending Access service-token headers meant for
				// user preview workers to the public auth host.
				Object.assign(
					headers,
					await getCloudflareAccessHeaders({
						logger: ctx.logger,
						isNonInteractiveOrCI: ctx.isNonInteractiveOrCI,
						cliDisplayName: ctx.cliDisplayName,
						signal,
					})
				);
			}
			response = await fetch(revokeUrl, {
				method: "POST",
				body,
				headers,
				signal,
			});
		} catch (e) {
			ctx.logger.debug("Failed to revoke OAuth token:", e);
			if (e instanceof UserError) {
				revokeFailure = `Could not revoke your OAuth token at ${revokeUrl}: ${e.message}`;
			} else {
				const detail = describeNetworkErrorDetail(e, REVOKE_REQUEST_TIMEOUT_MS);
				revokeFailure = `Could not reach ${revokeUrl} to revoke your OAuth token${detail}.`;
			}
		}
		if (response) {
			// Logout only depends on the HTTP status; cancel the unread body without
			// blocking on stream teardown or buffering arbitrary payloads.
			void response.body?.cancel().catch(() => {});
			if (!response.ok) {
				const status = `HTTP ${response.status} ${response.statusText}`.trim();
				revokeFailure = `Could not revoke your OAuth token at ${revokeUrl} (${status}).`;
			}
		}
		getStorage(profile).clear();
		ctx.purgeOnLoginOrLogout?.();
		if (revokeFailure) {
			ctx.logger.warn(
				`${revokeFailure}\n` +
					"Removed local credentials, but the refresh token could not be revoked remotely."
			);
		} else {
			ctx.logger.log(`Successfully logged out.`);
		}
	}

	async function getOAuthTokenFromLocalState(): Promise<string | undefined> {
		// Check if we have an OAuth token
		let stored = readStoredAuthState({
			warningLogger: ctx.logger,
			storage: getStorage(),
		});
		if (!stored.accessToken) {
			return undefined;
		}

		// If the token is expired, try to refresh it.
		// Note: we deliberately check the expiry directly rather than going through
		// `isRefreshNeeded()`, because this function is called from contexts that
		// already know they want the OAuth token (not env credentials), and we
		// don't want the env-credentials short-circuit to skip the refresh.
		const expired =
			stored.accessToken && new Date() >= new Date(stored.accessToken.expiry);
		if (expired) {
			const refreshed = await refreshToken();
			if (refreshed.status === "unreachable") {
				throw refreshed.error;
			}
			if (refreshed.status !== "refreshed") {
				return undefined;
			}
			// Re-read after the refresh has persisted the new token to disk.
			stored = readStoredAuthState({
				warningLogger: ctx.logger,
				storage: getStorage(),
			});
		}

		return stored.accessToken?.value;
	}

	function getAPITokenInternal(): ApiCredentials | undefined {
		if (activeTemporaryAccount) {
			return { apiToken: activeTemporaryAccount.account.apiToken };
		}

		return getAPIToken({
			storage: getStorage(),
			warningLogger: ctx.logger,
			allowGlobalAuthKey: ctx.allowGlobalAuthKey,
		});
	}

	function requireApiTokenInternal(): ApiCredentials {
		if (activeTemporaryAccount) {
			return { apiToken: activeTemporaryAccount.account.apiToken };
		}

		return requireApiToken({
			storage: getStorage(),
			warningLogger: ctx.logger,
			allowGlobalAuthKey: ctx.allowGlobalAuthKey,
		});
	}

	function setTemporaryAllowed(
		allowed: boolean,
		request?: TemporaryAccountRequest
	): void {
		temporaryRequest =
			allowed && ctx.temporary !== undefined ? (request ?? {}) : undefined;
		activeTemporaryAccount = undefined;
	}

	function isTemporaryAllowed(): boolean {
		return temporaryRequest !== undefined;
	}

	function getActiveTemporaryAccount(): TemporaryPreviewAccount | undefined {
		return activeTemporaryAccount;
	}

	async function activateTemporaryAccount(): Promise<{
		account: TemporaryPreviewAccount;
		cached: boolean;
	}> {
		if (!ctx.temporary) {
			throw new UserError(
				`Temporary preview accounts are not supported by ${ctx.cliDisplayName}.`,
				{ telemetryMessage: "user temporary account unsupported" }
			);
		}

		const result = await getOrCreateTemporaryPreviewAccount({
			...ctx.temporary,
			...(temporaryRequest ? { request: temporaryRequest } : {}),
		});
		activeTemporaryAccount = result.account;
		return result;
	}

	function clearTemporaryAccount(): boolean {
		activeTemporaryAccount = undefined;
		return ctx.temporary?.storage.clear() ?? false;
	}

	function setProfile(profile: string): void {
		activeProfile = profile;
	}

	function getActiveProfile(): string {
		return activeProfile;
	}

	function getScopes(): string[] | undefined {
		return readStoredAuthState({
			warningLogger: ctx.logger,
			storage: getStorage(),
		}).scopes;
	}

	return {
		setProfile,
		getActiveProfile,
		login,
		logout,
		loginOrRefreshIfRequired,
		getOAuthTokenFromLocalState,
		getAPIToken: getAPITokenInternal,
		requireApiToken: requireApiTokenInternal,
		getScopes,
		setTemporaryAllowed,
		isTemporaryAllowed,
		getActiveTemporaryAccount,
		activateTemporaryAccount,
	};
}
