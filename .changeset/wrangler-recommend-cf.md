---
"wrangler": patch
---

Recommend using `cf`, the Cloudflare CLI

The Wrangler banner recommends `cf` in place of the major-upgrade warning. It explains how `cf` brings Workers development and Cloudflare resource management into one CLI and links to the [Cloudflare CLI docs](https://developers.cloudflare.com/cf/). In coding-agent sessions, Wrangler shows the notice once and describes migration previews and global installs as options that require explicit user approval. Set `WRANGLER_HIDE_BANNER=true` to hide the banner.
