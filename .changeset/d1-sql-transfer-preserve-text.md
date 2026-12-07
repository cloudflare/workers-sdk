---
"miniflare": patch
"@cloudflare/workers-utils": patch
---

Preserve quoted text through D1 SQL imports and exports

Only strip actual transaction statements from SQLite dumps so that transaction keywords inside values survive import. Preserve literal backslash escapes when the same value contains actual line breaks.
