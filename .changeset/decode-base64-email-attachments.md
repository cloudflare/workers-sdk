---
"miniflare": patch
---

Store the decoded bytes of base64 email attachments in local development

When a Worker sent an email with a base64 string attachment through the `send_email` binding, the local capture wrote the base64 text to the attachment file and Local Explorer reported its character count as the attachment size. The captured file now contains the decoded bytes and the reported size matches them, the same as for binary attachment content.
