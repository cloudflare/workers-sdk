---
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Speed up asset uploads for large asset directories

Uploads for projects with many thousands of assets now start without a delay that could last minutes.
