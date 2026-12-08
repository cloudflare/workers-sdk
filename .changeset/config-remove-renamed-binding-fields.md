---
"@cloudflare/config": minor
---

Remove the deprecated `name` option from Pipelines bindings and `stream` option from K2 bindings

These options were renamed to `streamId` and `id` in the 1.0 release candidate. Setting either one now fails validation as an unrecognized key, instead of with an error that names its replacement.
