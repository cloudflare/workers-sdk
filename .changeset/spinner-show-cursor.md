---
"@cloudflare/cli-shared-helpers": patch
---

Show the cursor again when a spinner stops without a message

Before, the cursor stayed hidden until the process exited. This hid the cursor in long-running commands such as `wrangler containers ssh`.
