---
"@cloudflare/workers-utils": patch
---

Treat `EPERM` and `EACCES` as a missing file when loading local environment files

Loading local `.env` and `.dev.vars` candidates no longer fails the command when the process may not stat or read a candidate file, for example in sandboxed environments that deny reads of secret files. Those candidates are now skipped like missing files, matching Vite's `loadEnv` and the existing handling in `autoconfig`, while unexpected file system errors still propagate.
