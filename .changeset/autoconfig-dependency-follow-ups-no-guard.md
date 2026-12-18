---
"@cloudflare/autoconfig": patch
---

Stop `cf migrate` adding the "Migration incomplete" error for dependency follow-ups

Follow-ups about installing or upgrading packages (for example when an ancestor package.json was not modified) are still reported as required, but no longer add a TODO and the throwing guard to `cloudflare.config.ts`, which needs no edit for them.
