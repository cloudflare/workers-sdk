---
"wrangler": patch
---

Close the remote bindings session when `getPlatformProxy` fails to start

If `getPlatformProxy` threw after starting a remote bindings session, for example because a binding's options were invalid, the session stayed open and kept Node running. It is now closed before the error is rethrown.
