# vitest-plugin

- The pool reads the resolved config path, format, and Worker names from `options.resolvedConfig`. Never re-read the config file from disk.
- The `wrangler` and `config` pool options are mutually exclusive. A `cloudflare.config.ts` is loaded through `@cloudflare/config`, never through Wrangler.
- Durable Object and Workflow self-references use the effective environment Worker name, so that bindings to a base Worker stay external when testing a named environment.
- `types/cloudflare-test.d.ts` is hand-written, not generated. Update it when the `cloudflare:test` module changes.
