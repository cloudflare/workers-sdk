---
"miniflare": patch
---

Reject local `send_email` messages with more than 32 attachments

The Email Sending API rejects a structured message with more than 32 attachments, but the local `send_email` binding accepted any number and returned a message ID. `send()` now rejects such messages locally too, so local tests catch them before deploying.
