---
"@cloudflare/autoconfig": patch
---

Flag Wrangler configs that rely on a framework's deploy redirect when migrating them to cf

When a Wrangler config has no `main` or assets directory and Wrangler finds the Worker through `.wrangler/deploy/config.json`, as framework builds write, migrating it with the Wrangler bundler now adds a TODO and reports that the migration needs intervention. Previously the migration reported success, and `cf build` then failed with "Missing entry-point to Worker script or to assets directory".
