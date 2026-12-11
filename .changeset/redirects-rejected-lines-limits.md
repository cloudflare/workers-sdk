---
"@cloudflare/workers-shared": patch
"@cloudflare/vite-plugin": patch
"miniflare": patch
"wrangler": patch
---

Stop rejected `_redirects` lines from counting towards the static and dynamic rule limits in local development

Previously, a `_redirects` line that was rejected (for example for an invalid status code or destination, or as an infinite loop) still used up a static or dynamic rule slot, which could cause later valid rules to be dropped. A rejected dynamic line also made every following static rule count as dynamic. Additionally, a rejected proxy (`200`) rule pointing at another host no longer causes a later valid rule for the same path to be ignored as a duplicate.
