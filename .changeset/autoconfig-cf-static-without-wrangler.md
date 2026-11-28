---
"@cloudflare/autoconfig": minor
---

Set up static sites for cf without Wrangler

On cf, static setup no longer installs Wrangler or writes `wrangler.config.ts`, and it writes the deploy script as `cf deploy <directory>`, so cf can build and deploy the site itself. A framework autoconfig doesn't list is refused on cf when its npm dependency is found.
