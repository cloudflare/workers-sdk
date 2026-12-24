---
"@cloudflare/workers-shared": patch
---

Fix rejected `_redirects` lines consuming static/dynamic rule limits

Previously `parseRedirects` incremented its static/dynamic rule counters and switched to dynamic-only classification before validating the destination URL, status code, infinite-loop rule, duplicate path, and proxy-host restriction. A single typo could therefore consume the only dynamic slot, force subsequent static rules to be classified as dynamic, or drop valid rules. Counters and `seen_paths` are now committed only after all validations pass.
