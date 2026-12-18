---
"wrangler": patch
---

Exit with a non-zero code when `wrangler ai finetune create` fails

Previously, a missing folder, missing adapter files, a failed create request or a failed asset upload only logged an error and the command still exited with code 0, so scripts carried on as if it had succeeded. These failures now throw an error. When an upload fails, the error also names the finetune that was already created and its id, so it can be cleaned up or retried.
