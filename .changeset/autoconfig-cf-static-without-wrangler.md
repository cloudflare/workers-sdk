---
"@cloudflare/autoconfig": minor
---

Set up static sites for cf without Wrangler

On cf, static setup no longer installs Wrangler or writes `wrangler.config.ts`, and detection reports a set-up project's output directory, so cf can build the site itself. A framework autoconfig doesn't list is refused on cf when its npm dependency is found.
