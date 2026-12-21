import path from "node:path";
import { dedent } from "ts-dedent";
import { UserError } from "../errors";
import { getGlobalConfigPath } from "../global-wrangler-config-path";
import { getCloudflareComplianceRegionFromEnv } from "./compliance-region";
import {
	getBooleanEnvironmentVariableFactory,
	getEnvironmentVariableFactory,
} from "./factory";
import type { Config } from "../config";

/**
 * `WRANGLER_C3_COMMAND` can override the command used by `wrangler init` when delegating to C3.
 *
 * By default this will use `create cloudflare`.
 *
 * To run against the beta release of C3 use:
 *
 * ```sh
 * # Tell Wrangler to use the beta version of create-cloudflare
 * WRANGLER_C3_COMMAND="create cloudflare@beta" npx wrangler init
 * ```
 *
 * To test the integration between wrangler and C3 locally, use:
 *
 * ```sh
 * # Ensure both Wrangler and C3 are built
 * npm run build
 * # Tell Wrangler to use the local version of create-cloudflare
 * WRANGLER_C3_COMMAND="exec ./packages/create-cloudflare" npx wrangler init temp
 * ```
 *
 * Note that you cannot use `WRANGLER_C3_COMMAND="create cloudflare@2"` if you are
 * running Wrangler from inside the monorepo as the bin paths get messed up.
 */
export const getC3CommandFromEnv = getEnvironmentVariableFactory({
	variableName: "WRANGLER_C3_COMMAND",
	defaultValue: () => "create cloudflare",
});

const getDoNotTrackFromEnv = getEnvironmentVariableFactory({
	variableName: "DO_NOT_TRACK",
});

/** Whether `DO_NOT_TRACK` is set to a supported telemetry opt-out value. */
export function isDoNotTrackEnabled(): boolean {
	const value = getDoNotTrackFromEnv()?.toLowerCase();
	return value === "1" || value === "true";
}

const getWranglerSendMetricsVariableFromEnv =
	getBooleanEnvironmentVariableFactory({
		variableName: "WRANGLER_SEND_METRICS",
	});

/**
 * `WRANGLER_SEND_METRICS` controls whether we attempt to send metrics information to Sparrow.
 * `DO_NOT_TRACK` takes precedence when it is set to an opt-out value.
 */
export function getWranglerSendMetricsFromEnv(): boolean | undefined {
	if (isDoNotTrackEnabled()) {
		return false;
	}

	return getWranglerSendMetricsVariableFromEnv();
}

/**
 * `WRANGLER_NO_SKILLS_UPDATE_PROMPTS` suppresses the prompt that offers to
 * update Cloudflare agent skills when they are out of date.
 *
 * Set to `"true"` to never be prompted for skills updates.
 */
export const getNoSkillsUpdatePromptsFromEnv =
	getBooleanEnvironmentVariableFactory({
		variableName: "WRANGLER_NO_SKILLS_UPDATE_PROMPTS",
	});

/**
 * `WRANGLER_SEND_ERROR_REPORTS` controls whether we attempt to send error reports to Sentry.
 *
 * Defaults to `false` to avoid noisy false-positive reports. Users can opt in
 * by setting `WRANGLER_SEND_ERROR_REPORTS=true`.
 */
export const getWranglerSendErrorReportsFromEnv =
	getBooleanEnvironmentVariableFactory({
		variableName: "WRANGLER_SEND_ERROR_REPORTS",
		defaultValue: false,
	});

/**
 * Set `WRANGLER_API_ENVIRONMENT` environment variable to "staging" to tell Wrangler to hit the staging APIs rather than production.
 */
export const getCloudflareApiEnvironmentFromEnv = getEnvironmentVariableFactory(
	{
		variableName: "WRANGLER_API_ENVIRONMENT",
		defaultValue: () => "production" as const,
		choices: ["production", "staging"] as const,
	}
);

/**
 * The compliance region to use for the API requests.
 */
export type ComplianceConfig = Partial<Pick<Config, "compliance_region">>;

/** Used for commands that explicitly do not support compliance regions other than "public" */
export const COMPLIANCE_REGION_CONFIG_PUBLIC: ComplianceConfig = {
	compliance_region: "public",
};

/**
 * Used for commands where there is no configuration available and
 * we rely upon the CLOUDFLARE_COMPLIANCE_REGION environment variable
 * to determine the compliance region.
 */
export const COMPLIANCE_REGION_CONFIG_UNKNOWN: ComplianceConfig = {
	compliance_region: undefined,
};

/**
 * Set `CLOUDFLARE_COMPLIANCE_REGION` environment variable to "fedramp_high"
 * or "fedramp-high", or set the `compliance_region` property in the Wrangler
 * configuration to tell Wrangler to run in FedRAMP High compliance region mode,
 * rather than "public" mode.
 */
export const getCloudflareComplianceRegion = (
	complianceConfig: ComplianceConfig
) => {
	const regionFromEnv = getCloudflareComplianceRegionFromEnv();
	// `cloudflare.config.ts` writes the region as `fedramp-high`.
	const complianceRegionFromEnv =
		regionFromEnv === "fedramp-high" ? "fedramp_high" : regionFromEnv;
	if (
		complianceRegionFromEnv !== undefined &&
		complianceConfig?.compliance_region !== undefined &&
		complianceRegionFromEnv !== complianceConfig.compliance_region
	) {
		throw new UserError(
			dedent`
			The compliance region has been set to different values in two places:
			 - \`CLOUDFLARE_COMPLIANCE_REGION\` environment variable: \`${regionFromEnv}\`
			 - \`compliance_region\` configuration property: \`${complianceConfig.compliance_region}\`
			`,
			{ telemetryMessage: false }
		);
	}
	return (
		complianceRegionFromEnv || complianceConfig?.compliance_region || "public"
	);
};

const getCloudflareApiBaseUrlFromEnv = getEnvironmentVariableFactory({
	variableName: "CLOUDFLARE_API_BASE_URL",
	deprecatedName: "CF_API_BASE_URL",
});

/**
 * `CLOUDFLARE_API_BASE_URL` specifies the URL to the Cloudflare API.
 *
 * If this environment variable is not set, it will default to a URL computed from the
 * Cloudflare compliance region and the API environment.
 */
export const getCloudflareApiBaseUrl = (complianceConfig: ComplianceConfig) =>
	getCloudflareApiBaseUrlFromEnv() ??
	`https://api${getComplianceRegionSubdomain(complianceConfig)}${getStagingSubdomain()}.cloudflare.com/client/v4`;

const getEdgePreviewUrlFromEnv = getEnvironmentVariableFactory({
	variableName: "WRANGLER_EDGE_PREVIEW_URL",
});

/**
 * Reads the origin set by `WRANGLER_EDGE_PREVIEW_URL`. Remote previews send
 * requests there instead of to the Worker's preview host.
 *
 * This is for internal testing. It lets tests run remote previews and remote
 * bindings against a local server that stands in for Cloudflare's network.
 *
 * @returns The origin's protocol, hostname and port, or `undefined` when the variable is unset or empty.
 * @throws {UserError} If the value is not an `https:` origin, or an `http:` origin on a loopback address.
 */
export function getEdgePreviewOriginFromEnv():
	| Pick<URL, "protocol" | "hostname" | "port">
	| undefined {
	const value = getEdgePreviewUrlFromEnv();
	if (!value) {
		return undefined;
	}

	const url = URL.parse(value);
	if (
		url === null ||
		// Parsing resolves dot segments, so check the raw value for a path too.
		!/^https?:\/\/[^/?#]+\/?$/i.test(value) ||
		url.href !== `${url.origin}/` ||
		// Plain HTTP would expose the preview token to anyone on the network path.
		(url.protocol === "http:" && !isLoopbackHostname(url.hostname))
	) {
		throw new UserError(
			`\`WRANGLER_EDGE_PREVIEW_URL\` must be an https origin, or an http origin on a loopback address such as \`http://127.0.0.1:8787\`, but got \`${value}\`.`,
			{ telemetryMessage: "dev remote preview origin invalid" }
		);
	}

	return {
		protocol: url.protocol,
		hostname: url.hostname,
		port: url.port || (url.protocol === "https:" ? "443" : "80"),
	};
}

function isLoopbackHostname(hostname: string): boolean {
	return (
		hostname === "localhost" ||
		hostname === "[::1]" ||
		/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)
	);
}

/**
 * Compute the subdomain for the compliance region.
 */
export function getComplianceRegionSubdomain(
	complianceConfig: ComplianceConfig
): string {
	return getCloudflareComplianceRegion(complianceConfig) === "fedramp_high"
		? ".fed"
		: "";
}

/**
 * Selects the managed container registry for a Container image.
 */
export type ContainerRegistryConfig = ComplianceConfig & {
	/**
	 * One of the image's `jurisdictions`. In the public compliance region's
	 * production environment, each jurisdiction selects its own managed registry.
	 */
	jurisdiction?: string;
};

/** Jurisdictions with their own managed container registry. */
const CONTAINER_REGISTRY_JURISDICTIONS = ["eu", "fedramp", "us"] as const;

/**
 * Managed registry subdomain for each Container image jurisdiction. `retail`
 * names the default public registry, so it has no subdomain.
 */
const CONTAINER_REGISTRY_JURISDICTION_SUBDOMAINS = new Map<string, string>([
	["eu", "eu"],
	["fedramp", "frm"],
	["retail", ""],
	["us", "us"],
] satisfies [
	(typeof CONTAINER_REGISTRY_JURISDICTIONS)[number] | "retail",
	string,
][]);

/**
 * Returns the managed container registry for the configured API environment,
 * compliance region, and image jurisdiction.
 *
 * @param registryConfig - Compliance region, and optionally one of the image's jurisdictions.
 * @returns The managed registry hostname, respecting `CLOUDFLARE_CONTAINER_REGISTRY` and `WRANGLER_API_ENVIRONMENT`.
 */
export function getCloudflareContainerRegistry(
	registryConfig: ContainerRegistryConfig = COMPLIANCE_REGION_CONFIG_UNKNOWN
): string {
	if (process.env.CLOUDFLARE_CONTAINER_REGISTRY) {
		return process.env.CLOUDFLARE_CONTAINER_REGISTRY;
	}

	const isStaging = process.env.WRANGLER_API_ENVIRONMENT === "staging";
	const environmentPrefix = isStaging ? "staging." : "";
	const jurisdictionSubdomain =
		registryConfig.jurisdiction === undefined
			? undefined
			: CONTAINER_REGISTRY_JURISDICTION_SUBDOMAINS.get(
					registryConfig.jurisdiction
				);
	// Only public production has jurisdictional registries. Staging and FedRAMP
	// High each have a single registry, which every jurisdiction uses.
	if (
		jurisdictionSubdomain !== undefined &&
		!isStaging &&
		getCloudflareComplianceRegion(registryConfig) === "public"
	) {
		return jurisdictionSubdomain === ""
			? "registry.cloudflare.com"
			: `${jurisdictionSubdomain}.registry.cloudflare.com`;
	}
	const complianceRegionSubdomain =
		getComplianceRegionSubdomain(registryConfig);

	return `${environmentPrefix}registry${complianceRegionSubdomain}.cloudflare.com`;
}

/**
 * Returns the registry selection for each of a Container image's
 * `jurisdictions`, or the default registry when it has none.
 *
 * @param complianceConfig - Compliance configuration used to select the managed registries.
 * @param jurisdictions - The image's `jurisdictions`.
 * @returns One registry selection per distinct registry the image is pushed
 * to. Jurisdictions that resolve to an earlier entry's registry, such as when
 * `CLOUDFLARE_CONTAINER_REGISTRY` is set, are dropped.
 */
export function getContainerImageRegistryConfigs(
	complianceConfig: ComplianceConfig,
	jurisdictions: readonly string[] | undefined
): ContainerRegistryConfig[] {
	const { compliance_region } = complianceConfig;
	if (jurisdictions === undefined || jurisdictions.length === 0) {
		return [{ compliance_region }];
	}

	const registryConfigs = new Map<string, ContainerRegistryConfig>();
	for (const jurisdiction of jurisdictions) {
		const registryConfig = { compliance_region, jurisdiction };
		const registry = getCloudflareContainerRegistry(registryConfig);
		if (!registryConfigs.has(registry)) {
			registryConfigs.set(registry, registryConfig);
		}
	}
	return [...registryConfigs.values()];
}

/**
 * Splits a container image reference into its registry host and the rest of
 * the reference. Like Docker, the first path segment is a registry host only
 * when it contains `.` or `:`, or is `localhost`.
 *
 * @param image - Image reference, with or without a registry host.
 * @returns The registry host, if any, and the reference without it.
 */
export function splitContainerImageRegistry(image: string): {
	registry?: string;
	path: string;
} {
	const separator = image.indexOf("/");
	if (separator === -1) {
		return { path: image };
	}
	const host = image.slice(0, separator);
	if (!/[.:]/.test(host) && host !== "localhost") {
		return { path: image };
	}
	return { registry: host, path: image.slice(separator + 1) };
}

/**
 * Returns the account's Cloudflare-managed container registries, including the
 * registries used by images with `jurisdictions`.
 *
 * @param complianceConfig - Compliance configuration used to select the managed registries.
 * @returns The distinct managed registry hostnames, default registry first.
 */
export function getCloudflareContainerRegistries(
	complianceConfig: ComplianceConfig = COMPLIANCE_REGION_CONFIG_UNKNOWN
): string[] {
	const registries = [undefined, ...CONTAINER_REGISTRY_JURISDICTIONS].map(
		(jurisdiction) =>
			getCloudflareContainerRegistry({
				compliance_region: complianceConfig.compliance_region,
				jurisdiction,
			})
	);
	return [...new Set(registries)];
}

/**
 * Whether a hostname is one of the account's Cloudflare-managed container
 * registries, including the registries used by images with `jurisdictions`.
 *
 * @param hostname - Registry hostname to check.
 * @param complianceConfig - Compliance configuration used to select the managed registries.
 * @returns Whether the hostname is a Cloudflare-managed registry.
 */
export function isCloudflareContainerRegistry(
	hostname: string,
	complianceConfig: ComplianceConfig = COMPLIANCE_REGION_CONFIG_UNKNOWN
): boolean {
	return getCloudflareContainerRegistries(complianceConfig).includes(hostname);
}

/**
 * Compute the subdomain for the staging environment.
 */
function getStagingSubdomain(): string {
	return getCloudflareApiEnvironmentFromEnv() === "staging" ? ".staging" : "";
}

/**
 * `WRANGLER_LOG_SANITIZE` specifies whether we sanitize debug logs.
 *
 * By default we do, since debug logs could be added to GitHub issues and shouldn't include sensitive information.
 */
export const getSanitizeLogs = getBooleanEnvironmentVariableFactory({
	variableName: "WRANGLER_LOG_SANITIZE",
	defaultValue: true,
});

/**
 * `WRANGLER_OUTPUT_FILE_DIRECTORY` specifies a directory where we should write a file containing output data in ND-JSON format.
 *
 * If this is set a random file will be created in this directory, and certain Wrangler commands will write entries to this file.
 * This is overridden by the `WRANGLER_OUTPUT_FILE_PATH` environment variable.
 */
export const getOutputFileDirectoryFromEnv = getEnvironmentVariableFactory({
	variableName: "WRANGLER_OUTPUT_FILE_DIRECTORY",
});

/**
 * `WRANGLER_OUTPUT_FILE_PATH` specifies a path to a file where we should write output data in ND-JSON format.
 *
 * If this is set certain Wrangler commands will write entries to this file.
 * This overrides the `WRANGLER_OUTPUT_FILE_DIRECTORY` environment variable.
 */
export const getOutputFilePathFromEnv = getEnvironmentVariableFactory({
	variableName: "WRANGLER_OUTPUT_FILE_PATH",
});

/**
 * `WRANGLER_CI_MATCH_TAG` specifies a Worker tag
 *
 * If this is set, Wrangler will ensure the Worker being targeted has this tag
 */
export const getCIMatchTag = getEnvironmentVariableFactory({
	variableName: "WRANGLER_CI_MATCH_TAG",
});

/**
 * `WRANGLER_CI_OVERRIDE_NAME` specifies a Worker name
 *
 * If this is set, Wrangler will override the Worker name with this one
 */
export const getCIOverrideName = getEnvironmentVariableFactory({
	variableName: "WRANGLER_CI_OVERRIDE_NAME",
});

/**
 * `WRANGLER_CI_OVERRIDE_NETWORK_MODE_HOST` specifies whether --network=host should be set
 *
 * If this is set to true, Wrangler will use the --network=host flag when calling out to docker to build container images
 */
export const getCIOverrideNetworkModeHost = getEnvironmentVariableFactory({
	variableName: "WRANGLER_CI_OVERRIDE_NETWORK_MODE_HOST",
});

/**
 * `WRANGLER_CI_GENERATE_PREVIEW_ALIAS` specifies whether to generate a preview alias during version upload
 *
 * If this is set to true, Wrangler will attempt to autogenerate the preview alias by using the branch
 * name. If the branch name is too long and an alias cannot be created, a warning will be printed to the console.
 */
export const getCIGeneratePreviewAlias = getEnvironmentVariableFactory({
	variableName: "WRANGLER_CI_GENERATE_PREVIEW_ALIAS",
	defaultValue: () => "false" as const,
	choices: ["true", "false"] as const,
});

/**
 * `WORKERS_CI_BRANCH` is the branch name exposed by Workers CI
 *
 */
export const getWorkersCIBranchName = getEnvironmentVariableFactory({
	variableName: "WORKERS_CI_BRANCH",
});

/**
 * `WRANGLER_BUILD_CONDITIONS` specifies the "build conditions" to use when importing packages at build time.
 *
 * See https://nodejs.org/api/packages.html#conditional-exports
 * and https://esbuild.github.io/api/#how-conditions-work.
 *
 * If this is set, Wrangler will configure esbuild to use this list of conditions.
 * The format is a string of comma separated conditions.
 */
export const getBuildConditionsFromEnv = getEnvironmentVariableFactory({
	variableName: "WRANGLER_BUILD_CONDITIONS",
});

/**
 * `WRANGLER_BUILD_PLATFORM` specifies the "build platform" to use when importing packages at build time.
 *
 * See https://esbuild.github.io/api/#platform
 * and https://esbuild.github.io/api/#how-conditions-work.
 *
 * If this is set, Wrangler will configure esbuild to use this platform.
 */
export const getBuildPlatformFromEnv = getEnvironmentVariableFactory({
	variableName: "WRANGLER_BUILD_PLATFORM",
});

/**
 * `WRANGLER_REGISTRY_PATH` specifies the file based dev registry folder
 */
export const getRegistryPath = getEnvironmentVariableFactory({
	variableName: "WRANGLER_REGISTRY_PATH",
	defaultValue() {
		return path.join(getGlobalConfigPath(), "registry");
	},
});

/**
 * `WRANGLER_D1_EXTRA_LOCATION_CHOICES` is an internal variable to let D1 team target their testing environments.
 *
 * External accounts cannot access testing environments, so should not set this variable.
 */
export const getD1ExtraLocationChoices: () => string | undefined =
	getEnvironmentVariableFactory({
		variableName: "WRANGLER_D1_EXTRA_LOCATION_CHOICES",
	});

/**
 * `WRANGLER_DOCKER_BIN` specifies the path to a docker binary.
 *
 * By default it's `docker`.
 */
export { getDockerPath } from "../docker-path";

export const getSubdomainMixedStateCheckDisabled =
	getBooleanEnvironmentVariableFactory({
		variableName: "WRANGLER_DISABLE_SUBDOMAIN_MIXED_STATE_CHECK",
		defaultValue: false,
	});

/**
/**
 * `CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV` specifies whether to load vars for local dev from `.env` files.
 */
export const getCloudflareLoadDevVarsFromDotEnv =
	getBooleanEnvironmentVariableFactory({
		variableName: "CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV",
		defaultValue: true,
	});

/**
 * `CLOUDFLARE_INCLUDE_PROCESS_ENV` specifies whether to include the `process.env` in vars loaded from `.env` for local development.
 */
export const getCloudflareIncludeProcessEnvFromEnv =
	getBooleanEnvironmentVariableFactory({
		variableName: "CLOUDFLARE_INCLUDE_PROCESS_ENV",
		defaultValue: false,
	});

export const getTraceHeader = getEnvironmentVariableFactory({
	variableName: "WRANGLER_TRACE_ID",
});

export const getDisableConfigWatching = getBooleanEnvironmentVariableFactory({
	variableName: "WRANGLER_CI_DISABLE_CONFIG_WATCHING",
	defaultValue: false,
});

/**
 * Hide the Wrangler version banner and command status (deprecated/experimental) warnings
 */
export const getWranglerHideBanner = getBooleanEnvironmentVariableFactory({
	variableName: "WRANGLER_HIDE_BANNER",
	defaultValue: false,
});

/**
 * `CLOUDFLARE_ENV` specifies the currently selected Wrangler/Cloudflare environment.
 */
export const getCloudflareEnv = getEnvironmentVariableFactory({
	variableName: "CLOUDFLARE_ENV",
});

/**
 * `OPEN_NEXT_DEPLOY` is an environment variables that indicates that the current process is being
 * run by the open-next deploy command
 */
export const getOpenNextDeployFromEnv = getEnvironmentVariableFactory({
	variableName: "OPEN_NEXT_DEPLOY",
});

/**
 * `X_LOCAL_EXPLORER` enables the local explorer UI at /cdn-cgi/local/explorer.
 */
export const getLocalExplorerEnabledFromEnv =
	getBooleanEnvironmentVariableFactory({
		variableName: "X_LOCAL_EXPLORER",
		defaultValue: true,
	});

/**
 * Experimental opt-in to extend Miniflare's `/cdn-cgi/` Host and Origin allowlist
 * with Vite's resolved `server.allowedHosts` or `preview.allowedHosts`.
 *
 * Defaults to `false`. Enable only when every listed host should have access to
 * Local Explorer APIs. Vite's `allowedHosts: true` retains the default allowlist.
 */
export const getLocalExplorerUseViteAllowedHostsFromEnv =
	getBooleanEnvironmentVariableFactory({
		variableName: "X_LOCAL_EXPLORER_USE_VITE_ALLOWED_HOSTS",
		defaultValue: false,
	});

/**
 * `X_LOCAL_OBSERVABILITY` turns on local-dev observability capture. Both
 * `wrangler dev` and the Vite plugin read it and pass it through as the one
 * `unsafeObservability` Miniflare option, which makes core attach the trace
 * collector to each user worker.
 *
 * Defaults to `true` so the Local Explorer's Observability tab captures traces
 * and logs out of the box. Set `X_LOCAL_OBSERVABILITY=false` to opt out — for
 * example if the extra per-worker services (collector + streaming tail) cause
 * trouble in a multi-process dev-registry setup.
 */
export const getLocalObservabilityEnabledFromEnv =
	getBooleanEnvironmentVariableFactory({
		variableName: "X_LOCAL_OBSERVABILITY",
		defaultValue: true,
	});

/**
 * `X_BROWSER_HEADFUL` opens the browser in headful (visible) mode when using the
 * Browser Run API in local development.
 *
 * Set to "true" to enable:
 *
 * ```sh
 * X_BROWSER_HEADFUL=true vite dev
 * ```
 *
 * Note: when using `@cloudflare/playwright`, two Chrome windows may appear — the initial blank
 * page and the one created by `browser.newPage()`. This is expected due to how Playwright handles
 * browser contexts via CDP.
 */
export const getBrowserRenderingHeadfulFromEnv =
	getBooleanEnvironmentVariableFactory({
		variableName: "X_BROWSER_HEADFUL",
		defaultValue: false,
	});

/**
 * `CLOUDFLARE_CF_FETCH_ENABLED` controls whether Miniflare fetches the `cf.json` file
 * containing request.cf properties from workers.cloudflare.com.
 *
 * - If set to "false", disables fetching and uses fallback data (no files created)
 * - If set to "true" or not set, uses the default behavior (fetches and caches cf.json)
 *
 * This is particularly useful for non-JavaScript projects that don't want
 * a node_modules directory created automatically.
 *
 * Example:
 * ```sh
 * # Disable cf fetching entirely
 * CLOUDFLARE_CF_FETCH_ENABLED=false npx wrangler dev
 * ```
 */
export const getCfFetchEnabledFromEnv = getBooleanEnvironmentVariableFactory({
	variableName: "CLOUDFLARE_CF_FETCH_ENABLED",
	defaultValue: true,
});

/**
 * `CLOUDFLARE_CF_FETCH_PATH` specifies a custom path for caching the cf.json file.
 *
 * - If set, uses the specified path instead of the default node_modules/.mf/cf.json
 * - If not set, uses the default location (node_modules/.mf/cf.json)
 *
 * Example:
 * ```sh
 * # Use a custom cache location
 * CLOUDFLARE_CF_FETCH_PATH=/tmp/cf-cache.json npx wrangler dev
 * ```
 */
export const getCfFetchPathFromEnv = getEnvironmentVariableFactory({
	variableName: "CLOUDFLARE_CF_FETCH_PATH",
});

/**
 * `WRANGLER_CACHE_DIR` specifies a custom directory for Wrangler's cache files.
 * This overrides the default `node_modules/.cache/wrangler` location.
 * Useful for Yarn PnP or projects without node_modules.
 */
export const getWranglerCacheDirFromEnv = getEnvironmentVariableFactory({
	variableName: "WRANGLER_CACHE_DIR",
});

/**
 * `CLOUDFLARED_PATH` specifies a custom path to a cloudflared binary.
 *
 * If set, Wrangler will use this cloudflared binary instead of downloading one.
 * The path must point to an existing executable file.
 */
export const getCloudflaredPathFromEnv = getEnvironmentVariableFactory({
	variableName: "CLOUDFLARED_PATH",
});
