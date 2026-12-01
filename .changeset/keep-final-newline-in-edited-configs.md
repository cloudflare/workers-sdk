---
"@cloudflare/autoconfig": patch
"create-cloudflare": patch
"wrangler": patch
---

Keep the final newline of config files edited during setup

Setup used to drop the trailing newline from every config file it edited, such as `vite.config.ts`, even when nothing else changed. Edited files now keep their original ending.
