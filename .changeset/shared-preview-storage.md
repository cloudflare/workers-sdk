---
"@cloudflare/vite-plugin": minor
---

Add the experimental `sharedPreviewStorage` option to share local storage between preview servers

Several `vite preview` servers using the same persisted state, for example when prerendering in parallel, can now share local KV, D1, R2 and other storage. Durable Objects, Workflows and the Cache API don't use the persisted state while this is enabled: each server starts with them empty and discards them when it closes.

```ts
cloudflare({
	experimental: { sharedPreviewStorage: true },
});
```
