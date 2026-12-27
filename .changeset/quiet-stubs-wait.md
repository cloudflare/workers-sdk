---
"miniflare": patch
---

Keep proxied stubs alive while an async call that uses them is in flight

An async call through a proxied binding, such as `database.batch([database.prepare("SELECT 1")])`, could be garbage collected on the client before `workerd` had answered it, so Miniflare freed a stub the call still named and the call failed with `AssertionError: false == true`. Miniflare now keeps the call's arguments and target reachable until the call settles.
