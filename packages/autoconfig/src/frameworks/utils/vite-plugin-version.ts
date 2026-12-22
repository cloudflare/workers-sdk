import { satisfies } from "semver";

/**
 * The `@cloudflare/vite-plugin` versions that support the configuration
 * generated for `cf`: v2.0.0 and every later v2 release. 2.0.0 prereleases
 * count as older, so the Wrangler migration upgrades them to a stable release.
 */
export const CF_VITE_PLUGIN_VERSION_RANGE = "^2.0.0";

/** Checks whether an exact `@cloudflare/vite-plugin` version supports `cf`. */
export function isCompatibleVitePluginVersion(version: string): boolean {
	return satisfies(version, CF_VITE_PLUGIN_VERSION_RANGE, {
		includePrerelease: true,
	});
}

/**
 * The `@cloudflare/vite-plugin` versions that support the configuration
 * generated for Wrangler. v2 doesn't load Wrangler configuration files, so
 * Wrangler projects use v1. The floor is the latest v1 release known to support
 * everything generated, because older v1 releases lack Vite 8 support and the
 * `viteEnvironment` option. Raise it if the generated config needs a newer v1.
 */
export const WRANGLER_VITE_PLUGIN_VERSION_RANGE = "^1.72.1";

/** Default Vite major for cf applications without a configured runner. */
export const CF_VITE_VERSION_RANGE = "^8.0.0";
