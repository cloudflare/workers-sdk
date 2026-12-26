---
"@cloudflare/vite-plugin": patch
---

Fix `vite dev` ignoring changes to the Worker after a restart while the Worker throws

With Vite 8.4 and later, saving the Vite or Worker config while the Worker threw an error made the restart fail, and the dev server kept answering with that error after the Worker was repaired. The restart now completes, so the new config applies and the repaired Worker answers requests again.
