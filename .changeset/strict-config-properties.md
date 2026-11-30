---
"@cloudflare/config": patch
---

Report unknown properties passed to `defineConfig`, `defineWorker`, and `defineContainer` as type errors

Previously, misspelled or unsupported properties such as `compatibilityFlag` type-checked without errors, because the helpers infer their parameter type from the value passed in. Properties that the configuration does not declare are now type errors, including in nested objects, `env` and `exports` entries, array elements, and the result of config factories. Fields typed as open records or `unknown`, such as `entrypoint` and `unsafe`, are not restricted. Editors also now show documentation for the fields of `env` and `exports` entries.
