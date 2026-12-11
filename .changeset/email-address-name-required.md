---
"miniflare": patch
---

Reject a `send_email` `EmailAddress` without a `name` with a `TypeError`

Calling `send()` on a `send_email` binding with an `EmailAddress` object that has no `name`, such as `{ email: "user@example.com" }`, used to resolve with a `messageId` locally and then drop the email from the Local Explorer. It now rejects with a `TypeError` up front, as production does: `EmailAddress` requires `name`. `message.reply()` reports the same error for a name-less `from` or `replyTo`.

The same check also rejects these with a `TypeError`: an `EmailAddress` without an `email`, a `null` `to`, `cc`, `bcc` or `replyTo`, and an array of addresses in `from` or `replyTo`. Most of these already failed later or were dropped, but a `null` `replyTo` used to be ignored and is now rejected too, matching production.
