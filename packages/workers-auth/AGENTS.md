# workers-auth

OAuth for Cloudflare CLIs. `src/core/` is CLI-agnostic, and each CLI is a thin descriptor plus entrypoint (`src/wrangler/`, `src/cf/`).

- Nothing in the shared code carries one CLI's branding, paths, or OAuth registration. User-facing strings take the CLI's name and commands from the context, and anything that varies per CLI goes on its `CliDescriptor`.
- The package never resolves the config directory itself. The consumer passes `getConfigPath`, and every path helper and store takes it explicitly.
- Talk only to the OAuth endpoints. No direct Cloudflare REST API calls.
- Log through the injected `ctx.logger`. Temporary-account notices go through `temporaryAccountLogger`, so that a CLI can keep them off stdout.
- `telemetryMessage` labels on `UserError`s are part of the telemetry contract. Preserve existing labels verbatim.
- Validate every user-supplied account ID with `validateAccountId()` before it reaches an API URL path.
- Narrow response bodies from the OAuth endpoints before use rather than casting them. An intermediary's envelope, or a 2xx without a grant, must produce a reportable error.
- Check any server-supplied verification URL with `assertTrustedVerificationUrl()` before printing or opening it.
- The OS keyring holds only the encryption key, never the credentials.
- Every store is profile-aware. Re-resolve the active store on each credential operation, so that profile and keyring changes take effect without rebuilding the OAuth flow.
- A requestable `cf` scope must appear in the client registration and resolve in the consent service's catalog. Keep registered exceptions as explicit negative regression tests, and retain grandfathered legacy scopes and registration order.
- Files derived from BitySA/oauth2-auth-code-pkce carry the Apache-2.0 header.
