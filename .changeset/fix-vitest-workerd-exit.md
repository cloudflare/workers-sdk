---
"@cloudflare/vitest-plugin": patch
"miniflare": patch
---

Report the workerd exit code or signal when the Workers Vitest runner exits unexpectedly. The test pool now handles the subprocess exit directly instead of treating a WebSocket close event as a process status. Miniflare keeps its normal crash restart behavior for other callers.
