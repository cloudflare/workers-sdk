---
"@cloudflare/cli-shared-helpers": patch
---

Fix installing a package with npm when the project already lists it in `devDependencies`

npm keeps such a package in `devDependencies`, but the requested version was written to `dependencies`, which failed when the project had no `dependencies`. The version is now written where npm saved the package.
