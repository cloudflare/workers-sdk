---
"wrangler": minor
---

Add `--open` flag to `wrangler dev`

You can now pass `--open` to `wrangler dev` (and `cf-wrangler dev`) to automatically open the local development server URL in your default browser once the Worker has started.

The flag is opt-in and defaults to `false`, preserving existing behavior unless specified. The browser opens once on initial startup — including in non-interactive terminals — and does not open additional tabs on subsequent reloads.
