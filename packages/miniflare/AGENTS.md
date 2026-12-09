# Miniflare

- Test files run in parallel. `concurrent: false` only serializes the tests within a file.
- Release builds set `SOURCEMAPS=false`. This omits the package's own source maps and does not disable source maps for user Workers.

## Local explorer API

- In `scripts/openapi-filter-config.mts`, prefer the upstream Cloudflare API path when a public API exists. Use `extensions.paths` only for local-only APIs or APIs with no public equivalent.
- Add ignores for parameters, headers and fields the local API does not support, so the generated schema does not claim them.

## Browser tests

- Tests that launch real Chrome warm it in `beforeAll`, using `CHROME_INSTALL_TIMEOUT` and `retryBrowserStartup()` from `test/test-shared/browser.ts`. The first launch may download Chrome, and a cached install can still exceed Chrome's readiness deadline on a loaded runner. Raising the hook timeout does not extend that deadline.
- Check the warm-up response inside the retry callback and include its body in the failure message. Quick actions return launch failures as error responses, so checking only the status hides the error that identifies a transient startup failure.
- Retry only recognized startup failures. Unrelated warm-up failures and functional assertions must fail immediately. Dispose any Miniflare instance created for a warm-up attempt before retrying.
