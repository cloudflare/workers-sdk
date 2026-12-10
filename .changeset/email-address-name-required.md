---
"miniflare": patch
---

Reject a `send_email` `EmailAddress` without a `name` with a `TypeError`

Calling `send()` on a `send_email` binding with an `EmailAddress` object that has no `name`, such as `{ email: "user@example.com" }`, used to resolve with a `messageId` locally and then drop the email from the Local Explorer. It now rejects with a `TypeError` up front, since `EmailAddress` requires `name`. `message.reply()` reports the same error for a name-less `from` or `replyTo`.
