---
"wrangler": minor
"miniflare": minor
---

Add a `public` setting to Flagship flags

`wrangler flagship flags create` and `update` accept `--public`, and the setting is preserved when other commands (such as `enable`, `rollout` and `rules update`) rewrite a flag. Local flags stored by Miniflare support the field too.
