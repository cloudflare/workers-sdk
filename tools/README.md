# Continuous Integration (CI) tools

Tools for helping with CI

- `deployments/deploy-non-npm-packages()` - Deploy all packages that had updates but are not deployed to npm automatically by the changesets tooling.
  This is used by the changesets.yml GitHub workflow to deploy non-npm packages (e.g. Workers and Pages projects).

- `deployments/ensure-fixtures-are-not-deployable.ts` - Ensures that we don't accidentally create git tags and releases for fixtures by someone inadvertently adding a version to their package.json or making them non-private.
  Used by test-and-check.yml GitHub Action workflows, as part of the `check` npm script.

- `deployments/validate-changesets.ts` - Validate changeset formatting, detect pending releases during preparation and reject unconsumed changesets before publishing.

- `deployments/release-candidate.ts` - Record and verify Version Packages snapshots and coordinate [preparation and publication](../.github/workflows/README.md#prepare-release-prepare-releaseyml).

- `deployments/release-review.ts` and `deployments/release-diff.ts` - Assess a scheduled Version Packages candidate against its original Git tree, current PR and required CI checks. See [the release review policy](../.github/workflows/README.md#review-version-packages-release-reviewyml).

- `deployments/merge-release.ts` - Revalidate a recommended daily candidate, approve that commit and wait for Codeowners before requesting a SHA-bound squash merge. See [automatic merging](../.github/workflows/README.md#automatic-merging) for the opt-in and manual fallback.

- `deployments/validate-pinned-dependencies.ts` - Ensures all non-bundled dependencies of published packages (and all pnpm catalog entries) are pinned to exact versions.
  Used by the test-and-check.yml GitHub Action workflow, as part of the `check` npm script (`pnpm check:pinned-deps`).

- `dependabot/generate-dependabot-pr-changesets.ts` - Generates and commits a changeset for a Dependabot PR.
  Used by the c3-dependabot-versioning-prs.yml and miniflare-dependabot-versioning-prs.yml GitHub Action workflows.

- `e2e/e2eCleanup.ts` - Ensures that any orphaned Pages projects and Workers that were left behind from e2e tests are deleted.

- `e2e/runIndividualE2EFiles.ts` - Used to shard the e2e tests into separately cache-able Turbo runs, which helps with flakey tests.

- `test/check-built-entry-points.ts` - Checks that the built Wrangler, Miniflare, and Vite plugin declarations resolve in a temporary consumer project. Also checks that Wrangler's CLI and experimental config entry points load in Node.
  CI runs the checks after building. Locally, run `pnpm run build --filter=wrangler --filter=miniflare --filter=@cloudflare/vite-plugin`, then `node tools/test/check-built-entry-points.ts <wrangler|vite-plugin-cloudflare|miniflare>` for the package you want to check.

- `test/check-packed-types.ts` - Checks real Wrangler and Miniflare tarballs in separate consumer installs, with TypeScript 5.8.3 and the workspace compiler. Run `pnpm run build --filter=wrangler`, then `pnpm run test:packed-types`.

- `test/run-test-file.ts` - Used by in VS Code configuration to launch a debug session to run a single test file.

- `test-workers/` - Contains worker definitions used by CI tests. Each worker has its own subdirectory with `index.js` and `wrangler.jsonc` files. See `test-workers/README.md` for details.
