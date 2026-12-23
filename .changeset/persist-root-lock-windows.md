---
"miniflare": patch
---

Wait for the startup lock when Windows reports it as busy

When several Miniflare instances share a persistence directory, an instance that found the startup lock being deleted by another on Windows failed with `EPERM`. It now treats that, and `EACCES` and `EBUSY`, as the lock being held and retries.
