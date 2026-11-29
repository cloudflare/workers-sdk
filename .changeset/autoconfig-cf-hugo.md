---
"@cloudflare/autoconfig": minor
---

Build Hugo sites on cf

On cf, a site with `hugo.toml` is now built with `hugo` and deployed from `public` as a static site, so cf no longer deploys a stale `public` folder. Its deploy script is plain `cf deploy`, which builds before it deploys.
