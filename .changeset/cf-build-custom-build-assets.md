---
"wrangler": patch
---

Run the custom build before checking the assets directory when writing Build Output

When a Worker's custom `build.command` created its assets directory, `cf build` (`wrangler build --experimental-cf-build-output`) failed on a clean checkout, because it checked that the directory existed before running the command. It now runs the custom build first, as `wrangler deploy` does.
