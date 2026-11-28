/**
 * Dependencies that must be installed alongside Miniflare.
 *
 * These must be explicitly documented with a reason why they cannot be bundled.
 * This list is validated by `tools/deployments/validate-package-dependencies.ts`.
 */
export const EXTERNAL_DEPENDENCIES = [
	// Public declarations refer to these packages. Browser and Zod runtime
	// implementations remain bundled in the existing CJS output.
	"@cloudflare/workers-types",
	"@puppeteer/browsers",
	"@types/ws",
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
