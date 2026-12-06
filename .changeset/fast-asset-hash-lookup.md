---
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Speed up asset uploads for large asset directories

Wrangler no longer rescans the whole asset manifest for every file the upload session asks for, which could add minutes before an upload started when a project had many thousands of assets.
