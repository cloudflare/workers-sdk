---
"miniflare": patch
---

Use ephemeral local-disk SQLite storage instead of `inMemory` for internal and ephemeral Durable Objects

Miniflare's internal Durable Objects (`ProxyServer`, `QueueBrokerObject`, `BrowserSession`, and the dev-registry proxy) and workers with `dev.unsafeEphemeralDurableObjects` now use workerd's `durableObjectStorage.localDisk` backed by a fresh per-reload temporary directory instead of `durableObjectStorage.inMemory`.

As a result, Durable Objects configured with `unsafeEphemeralDurableObjects` now run on standard SQLite storage (including `ctx.storage.sql`) while still resetting across `setOptions()` reloads and avoiding writes to `resourcePersistencePath`, and Miniflare no longer relies on workerd's `inMemory` Durable Object storage path.
