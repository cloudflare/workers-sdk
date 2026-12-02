/**
 * Dependencies that _are not_ bundled along with miniflare.
 *
 * These must be explicitly documented with a reason why they cannot be bundled.
 * This list is validated by `tools/deployments/validate-package-dependencies.ts`.
 */
export const EXTERNAL_DEPENDENCIES = [
	// Miniflare's Worker options schema extends this package's schemas, and its
	// public declarations import its types. Loading the installed copy keeps
	// validation in step with the version the user imports in
	// `cloudflare.config.ts`.
	"@cloudflare/config",

	// Installed once and shared with @cloudflare/config, whose schemas Miniflare
	// composes into its own, instead of bundling another copy of Zod.
	"zod",

	// Must be external - uses require.resolve() and require.cache manipulation
	// to load fresh instances of the module at runtime (see sourcemap.ts)
	"@cspotcode/source-map-support",

	// Native binary with platform-specific builds - cannot be bundled
	"sharp",

	// Optional native binding loaded by the bundled proxy-agent implementation
	// when a proxy requests Negotiate/SPNEGO authentication
	"kerberos",

	// Must be external - dynamically required at runtime in worker threads via
	// require("undici") for synchronous fetch operations (see fetch-sync.ts)
	"undici",

	// Native binary - Cloudflare's JavaScript runtime cannot be bundled
	"workerd",

	// Has optional native bindings (bufferutil, utf-8-validate) for performance;
	// bundling would lose these optimizations and fall back to JS implementations
	"ws",

	// Must be external - dynamically required at runtime via require("youch")
	// for lazy loading of pretty error pages
	"youch",
];
