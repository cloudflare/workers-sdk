---
"@cloudflare/autoconfig": patch
---

Add the framework's Worker settings to a `cloudflare.config.ts` that `cf migrate` just wrote

Setup kept the migrated file as it was, so it lost the Worker settings that the framework's setup computes and the Wrangler config didn't have, such as the entrypoint of a SolidStart project whose Wrangler config has no `main`. Setup now adds those settings to every environment and preview, and the Wrangler config's own values still win.
