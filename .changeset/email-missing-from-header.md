---
"miniflare": patch
---

Handle emails without a `From` header instead of crashing

Previously, an email with no `From` header made the local email handler throw a `TypeError` while reading the parsed sender. Inbound emails now log the existing "MAIL FROM doesn't match the From header" warning, and `send_email` bindings reject the message with "From: header does not match mail from".
