---
"wrangler": patch
"@cloudflare/deploy-helpers": patch
---

Fail `wrangler check startup` when the Worker's modules fail to evaluate

Previously, `wrangler check startup` reported success and exited 0 for an upload whose modules failed to evaluate (for example, an entry module importing a module missing from the upload), unless the upload also contained bindings that can't be reproduced locally. It now reports the failed module evaluation and exits with a non-zero code, while still writing the CPU profile of the failed startup for debugging.
