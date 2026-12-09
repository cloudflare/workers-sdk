---
"miniflare": minor
---

Manage local Artifacts repositories through the Local Explorer API

`cf --local` can now create, list, fork, import, and delete local Artifacts repositories, and create, list, and revoke repository tokens. The Local Explorer API implements these routes with the same request and response shapes as the Artifacts REST API.

Repositories share state with `wrangler dev` sessions using the same persistence directory, in either direction. With shared storage, as `cf --local` uses, the `default` namespace is always available and namespaces that already have local state are available without a Worker binding. When a running dev session already serves a namespace for the same persistence directory and dev registry, `cf --local` forwards to that session's explorer so a single process owns the namespace's storage, returns a live Git remote, and publishes to that session's event subscriptions. When no dev session is running, `cf --local` opens local storage directly, advertises the namespace's recorded Git port, and publishes no events. A missing Git installation disables only locally-started unbound namespaces, returning `503` on the Artifacts routes.
