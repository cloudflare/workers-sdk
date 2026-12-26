---
"@cloudflare/workers-utils": patch
"wrangler": patch
---

Preserve quoted text when restoring D1 SQL dumps

The shared splitter now removes standalone SQLite dump transaction statements without changing quoted values or comments.
