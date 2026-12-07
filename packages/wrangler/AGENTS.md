# Wrangler

- `telemetryMessage` values on `UserError`-compatible errors are static, safe labels of the form `<service or area> <command or sub-area> <failure>`. Keep the area first and the failure last, and do not change a label because the CLI wording changed.
- Do not use `telemetryMessage: true` unless the user-facing message cannot contain user input, file paths, resource names, IDs, secret names, raw API messages, or command input. Even then a stable label groups better.
- Command adapters stay thin where logic is shared with `cf`: SSH and registry image operations live in `@cloudflare/containers-shared`.
- `cf-wrangler` is an entrypoint of this package, not a separate package. It enforces config discovery, the new config format, and local development, and exits 2 for unknown verbs and invalid arguments because the parent CLI uses unknown verbs for feature detection. See `src/cf-wrangler/README.md`.
- Unit tests call `runWrangler()` in-process and mock the API with the MSW handlers in `src/__tests__/helpers/msw/`.
