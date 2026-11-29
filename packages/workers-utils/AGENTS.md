# AGENTS.md — workers-utils

## OVERVIEW

Shared utility package used across wrangler, miniflare, and others. Two main areas: config validation and test helpers.

## STRUCTURE

- `src/config/` — Configuration types, validation, normalization
  - `validation.ts` — The config normalizer (large file). Central to all wrangler config processing.
  - `environment.ts` — Environment/config field definitions (many deprecated fields)
  - `config.ts` — Config types
- `src/test-helpers/` — Shared test utilities used across packages
- `src/types.ts` — Shared type definitions

## KEY EXPORTS

### Config

- Validation pipeline normalizes wrangler.json/toml into typed config objects
- Used by wrangler for all config loading
- Import configuration APIs through `@cloudflare/workers-utils/config`, defined by `src/config/public.ts`. Keep this curated barrel separate from the implementation in `src/config/index.ts` to avoid cycles.
- Existing root configuration exports are deprecated aliases in `src/config/legacy.ts`; preserve their runtime and type identity. New config APIs, including `readConfig()`, belong only in `/config`.

### D1 migrations

- `getD1MigrationFiles({ projectPath, migrationsDir, migrationsPattern })` — shared glob-based discovery used by Wrangler and the Vitest plugin. Honour `migrations_pattern` rather than recursively collecting every `.sql` file.
- `readD1Migrations()` reads those files into `D1Migration`s, and `applyD1Migrations()` (through `/apply-d1-migrations`) applies them and records them in the `d1_migrations` table that Wrangler and cf also use. `/apply-d1-migrations` runs inside workerd, so keep it free of Node.js imports.

### Shared runtime utilities

- `getNodeCompat()` / `NodeJSCompatMode` — shared compatibility mode and flag resolution through `/node-compat`, used by deployment tooling and the Vite/Vitest integrations.
- `getFreshSourceMapSupport()` — isolated source-map-support instances through `/sourcemap`. Keep source-map-support external because the helper manipulates its CommonJS module cache.

- `createConfigCache(logger)` — file-backed JSON config cache (node_modules/.cache or `.wrangler/cache`). Generic mechanism; the consumer passes its logger (this package has no logger singleton). Both `wrangler` (`src/config-cache.ts`) and `@cloudflare/workers-auth` build their own instances.
- `openInBrowser(url, logger)` — opens the `open` package with a graceful copy-paste fallback when no browser opener is available. Logger is a parameter, not imported.
- `isInteractive()` / `isNonInteractiveOrCI()` / `isCI()` — TTY / CI detection (the TTY check is inlined here to avoid a cycle back through `@cloudflare/cli-shared-helpers`). `isCI()` keys off CI specifically (ignoring TTY), for behaviour like redacting account names in public CI logs. These read `ci-info`, which is bundled into consumers' distributables. Because a bundled `ci-info` is an unmockable separate instance (and reads the real environment), consumers that need to fake CI in their tests mock **this package's** exports rather than `ci-info` — e.g. wrangler's `vitest.setup.ts` mocks `@cloudflare/workers-utils` so `isInteractive`/`isNonInteractiveOrCI`/`isCI` delegate to the mockable `ci-info`, which reaches both wrangler-source and bundled `@cloudflare/workers-auth` consumers (since `@cloudflare/*` is external in workers-auth's bundle).

### Tail events

- `tailEventsReplacer` / `tailEventsReviver` (`@cloudflare/workers-utils/tail-events`): JSON replacer/reviver that keep `Date` and `bigint` values intact when tail events are forwarded between local dev sessions. Shared by Miniflare's dev registry proxy and the Vite plugin's proxy worker. Built without the Node banner because both bundle it into Workers.

### Test Helpers

- `runInTempDir()` — Creates temp dir, chdir's into it, stubs HOME/XDG_CONFIG_HOME, cleans up
- `seed(files)` — Writes `Record<string, string>` of path->content into temp dir
- `writeWranglerConfig()` / `readWranglerConfig()` — Mock wrangler config files (TOML, JSON, JSONC)
- `mockConsoleMethods()` — Spies on console, returns normalized output with `.debug`, `.out`, `.info`, `.err`, `.warn`
- `normalizeString()` — Multi-stage pipeline: strips timings, thin spaces, temp dirs, normalizes slashes/cwd/dates/tables/error markers/byte values, and scrubs the OAuth authorize URL's random `state` / `code_challenge` query params to `<OAUTH_STATE>` / `<OAUTH_CODE_CHALLENGE>` (so login-URL snapshots stay deterministic without mocking the URL builder)

## NOTES

- `validation.ts` is the largest single file in the monorepo after generated code — changes here affect all config processing
- Many deprecated fields in `environment.ts` — check `@deprecated` annotations before modifying
- Test helpers imported as `@cloudflare/workers-utils/test-helpers` across packages
