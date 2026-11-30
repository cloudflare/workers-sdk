---
"@cloudflare/autoconfig": patch
---

Use the Wrangler config's Worker name in detected project settings

When a project has a Wrangler config with a `name`, `getDetailsForAutoConfig` now reports that name exactly as written, the same one `cf migrate` writes to `cloudflare.config.ts`, and the prompt to change it accepts it unchanged. Before, the detected settings showed the package.json name. The package.json name and then the folder name are still used when the Wrangler config has no name.
