---
"@cloudflare/autoconfig": minor
---

Set up Solid apps when targeting `cf`, including Solid 2's `fullstack` template

`cf init` used to stop at "cf can't set up SolidJS projects automatically yet" for Solid apps that aren't SolidStart. A Solid app that runs `@solidjs/vite-plugin` start mode with streaming SSR or server functions now runs on the Cloudflare Vite plugin's `ssr` environment. Its Worker entrypoint is `virtual:solid-ssr-handler`, and `nodejs_compat` is enabled so that Solid can read server variables from `process.env`. Other Solid apps are set up as Vite apps.
