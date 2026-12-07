---
"miniflare": minor
---

Remove the `launchBrowser` export in Miniflare 5.

Miniflare still bundles the browser launcher, but `@puppeteer/browsers` is no longer a dependency in the published package manifest. Local Browser Run sessions and quick actions are unchanged.

Use a Browser Run binding if you do not need to choose the Chrome version. Local Browser Run uses the Chrome version pinned by Miniflare and does not offer an equivalent to the removed `browserVersion` option.
