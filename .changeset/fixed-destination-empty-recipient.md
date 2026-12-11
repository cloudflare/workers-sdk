---
"miniflare": patch
---

Send a raw `EmailMessage` with an empty recipient to the configured `destination_address` in local development

Previously, a local `send_email` binding with a fixed `destination_address` rejected a raw `EmailMessage` whose envelope recipient was empty with `email to  not allowed`. As in production, the configured address is now used as the recipient.
