---
"miniflare": patch
---

Reject local `send_email` messages with more than 50 combined recipients

The local `send_email` binding now rejects a structured message whose `to`, `cc` and `bcc` recipients add up to more than 50, as the Email Sending Workers API does in production. Previously the simulator accepted the message, returned a message ID and captured it in the Local Explorer.
