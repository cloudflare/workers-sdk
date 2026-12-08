---
"@cloudflare/workers-shared": patch
---

Enforce the 100 rule limit in `_headers` parsing and report the correct line for blocks with no headers

`parseHeaders` previously accepted 101 rules instead of the documented maximum of 100. It also reported "No headers specified" against the line of the following path (or no line at all for the last block) rather than the line where the empty block starts.
