---
"wrangler": patch
---

Stop `wrangler dev` retrying failed inspector debug logs in an unbounded loop

When the inspector proxy failed to send a debug log to Wrangler, it reported the failure as another debug log. If those requests kept failing, it retried them without end, using CPU and memory and opening loopback connections until the host could run out of ephemeral ports. A failed debug log is now dropped.
