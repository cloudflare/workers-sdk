---
"@cloudflare/vite-plugin": minor
---

Add the experimental `sharedPreviewStorage` option to share local storage between preview servers

Several `vite preview` servers using the same persisted state, for example when prerendering in parallel, can now share local KV, D1 and R2 data. Durable Objects, Workflows and Cache data are kept per server and discarded when it closes.

```ts
cloudflare({
	experimental: { sharedPreviewStorage: true },
});
```
