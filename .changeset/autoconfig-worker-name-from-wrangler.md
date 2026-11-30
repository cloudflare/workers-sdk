---
"@cloudflare/autoconfig": patch
---

Use the Wrangler config's Worker name in detected project settings

When a project has a Wrangler config with a `name`, `getDetailsForAutoConfig` now reports that name as the Worker name, which is also what `cf migrate` writes to `cloudflare.config.ts`. Before, the detected settings and the prompt to change them showed the package.json name. The package.json name and then the folder name are still used when the Wrangler config has no name.
