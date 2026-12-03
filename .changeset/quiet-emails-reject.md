---
"miniflare": patch
---

Reject local `send_email` messages that have neither `text` nor `html`

Calling `send()` on a `send_email` binding with a structured message that has no `text` or `html` body now rejects locally, as Email Sending does, instead of resolving with a message ID.
