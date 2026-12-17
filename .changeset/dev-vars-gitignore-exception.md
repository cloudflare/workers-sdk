---
"@cloudflare/cli-shared-helpers": patch
"@cloudflare/autoconfig": patch
"create-cloudflare": patch
"wrangler": patch
---

Stop the `.gitignore` update from re-ignoring an existing `!.dev.vars.example` exception

Autoconfig (for example `wrangler setup`) and create-cloudflare append `.dev.vars*` to `.gitignore` when it is missing. When the file already had a `!.dev.vars.example` exception, the new rule landed after it, so `.dev.vars.example` was ignored again. A `.dev.vars` line together with a `.dev.vars.*` line now counts as already covering `.dev.vars*`, so nothing is appended for the common `.dev.vars`, `.dev.vars.*`, `!.dev.vars.example` setup. When `.dev.vars*` is still needed in a `.gitignore`, it is now always followed by `!.dev.vars.example`.
