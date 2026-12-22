---
"wrangler": patch
---

Run the custom build before checking the assets directory when writing Build Output

When a Worker's custom `build.command` created its assets directory, `cf build` (`wrangler build --experimental-cf-build-output`) failed on a clean checkout, because it checked that the directory existed before running the command. Assets-only Workers did not run the command at all. It now runs the custom build first, as `wrangler deploy` does.
