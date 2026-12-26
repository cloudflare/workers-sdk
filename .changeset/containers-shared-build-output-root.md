---
"@cloudflare/containers-shared": minor
---

Add `outputRoot` option to `buildAndWriteContainerOutput`

`buildAndWriteContainerOutput` now accepts an optional `outputRoot` directory (resolved against `root` when relative) so relative Dockerfile and build context paths continue to resolve against `root` while container Build Output and local image tags target `outputRoot`.
