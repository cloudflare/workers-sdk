---
"miniflare": minor
---

Add `unsafeMemoryMb` and `unsafeLoaderMemoryMb` options to limit isolate memory

You can now limit how much memory each Worker and each dynamically loaded Worker may use locally, in MiB:

```js
new Miniflare({
	workers: [
		{
			config,
			dev: {
				unsafeMemoryMb: 128,
				unsafeLoaderMemoryMb: 128,
			},
		},
	],
});
```

Both limits cover the JS heap and external memory such as ArrayBuffers and Wasm, and are independent of each other. When a Worker exceeds `unsafeMemoryMb`, `workerd` restarts that Worker's isolate, losing its in-memory state, instead of the whole runtime potentially running out of memory. When a Worker loaded through a Worker Loader binding exceeds `unsafeLoaderMemoryMb`, `workerd` unloads it while the Worker that loaded it keeps running. There is no limit beyond V8's own by default.
