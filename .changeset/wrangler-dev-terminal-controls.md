---
"wrangler": patch
---

Render terminal control characters as visible text in `wrangler dev` logs and runtime errors

Worker output can no longer unintentionally alter the terminal display through control characters. Tabs and line breaks remain readable, and programmatic runtime error events retain their original values.
