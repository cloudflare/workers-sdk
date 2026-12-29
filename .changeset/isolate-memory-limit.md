---
"miniflare": minor
---

Add an `unsafeMemoryMb` option to limit the memory of a Worker's isolate

You can now limit how much memory each Worker may use locally, in MiB:

```js
new Miniflare({
	workers: [{ config, dev: { unsafeMemoryMb: 128 } }],
});
```

The limit covers the JS heap and external memory such as ArrayBuffers and Wasm. When a Worker exceeds it, `workerd` restarts that Worker's isolate, losing its in-memory state, instead of the whole runtime potentially running out of memory. There is no limit beyond V8's own by default. Workers loaded through a Worker Loader binding are not covered.
