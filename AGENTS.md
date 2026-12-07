# AGENTS.md

The checks are the source of truth for this repository's conventions. Run `pnpm check` and the affected packages' tests before you finish, and fix what they report. This file covers only what the checks cannot catch.

- Use `pnpm` from the workspace root. `pnpm fix` applies lint and format fixes. Run one package's tests with `pnpm test:ci -F <package>`, or one file with `pnpm -w test:ci -F <package> -- <test-file>`. Do not run E2E tests that need Cloudflare credentials unless the task calls for them.
- Implement development features in Miniflare, or the lowest suitable shared package, so that Wrangler, the Vite plugin, and the Vitest plugin all get the same behavior. Keep those three integrations thin, and state in the change which consumers it affects or leaves unsupported.
- Keep deploy and versions-upload validation aligned (`packages/deploy-helpers/src/deploy/helpers/validate-worker-props.ts`).
- Change generated files through their source or generator, never directly.
- Read `.changeset/README.md` to decide whether a change needs a changeset and how to write one. Not every package change does.
- In tests, prefer fixtures and real files inside `runInTempDir()` to filesystem mocks, and assert on output captured with `mockConsoleMethods()`. Use the Vitest plugin when behavior must run in workerd. Fixtures are user-facing examples: keep them clear and realistic.
- Give exported functions JSDoc. Comments explain why, not what.
- Call the Cloudflare v4 API through the existing request helpers (`fetchResult`, `fetchListResult`, `fetchPagedListResult`) rather than adding a client for a simple request.
- Packages with design constraints the checks cannot express record them in their own `AGENTS.md`. Read it before changing that package.
