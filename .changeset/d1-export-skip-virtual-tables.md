---
"wrangler": minor
"miniflare": patch
---

Add `wrangler d1 export --skip-unsupported-virtual-tables` for local and remote D1-format exports. The flag omits unsupported virtual tables, their shadow tables and data, and dependent indexes, triggers, and views. Use this for a partial export, not a complete backup. Without the flag, D1-format exports still fail when they encounter a virtual table.
