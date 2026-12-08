---
"@cloudflare/autoconfig": minor
---

Point `cf migrate` users to `exports` for bindings to the Worker's own exports

A Wrangler binding to a Durable Object, Workflow or entrypoint of the same Worker migrates to a binding that names the Worker. That binding targets the Worker by name, so in a Preview it reaches the deployed Worker, and it isn't typed against the Worker's exports. `cf migrate` now reports each one, with a comment on the binding, and suggests `exports` from `cloudflare:workers` (or `ctx.exports`) instead. The follow-up doesn't block the migration.

A `previews` Durable Object binding without `script_name` is the exception. In Wrangler, each Preview had its own namespace for it. The migrated binding names the Worker, so Previews would call the deployed Worker's Durable Objects, which run the deployed code and use the deployed data. `cf migrate` now reports this as a required item.
