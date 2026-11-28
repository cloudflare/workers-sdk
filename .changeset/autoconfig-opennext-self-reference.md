---
"@cloudflare/autoconfig": patch
"wrangler": patch
---

Keep self-referencing service bindings in sync when autoconfig renames the Worker

When autoconfig sets up a Next.js project with OpenNext, `@opennextjs/cloudflare migrate` names the Worker after `package.json` and adds a `WORKER_SELF_REFERENCE` service binding to it. Autoconfig then writes its own Worker name (for example the one Workers Builds provides) into `wrangler.jsonc`, but left the binding pointing at the old name, so deploys failed with "Service binding 'WORKER_SELF_REFERENCE' references Worker '...' which was not found". Service bindings that referenced the Worker by its previous name now follow the new name.
