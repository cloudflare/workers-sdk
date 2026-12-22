---
"@cloudflare/vite-plugin": patch
---

Fix `vite dev` breaking when a Durable Object or Workflow is added to the config while it runs

If the dev server restarted before the Worker exported the new class, the Workers runtime failed to start, and every request to the Worker returned a 500 error until `vite dev` was started again. The same could happen when the class and its config were added together. Now the dev server keeps running, and calling the Durable Object or running the Workflow before its class exists reports the missing export.

Renaming a Worker in the config while `vite dev` runs now also takes effect when the Worker exports an entrypoint that isn't in the config.
