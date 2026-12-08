---
"@cloudflare/containers-shared": patch
"wrangler": patch
---

Fix `wrangler containers images list` being slow or failing on accounts with many images

Each page of the listing made the registry start over from the beginning, so listing got slower with every page, and on accounts with very many image tags it could stop with "Registry catalog pagination repeated a cursor". Wrangler now follows the registry's next-page link as given, so each page continues where the previous one stopped.
