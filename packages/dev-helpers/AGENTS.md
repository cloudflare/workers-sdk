# Development helpers

Development integrations shared by Wrangler and the Vitest plugin. The package is private and bundled into its consumers.

- Include changesets for the affected consumers when changing user-facing behavior.
- Wrangler configuration compatibility belongs here, so that removing it does not require a breaking change to Miniflare's runtime API.
- Pass loggers explicitly. Never introduce a logger singleton or a context setter: different Vitest pools need independent logging and warning deduplication.
- Configuration normalization and shared asset validation stay in `workers-utils/config`. Deployment transport stays in `deploy-helpers`.
- Keep the Vitest plugin's new-config path free of eager loads of legacy configuration and Pages helpers.
