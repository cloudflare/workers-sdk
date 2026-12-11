---
"@cloudflare/test-server": minor
---

Make `reset()` delete storage without restarting the runtime, and add `restart()`

`reset()` now deletes all local storage in place, in milliseconds instead of hundreds, and keeps the server URL. Workers keep their module-level state, so use the new `restart()` for a fresh runtime, as `reset()` gave before. If `update()` changed the options, `reset()` still restarts to restore them.

This changes the behaviour of an experimental package, so it ships as a minor release.
