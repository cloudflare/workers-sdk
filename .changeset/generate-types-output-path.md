---
"@cloudflare/config": minor
---

Require `outputPath` in `generateTypes()` and import the config relative to it

`generateTypes()` now takes the path of the generated `.d.ts` file, and `configPath` is the config file's own path. It works out the relative import path from one to the other, so tools no longer need to calculate that path and convert Windows separators themselves.

This is a breaking change to the release candidate API. Callers that passed an import path such as `"../../cloudflare.config.ts"` as `configPath` should pass the config file path and `outputPath` instead:

```ts
generateTypes({
	configPath: "cloudflare.config.ts",
	outputPath: ".cloudflare/types/index.d.ts",
	packageName: "cf/config",
});
```
