---
"miniflare": minor
---

Make `launchBrowser` internal to Miniflare so consumers no longer need a separate installation of `@puppeteer/browsers`. Local Browser Run sessions and quick actions still use the bundled implementation. Callers of the removed `launchBrowser` export should use a Browser Run binding instead.
