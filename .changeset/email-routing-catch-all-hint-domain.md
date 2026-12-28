---
"wrangler": patch
---

Include the domain in the catch-all follow-up command printed by `wrangler email routing rules list`

The hint printed for the catch-all rule suggested `wrangler email routing rules get catch-all`, which fails because `rules get` needs both a domain and a rule ID. It now prints a command that works when copied as-is, such as `wrangler email routing rules get example.com catch-all`.
