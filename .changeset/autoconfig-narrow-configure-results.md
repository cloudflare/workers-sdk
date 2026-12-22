---
"@cloudflare/autoconfig": minor
---

Narrow what `Framework.configure()` returns to the Worker settings that frameworks set

`configure()` now returns `entrypoint`, `compatibilityFlags` and `assets` (`directory`, `binding`, `notFoundHandling` and `htmlHandling`) in place of a whole `workerConfig` and a `buildConfig`. A framework that writes the Worker's config itself returns `createsWorkerConfig`, which replaces `workerConfig: null` and `createsCloudflareConfig`. Setup generates the same config as before.
