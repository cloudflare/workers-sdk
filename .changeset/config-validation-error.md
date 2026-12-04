---
"@cloudflare/config": minor
---

Throw a formatted `ConfigValidationError` from `loadAndParseConfig` and `loadAndParseConfigSettings`

This is a breaking change to the release candidate API. The load functions no longer return a Zod safe-parse result. They return the parsed value with the imported files, as `{ config, dependencies }` or `{ settings, dependencies }`, and throw a `ConfigValidationError` when the config is invalid. Its `message` is ready to show to users, so every tool reports an invalid config the same way without a copy of Zod to format it:

```text
Invalid `cloudflare.config.ts`:
✖ Invalid input: expected string, received number
  → at worker.compatibilityDate
```

The error also has `configPath` and `issues`, the plain list of Zod issues, for structured output. Like `ZodError`'s `issues`, they are not enumerable, so logging the error shows only its message. Detect it with `instanceof ConfigValidationError`. Errors loading the file, such as a missing default export, are thrown as before. `resolveAndParseConfig` and `resolveAndParseConfigSettings`, which validate a value that is already loaded, still return a safe-parse result.
