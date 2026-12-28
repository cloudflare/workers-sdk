import { URLSearchParams } from "node:url";
import {
	APIError,
	resolveNamedTunnel as resolveNamedTunnelWithCredentials,
	UserError,
} from "@cloudflare/workers-utils";
import { version as wranglerVersion } from "../../package.json";
import { fetchResult } from "../cfetch";
import { logger } from "../logger";
import { requireApiToken, requireAuth } from "../user";
import type { ComplianceConfig } from "@cloudflare/workers-utils";
import type { Config } from "@cloudflare/workers-utils/config";

/**
 * Error message for tunnel permission issues when using OAuth login.
 * Tunnel commands require specific API token permissions that are not yet
 * available via OAuth scopes.
 */
const TUNNEL_PERMISSION_ERROR_MESSAGE = `
Cloudflare Tunnel commands require API token authentication with tunnel permissions.

OAuth login (via 'wrangler login') does not currently include tunnel permissions.
To use tunnel commands, please authenticate using an API token:

1. Create an API token at https://dash.cloudflare.com/profile/api-tokens
2. Create a custom token with:
   - Account > Cloudflare Tunnel > Edit
3. Set the token and account ID as environment variables:
   export CLOUDFLARE_API_TOKEN=<your-token>
   export CLOUDFLARE_ACCOUNT_ID=<your-account-id>

Then run your tunnel command again.
`.trim();

/**
 * Show API token guidance for permission errors and preserve API diagnostics
 * for other user-facing tunnel failures without reporting them to Sentry.
 */
async function withTunnelErrorHandling<T>(
	operation: () => Promise<T>
): Promise<T> {
	try {
		return await operation();
	} catch (error) {
		if (error instanceof APIError) {
			if (error.status === 403 || error.status === 401) {
				throw new UserError(TUNNEL_PERMISSION_ERROR_MESSAGE, {
					telemetryMessage: "tunnel api permission error",
				});
			}
			error.preventReport();
		}
		throw error;
	}
}

/** Tunnel details used by the CLI. */
export interface CloudflareTunnel {
	id?: string;
	name?: string;
	status?: string;
	tun_type?: string;
	created_at?: string;
	conns_active_at?: string | null;
}

/** Create a new tunnel. */
export async function createTunnel(
	complianceConfig: ComplianceConfig,
	accountId: string,
	name: string
): Promise<CloudflareTunnel> {
	return withTunnelErrorHandling(() =>
		fetchResult(complianceConfig, `/accounts/${accountId}/cfd_tunnel`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name, config_src: "cloudflare" }),
		})
	);
}

/** Get a tunnel by ID. */
export async function getTunnel(
	complianceConfig: ComplianceConfig,
	accountId: string,
	tunnelId: string
): Promise<CloudflareTunnel> {
	return withTunnelErrorHandling(() =>
		fetchResult(
			complianceConfig,
			`/accounts/${accountId}/cfd_tunnel/${encodeURIComponent(tunnelId)}`
		)
	);
}

/** List tunnels, optionally applying API filters. */
export async function listTunnels(
	complianceConfig: ComplianceConfig,
	accountId: string,
	queryParams?: URLSearchParams
): Promise<CloudflareTunnel[]> {
	return withTunnelErrorHandling(async () => {
		const params = new URLSearchParams(queryParams);
		const tunnels: CloudflareTunnel[] = [];
		for (let page = 1; ; page++) {
			params.set("page", String(page));
			const results = await fetchResult<CloudflareTunnel[] | null>(
				complianceConfig,
				`/accounts/${accountId}/cfd_tunnel`,
				{},
				params
			);
			// The API's total_count can include tunnels excluded by the filters.
			if (!results?.length) {
				return tunnels;
			}
			tunnels.push(...results);
		}
	});
}

/** Delete a tunnel by ID. */
export async function deleteTunnel(
	complianceConfig: ComplianceConfig,
	accountId: string,
	tunnelId: string
): Promise<void> {
	await withTunnelErrorHandling(() =>
		fetchResult(
			complianceConfig,
			`/accounts/${accountId}/cfd_tunnel/${encodeURIComponent(tunnelId)}`,
			{ method: "DELETE" }
		)
	);
}

/** Get the token for running cloudflared. */
export async function getTunnelToken(
	complianceConfig: ComplianceConfig,
	accountId: string,
	tunnelId: string
): Promise<string> {
	return withTunnelErrorHandling(() =>
		fetchResult(
			complianceConfig,
			`/accounts/${accountId}/cfd_tunnel/${encodeURIComponent(tunnelId)}/token`
		)
	);
}

/**
 * Resolves the named tunnel to hostnames whose ingress rules
 * target the current local dev origin and the token needed
 * to start `cloudflared tunnel run`.
 */
export async function resolveNamedTunnel(
	name: string,
	origin: URL,
	options: {
		accountId: string | undefined;
		complianceRegion: Config["compliance_region"];
	}
): Promise<{
	hostnames: string[];
	token: string;
}> {
	const accountId = await requireAuth({
		account_id: options.accountId,
		compliance_region: options.complianceRegion,
	});

	return withTunnelErrorHandling(() =>
		resolveNamedTunnelWithCredentials(name, origin, {
			accountId,
			apiToken: requireApiToken(),
			complianceRegion: options.complianceRegion,
			logger,
			userAgent: `wrangler/${wranglerVersion}`,
		})
	);
}

/**
 * Tunnel ID regex pattern.
 * Accepts any UUID format (not restricted to v4) since tunnel IDs
 * are not guaranteed to be strictly UUID v4.
 */
const TUNNEL_ID_REGEX =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Check if a string looks like a tunnel ID (UUID format).
 */
function isTunnelId(input: string): boolean {
	return TUNNEL_ID_REGEX.test(input);
}

/**
 * Resolve a tunnel name or ID to a tunnel ID.
 *
 * If the input is already a UUID, return it directly.
 * Otherwise, look up the tunnel by name via the API.
 *
 * This matches cloudflared's behavior in findID().
 */
export async function resolveTunnelId(
	complianceConfig: ComplianceConfig,
	accountId: string,
	input: string
): Promise<string> {
	// If it's already a UUID, return it directly
	if (isTunnelId(input)) {
		return input;
	}

	const tunnels = await listTunnels(
		complianceConfig,
		accountId,
		new URLSearchParams({ name: input, is_deleted: "false" })
	);

	if (tunnels.length === 0) {
		throw new UserError(
			`"${input}" is neither the ID nor the name of any of your tunnels`,
			{ telemetryMessage: "tunnel resolve missing tunnel" }
		);
	}

	if (tunnels.length > 1) {
		throw new UserError(
			`Found multiple tunnels named "${input}". Please use the tunnel ID instead.`,
			{ telemetryMessage: "tunnel resolve multiple tunnels" }
		);
	}

	const tunnelId = tunnels[0].id;
	if (!tunnelId) {
		throw new UserError(
			`Tunnel "${input}" was found but has no ID. This is unexpected — please try again or use the tunnel ID directly.`,
			{ telemetryMessage: "tunnel resolve missing tunnel id" }
		);
	}
	return tunnelId;
}
