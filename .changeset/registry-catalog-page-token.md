---
"@cloudflare/containers-shared": patch
"wrangler": patch
---

Follow the registry's full next-page link when listing Container images

`wrangler containers images list` and `cf containers images list` kept only the `last` parameter of the registry catalog's next-page link and dropped the rest, including `page_token`. Without the token, the Cloudflare-managed registry restarts its scan from the beginning on every page, so listing a large account took time proportional to the square of its page count. The whole query of the next-page link is now forwarded, still only to the configured registry.
