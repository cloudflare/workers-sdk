---
"@cloudflare/autoconfig": patch
---

Flag Wrangler configs that rely on a framework's deploy redirect when migrating them to cf

When Wrangler takes a Worker's entry point or assets directory from `.wrangler/deploy/config.json`, as framework builds write, rather than from the Wrangler config itself, migrating that config with the Wrangler bundler now adds a TODO naming the settings to fill in and reports that the migration needs intervention. Previously the migration reported success, and `cf build` then failed with "Missing entry-point to Worker script or to assets directory" or left out what the redirect supplied.
