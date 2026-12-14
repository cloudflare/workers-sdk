---
"wrangler": patch
---

Reject invalid `--sampling-rate` values in `wrangler tail` and `wrangler pages deployment tail` instead of silently ignoring them

A sampling rate of `0`, or a value that isn't a number, was dropped without any message, so the tail received every event. These now fail with the same error as other sampling rates outside the range between 0 and 1.
