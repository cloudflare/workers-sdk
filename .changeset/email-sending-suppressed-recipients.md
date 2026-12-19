---
"wrangler": patch
---

Report suppressed recipients in `wrangler email sending send` and `send-raw`

When Email Service dropped a recipient because it is on the suppression list, Wrangler printed only the delivered, queued and bounced recipients, so the dropped address went unreported, and a send whose every recipient was suppressed printed "Email sent successfully.". Wrangler now warns with the recipients the API returns in `suppressed_recipients`.
