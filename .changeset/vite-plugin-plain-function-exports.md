---
"@cloudflare/vite-plugin": patch
---

Fix `vite dev` updating Miniflare at startup when the Worker entry exports a plain function

The plugin counted every exported function that doesn't extend `WorkerEntrypoint`, `DurableObject` or `WorkflowEntrypoint` as a Durable Object. Its export types then differed from those derived from the config, so it updated Miniflare and restarted the module runners right after starting them. This happened on every `vite dev` for TanStack Start, whose server entry exports `createServerEntry`. Durable Object classes that don't extend `DurableObject` are still supported when the config declares them.
