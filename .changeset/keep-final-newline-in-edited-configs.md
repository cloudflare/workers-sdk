---
"@cloudflare/autoconfig": patch
"create-cloudflare": patch
"wrangler": patch
---

Keep the final newline and line endings of config files edited during setup

Setup used to drop the trailing newline from every config file it edited, such as `vite.config.ts`, even when nothing else changed, and rewrote its line endings to the operating system's. Edited files now keep their original ending and line endings.
