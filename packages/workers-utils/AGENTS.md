# workers-utils

- New configuration APIs belong only in `@cloudflare/workers-utils/config` (`src/config/public.ts`). Keep that curated barrel separate from the implementation in `src/config/index.ts` to avoid cycles.
- The root configuration exports are deprecated aliases in `src/config/legacy.ts`. Preserve their runtime and type identity.
- `src/config/validation.ts` normalizes all Wrangler configuration. Check `@deprecated` annotations in `environment.ts` before changing a field.
- D1 migration discovery honors `migrations_pattern`. Do not collect every `.sql` file recursively.
- This package has no logger singleton. Helpers take the consumer's logger as a parameter.
- Consumers that fake CI in tests mock this package's `isInteractive()`, `isNonInteractiveOrCI()`, and `isCI()`, not `ci-info`: the bundled `ci-info` is a separate instance that cannot be mocked.
- Keep `source-map-support` external. `getFreshSourceMapSupport()` manipulates its CommonJS module cache.
- `/tail-events` is built without the Node banner, because Miniflare and the Vite plugin bundle it into Workers.
