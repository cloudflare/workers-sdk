---
"@cloudflare/vite-plugin": patch
---

Surface the original error when a module fails to load with an error that can't be serialized

When a Vite plugin threw while transforming a module imported by a Worker, and the error had a property that can't be serialized as JSON, such as a circular reference, the Worker received `SyntaxError: Unexpected token 'T', "TypeError:"... is not valid JSON` instead of the original error. The plugin now drops the properties that can't be serialized, so the original error reaches the Worker.
