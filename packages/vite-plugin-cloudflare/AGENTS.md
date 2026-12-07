# vite-plugin-cloudflare

- Actionable messages name the CLI through `CLI_DISPLAY_NAME` in `src/constants.ts`.
- Remote-binding credentials are keyed by the resolved auth profile as well as the project directory and account, so a profile change on restart replaces the session's authentication.

## Playground tests

- Default to `getTextResponse()` and `getJsonResponse()` from `playground/__test-utils__/responses.ts`. They send browser navigation headers, which the asset and router workers branch on.
- Those helpers use undici's `request()` deliberately. `fetch()` overwrites `Sec-Fetch-Mode` with `cors`, and no Fetch-based API can send `navigate`, so do not simplify them back to `fetch()`.
- Use `getResponse()` only when the assertion needs the browser. Anything routed through Playwright can outlive a timed-out test and surface as an unhandled rejection, which fails the whole run rather than one test.
- Keep `WAIT_FOR_OPTIONS` comfortably below the test timeout, otherwise `vi.waitFor()` never reports the assertion that was failing.
