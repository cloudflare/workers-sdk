---
"wrangler": patch
---

Stop the inspector proxy retrying a failed debug-log request to the ProxyController forever

When `wrangler dev` or `wrangler pages dev` could not reach the ProxyController, the InspectorProxyWorker reported the failure by sending another debug-log request to the same ProxyController. If those requests kept failing, each failure sent the next one, so the proxy worker spun at full CPU and opened loopback connections until the host ran out of ephemeral ports. A failed debug-log request is now dropped instead of reported.
