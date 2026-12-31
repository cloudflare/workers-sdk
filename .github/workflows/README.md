# GitHub Actions

See below for a summary of this repo's Actions

- _Actions marked with "⚠️" are expected to sometimes fail._

## Security auditing

We use [`zizmor`](https://docs.zizmor.sh/) to audit GitHub Actions workflow definitions and keep CI workflows as safe as possible. When changing files in this directory, run:

```sh
zizmor .github/workflows/*.yml
```

Workflow changes should avoid unsuppressed `zizmor` findings. In particular:

- Pin external actions to immutable commit SHAs, not tags.
- Use `actions/checkout` v6 or newer so persisted credentials are stored under `$RUNNER_TEMP`; set `persist-credentials: false` when a job does not need follow-up authenticated Git operations.
- Pass GitHub expression values into shell steps through `env` instead of expanding `${{ ... }}` directly inside `run` blocks.
- Treat privileged triggers such as `pull_request_target` and `workflow_run` as security-sensitive. If a privileged trigger is required, document the safety model and add a targeted `zizmor` ignore with a reason.

## PR related actions

### Vouch (vouch.yml)

- Triggers
  - A new PR is opened on the Cloudflare repository.
  - Reopening a PR does not trigger the check, so maintainers can reopen one after triage.
- Actions
  - Allows bots, collaborators with write access, and authors listed in [`.github/VOUCHED.td`](../VOUCHED.td).
  - Posts [the Workers SDK response](../vouch-pr-response.md) and closes PRs from unregistered collaborators.
- Safety model
  - Uses `pull_request_target` so the token can comment on and close fork PRs.
  - Checks out the current head of the repository's default branch (`main`) to read the response template, including for PRs targeting older branches. The Vouch action also reads the contributor list from the default branch.
  - Does not check out or execute PR head code. Checkout credentials are not persisted, and token permissions are limited to reading contents and writing PRs.
- Maintaining the list
  - Add or remove GitHub usernames in `.github/VOUCHED.td` through a reviewed PR. Write-access collaborators and bots do not need list entries.

### Tests + Checks (test-and-check.yml)

- Triggers
  - Updates to PRs.
  - PRs in the merge queue.
- Actions
  - Builds all the packages.
  - Runs formatting, linting and type checks.
  - Runs fixture tests, Wrangler unit tests, Miniflare unit tests, and Oxlint + Oxfmt checks.
  - Adds the PR to a GitHub project
  - Makes sure that Wrangler's warning for old Node.js versions works.
- Test scheduling
  - macOS partitions run on paid `macos-latest-xlarge` runners. Standard macOS runners spent 2-4 minutes installing dependencies even with a warm cache. The xlarge runners are arm64 like `macos-latest`, so they share its Chrome and Playwright cache keys.
  - The test matrix lists one row per partition. Each OS starts Vite/Vitest integrations independently of the other packages, fixtures in three package shards, and dev-registry in a dedicated partition. Wrangler and Miniflare use complete Vitest file shards: three on Linux, four on macOS, and seven on Windows. `tools/test/vitest-duration-sequencer.ts` balances those shards by estimated file duration (from `tools/test/vitest-shard-estimates.json`, which keeps separate Windows estimates) instead of Vitest's default even file count. Tools and release source map tests run on Linux. All existing platform coverage is retained, except that the Workflows timer-quota tests skip Windows.
  - Runtime partitions install only Wrangler, Miniflare, and their workspace dependencies through the install action's `filter` input. Each fixture shard installs only its fixtures, workspace projects nested inside them, their workspace dependencies, `fixtures/shared`, and the root tooling.
  - The repository validations (`pnpm check:repo`), type checking (`pnpm check:type`), lint, and formatting run in one job. Type checking is a single `tsrs -b` run over every project that the packages' `check:type` and `type:tests` scripts check, after the build that `check:repo` already does. The packed Wrangler and Miniflare type check (`pnpm test:packed-types`) runs in its own job. The single `Checks` branch-protection gate fails if either job fails.
  - Fixture shards execute whole packages, preserving custom test commands and multi-project suites. New fixtures with a `test:ci` script are assigned automatically. dev-registry starts independently so it cannot queue behind other fixtures. The remaining fixtures are balanced using duration estimates in `tools/test/fixture-shard-estimates.json`. `refresh-shard-estimates.yml` keeps both estimate files current.
  - The single `Tests` branch-protection gate waits for all test partitions and fails if any partition fails, is cancelled, or is skipped. Individual partition checks and Turbo summaries identify the failing workload. When rolling this out, replace the six previous `Tests (OS, suite)` requirements with `Tests` in branch protection.
  - Run the CI fixture groups locally with `pnpm run test:ci:fixtures --group=remaining --shard=1/3` and `pnpm run test:ci:fixtures --group=dev-registry --shard=1/1`. Omitting `--group` includes every fixture, as before. Run a Windows runtime shard with `CI_OS=Windows CI_TEST_SHARD=1/7 pnpm test:ci --filter=wrangler --filter=miniflare`; `CI_OS` selects the Windows duration estimates. On Linux and macOS, omit `CI_OS` and use `/3` and `/4`. The runtime test tasks hash the shard environment variable without changing build cache keys.
- Uncached benchmarks
  - Add `ci:no-turbo-cache` before pushing a commit to disable both local and remote Turbo cache reads and writes, including dependent builds and repository checks. Remove the label afterwards to restore normal caching. Adding or removing the label alone does not start this workflow; reruns retain the label state from the original event.
  - The Chrome binary and Playwright browser caches remain enabled. These do not cache test execution. Every Turbo invocation emits a run summary so cache status and task duration can be verified in the artifacts.
  - A rebase does not force tests to run: Turbo hashes file contents, dependency tasks, configuration, and declared environment inputs. Commit SHAs are passed through without being hashed, so unchanged tasks can reuse results across commits and branches.
- Retry diagnostics
  - Each test partition writes a GitHub job summary and `test-retries.json` in its Turbo artifact. It lists visible successful and exhausted Vitest retries, their test file, retry count, and combined attempt duration. Cached log replays are excluded. Streamed test output is captured independently in `.turbo/ci-logs`, so retry reports still work when Turbo cache writes are disabled. The capture helper preserves the pnpm exit code and releases pipes left open by orphaned processes after command exit, preventing a Windows failure from hanging the job. The default reporter can omit fast successful retries; missing or cancelled logs can also make the report incomplete.
  - The Workflows timer-quota regressions retain all 5,100 real steps, timers, and storage operations. Each attempt uses a fresh instance and verifies 5,100 callback executions, preventing retries from replaying persisted steps. They fetch only terminal log events and assert the completed count. Each attempt logs its progress, phase, time, and errors, keeping an initial failure visible even if a retry passes. They are skipped on Windows, where they took 189-271s against 13-26s elsewhere; Linux and macOS keep the coverage.
  - Interactive container tests wait for HTTP readiness independently of process state, keeping their assertions, 90-second test deadline, and zero whole-test retries. Fixture cleanup waits until its containers are gone, tolerating concurrent removal by Wrangler.
  - The workflow attempt number identifies job-level reruns. Assertion polling (`vi.waitFor`, `expect.poll`) and retries inside custom test commands are separate mechanisms and are not counted by this report. Wrangler's E2E file retry loop runs in `e2e-wrangler.yml`, outside this workflow.
  - Run `node tools/test/report-test-retries.ts` after a local Turbo test run with `--summarize` to inspect retry results.

### Wrangler E2E tests (e2e-wrangler.yml)

- Triggers
  - Updates to PRs on the Cloudflare fork.
  - PRs in the merge queue.
- Actions
  - Runs the E2E tests for Wrangler in eight shards per OS.
  - Reports the full matrix result under the stable `Wrangler E2E` check and names unsuccessful shards in its errors.
  - Cloudflare API credentials are only passed on Version Packages PRs (`changeset-release/main`), in the merge queue, or when the `ci:run-remote-tests` label is applied. Other PRs run the E2E suite without remote tests.

### Wrangler Autoconfig E2E tests (e2e-autoconfig.yml)

- Triggers
  - All PRs, regardless of which files changed.
  - PRs in the merge queue, or a manual workflow dispatch.
- Actions
  - Runs the [framework starter suite](../../packages/wrangler/e2e/README.md#framework-autoconfig) in three shards per pnpm version, without Cloudflare API credentials. npm-only starters run once, alongside the workspace pnpm version.
  - Reports the full matrix result under the stable `Wrangler Starters` check and names unsuccessful shards in its errors.

### Vite Plugin E2E tests (e2e-vite.yml)

- Triggers
  - Updates to PRs on the Cloudflare fork.
  - PRs in the merge queue.
- Actions
  - Runs the E2E tests for the Vite plugin.
  - Cloudflare API credentials are only passed on Version Packages PRs (`changeset-release/main`), in the merge queue, or when the `ci:run-remote-tests` label is applied. Other PRs run the E2E suite without remote tests.

## Deploy Pages Previews (deploy-pages-preview.yml)

- Triggers
  - Updates to PRs that have one of the `preview:...` labels.
- Actions
  - Deploy a preview of the matching Pages project to Cloudflare.

## Create Pull Request Prerelease (prerelease.yml)

- Triggers
  - Updates to PRs from branches in `cloudflare/workers-sdk`.
  - Pushes to `main`.
- Actions
  - Creates an installable pre-release of any package containing `{ "workers-sdk": { "prerelease": true } }` in its `package.json` (e.g. Wrangler and Miniflare).
  - For PRs, adds a comment with links to the pre-releases.

## Housekeeping actions

### Add issues to DevProd project (issues.yml)

- Triggers
  - Updates to issues.
- Actions
  - Add the issue to a GitHub project.

### Triage Issue (triage-issue.yml)

- Triggers
  - A new issue is opened (skips PRs and bot-authored issues).
  - A new comment is created on an issue — re-triages with the latest context. Skips PRs, bot comments, and the triage bot's own report comment (matched by a marker) to avoid re-triage loops.
  - Manual `workflow_dispatch` with an `issue-number` input.
- Actions
  - Runs an OpenCode agent with the `.github/skills/issue-review.md` skill against the pre-fetched issue data (including existing comments) to produce a markdown triage report (`report.md`) and a structured JSON summary (`summary.json`).
  - Uploads the report to the triage dashboard.
  - Posts the report and structured summary as a maintainer-facing comment on the issue and applies the suggested labels (validated against existing repo labels). The comment carries a hidden marker so that re-triage updates the existing comment (via `gh`) rather than posting a duplicate. Comments and labels are attributed to the workers-devprod bot via `GH_ACCESS_TOKEN`.
  - The AI agent itself runs sandboxed (no shell or network access); all GitHub writes happen in workflow steps from the generated files.

### Generate changesets for dependabot PRs (miniflare-dependabot-versioning-prs.yml)

- Triggers
  - Updates to PRs from Dependabot that update Miniflare dependencies.
- Actions
  - Generates changesets for the affected package.

### E2E Project Cleanup (e2e-project-cleanup.yml)

- Triggers
  - Runs every two hours and can be dispatched manually.
- Actions
  - Deletes any Workers and Pages projects that were not properly cleaned up by the E2E tests.
  - The DevProd Status Bot posts to ANT: Alerts when the cleanup job fails, times out, or is cancelled. GitHub Actions can report job timeouts as cancellations, so cancellation alerts do not claim a confirmed timeout.

### Refresh shard estimates (refresh-shard-estimates.yml)

- Triggers
  - Scheduled to run at 06:00 UTC on the 1st and 15th of each month (cron cannot express every two weeks), and manual dispatch.
- Actions
  - Downloads the Turbo logs and run summaries uploaded by the last 40 completed `test-and-check.yml` runs from this repository (not forks) created within the last 14 days, then rebuilds `tools/test/vitest-shard-estimates.json` and `tools/test/fixture-shard-estimates.json` with `tools/test/refresh-shard-estimates.ts`. Runs no tests.
  - Uses each file's or fixture's median duration over the runs that executed it, skipping Turbo cache replays. Wrangler and Miniflare get macOS and Windows tables; fixtures use Windows timings. A table with fewer than three runs keeps its current values, and so does a listed file or fixture that fewer than three runs measured, since Turbo caches fixtures independently. Manual dispatches always refresh from `main`.
  - If the estimates changed, force-pushes `ci/refresh-shard-estimates` and opens or updates a PR with `GH_ACCESS_TOKEN`, so that the PR's own CI run shows the new balance.
  - Run it locally with `node tools/test/refresh-shard-estimates.ts`, signed in to the GitHub CLI. It downloads the artifacts itself, prints the summary, and names its download directory; pass that directory as `--artifacts=<dir>` to rerun without downloading again.

## Main branch actions

### Prepare Release (prepare-release.yml)

1. **Prepare Release** runs daily at 09:17 UTC. You can also run it on `main` in GitHub Actions for a preview or an out-of-cycle release. With no pending releases, nothing is opened or published. Otherwise Changesets creates or refreshes the **Version Packages** PR on `changeset-release/main`. Ordinary merges never move the candidate.
2. Review the cutoff, the generated changes and the link to later changes in the PR description. Release CI (including remote E2E tests) checks out the PR head, not GitHub's simulated merge with a moving base. Use `ci:run-remote-tests` on individual PRs for earlier feedback.
3. Unless [automatic merging](#automatic-merging) is enabled for this daily candidate, have a Wrangler team member approve the current commit and squash merge after CI passes. **Merging is the publish decision.** Closing without merging publishes nothing. For a missing fix or conflict, land the fix on `main` and prepare again. Do not update the branch by hand. A refresh temporarily makes the PR a draft, dismisses stale approvals and requires new CI and review, even at the same cutoff.

For example, prepare A+B, then merge C to `main` during CI. Merging Version Packages publishes A+B; C remains pending for the next preparation. There is no need to freeze `main`.

If yesterday's PR hasn't merged, the next daily run refreshes it in place. Apply `release:hold` to **Version Packages** to keep its current commit across scheduled runs, for example during an incident. Remove the label to resume. Manual preparation is still available and replaces the candidate even on hold. Create the label in the repository before rollout.

### Review Version Packages (release-review.yml)

By default this workflow only makes a **read-only recommendation**, not a required check or an approval. After successful scheduled preparation, open the **Review Version Packages** run summary. Compare its decision and commit with the release manager's decision before enabling automatic merging. A disagreement is a reason to investigate the policy, not to override the release manager.

- The workflow runs trusted `main` code only. It matches the signed candidate and tag to the successful preparation attempt and inspects Git objects without checking out or running candidate code. Manual, held and superseded candidates aren't recommended.
- The conservative policy recognises deleted changesets, a single stable patch or minor bump and matching new changelog entries. Miniflare's date-based minor must match the workerd version at the cutoff. Major releases, prereleases, lockfile or dependency changes, edits to prior release notes and other unexpected files require human judgement.
- It waits up to an hour for required GitHub Actions checks on that head, using the current `main` rules. Only **Check** (the PR description check intentionally skipped on VP) can be skipped. Missing protections, failed or missing tests, conflicts, change requests, a new hold or a moved head stop the recommendation. A failed report does not block manual review or publication.

#### Automatic merging

Automatic merging is **off by default**. Only the first attempt at reviewing the first attempt of a scheduled preparation is eligible. Previews, manual preparations and reruns always need a maintainer. Do not also enable GitHub auto-merge on the PR.

1. After validating the reports, restrict the `release-automation` environment to the `main` branch. Store `RELEASE_APPROVER_TOKEN` there for a dedicated, non-admin Wrangler team member, separate from `workers-devprod` and `ant-approval-bot`. Limit it to this repository, with pull request and contents write access to approve, dismiss its own review and merge. Do not grant a branch protection bypass. Reads use the job's read-only `GITHUB_TOKEN`.
2. Before enabling automation, configure an active rule on `main` to require at least two approving reviews in addition to Codeowners protection. This setting applies to all PRs targeting `main`. The job refuses to approve or merge unless GitHub's live rules enforce both protections at merge time.
3. Set the repository **variable** `AUTOMATIC_RELEASES` to `true`. A separate job joins the release queue after a positive recommendation. It checks the preparation, diff, head and live gates again, waiting up to one minute if GitHub is still computing mergeability. After approving that commit, it waits up to five minutes for the normal Codeowners approval and clean merge status, rechecking CI, reviews and the hold. It requests a squash merge only for the verified SHA. Publication uses the same path as a manual merge.
4. To pause a candidate, add `release:hold` before the final check. The merge API checks the SHA atomically, not labels. To return to manual merging, remove the variable or set it to `false` and cancel any in-flight merge job. Check the PR for an outstanding bot approval after cancellation.

When enabled, review or merge failures alert the release manager. If the workflow fails after approving, it attempts to dismiss its own review on the still-open, unchanged candidate. Inspect the run and PR before continuing manually. If the PR already merged, follow publication recovery instead.

### Publish Version Packages (changesets.yml)

- **Source:** Preparation compares the signed bot commit's parent and tree to the starting snapshot and the locally generated tree. It records `workers-sdk-candidates/<PR>/<head>` as a lightweight tag. On merge we verify the repository, author, PR, head, tag, preparation run and reviews before dispatching `changesets.yml` at that tag. A checkout alone would leave npm provenance pointing at the squash. The dispatched job verifies again before publishing. The workflow filename remains the npm trusted publisher.
- **Ordering:** Preparation and publication share the `changesets-main` queue. A successful run records `workers-sdk-published/<head>` pointing to the corresponding squash commit on `main`. Deployment attempts and Latest comparisons use this main-branch order; package tags and successful deployment records identify the tested source. Historical releases used the same commit for both.
- **Recovery:** If preparation fails, inspect the draft and prepare again. If dispatch or publication fails, check the alert and rerun the failed workflow on its original event. Do not prepare a replacement after merging. An unfinished publication blocks the next release, not ordinary PRs. A completed one is a no-op on rerun.
- **Cutover:** Finish the last old-style publication first. Refresh any existing Version Packages PR before merging it. Keep the candidate and publication tag namespaces restricted to release automation. The release account needs permission to update PRs, dismiss stale reviews and create tags. Keep required CI and Codeowners approval enabled; do not require the release branch to be updated with later commits on `main`.
- **npm environment:** Before merging this workflow, restrict creation of candidate tags to release automation and prevent updates and deletion. Only then add a **tag** rule for `workers-sdk-candidates/*/*` to the `npm-publish` environment, retaining the existing branch rules and npm trusted publisher configuration. Branch rules alone block the tag-scoped job. Verify the environment and provenance on the first manual release.
- Tiered publishing
  - Instead of `changeset publish`, the `changesets/action/publish` sub-action runs `tools/deployments/publish-packages.ts`.
  - The script builds the workspace before attempting to publish. Version PR updates do not invoke the publish script, and `--dry-run` skips the build.
  - Each package is published under a dist-tag derived from its version: stable versions use `latest`, while prereleases use their first prerelease identifier (for example, both `5.0.0-beta` and `5.0.0-beta.1` use `beta`).
  - After publishing all tiers, `rc` versions also receive the `beta` dist-tag, so users installing `@beta` follow the release candidates. This step runs for already published versions too, allowing a failed tag update to be retried without republishing. Matching tags are skipped, and an older release retry will not move `beta` backwards or override a newer `rc`. The versions must propagate before adding the tag, including those in the final tier. A tag update failure stops the release before Git tags are created.
  - The workflow installs npm with support for managing dist-tags through OIDC (npm 11.21.0+ on 11.x, or 12.2.0+). Each package entering `rc` must have **Allow npm dist-tag** enabled for the `changesets.yml` trusted publisher in its npm package settings; permission to publish alone does not grant this access. See [npm's trusted publishing documentation](https://docs.npmjs.com/trusted-publishers/#managing-dist-tags-with-trusted-publishing).
  - Packages pin their workspace siblings at an exact version (`workspace:*` is rewritten to the sibling's version at pack time). If a dependent lands on npm before its dependency has propagated, `npm install` of the dependent fails for the window in between — the release is published but broken.
  - The orchestrator therefore groups packages into dependency tiers (currently three: `miniflare` and friends, then `wrangler`, then `@cloudflare/vite-plugin` / `@cloudflare/vitest-plugin`) and publishes tier by tier. Packages within a tier publish in parallel, bounded by `PUBLISH_CONCURRENCY`.
  - Between tiers it polls the registry until every version just published is resolvable _and_ its tarball is fetchable, then waits a further `PUBLISH_PROPAGATION_MIN_SECONDS` — a successful read only proves the release runner's own CDN edge is up to date. That settle time is unconditional rather than a floor on the total gate duration: other edges can only serve a version once it is retrievable from the origin, and the first successful read is the best available proxy for when that happened. If a version never appears within `PUBLISH_PROPAGATION_TIMEOUT_SECONDS`, the release fails instead of publishing a broken dependent.
  - Only `dependencies`/`peerDependencies`/`optionalDependencies` create ordering. `devDependencies` are excluded: consumers never install them, and including them would create cycles because packages like `wrangler` dev-depend on their own dependents.
  - Packages whose exact version is already on npm are skipped, so re-running a partially failed release picks up only what is still missing. That "is it already published?" check runs once per tier _during_ the release, so its reads are retried (`PUBLISH_READ_RETRY_ATTEMPTS`, with exponential backoff) — otherwise one transient 5xx while checking a later tier would abort a run that had already published earlier tiers. A 404 is not retried, since it legitimately means "not published yet".
  - If any package in a tier fails, later tiers are not attempted and **no git tags are created**, so a re-run retries cleanly. At the end, `changeset git-tag` creates local tags and records them in `CHANGESETS_OUTPUT`. Changesets Action converts those records into `published-packages` for non-npm deployments and GitHub finalization, but does not push tags or create releases itself.
  - For each non-npm package, the deploy step records the attempted commit before invoking `deploy` and records the version only after a successful exit. These bookkeeping refs under `refs/tags/workers-sdk-deployments/` are separate from release tags. A rerun can finalize an already deployed version without redeploying it. An unconfirmed older deployment is skipped once a newer commit has attempted deployment, even if the newer attempt failed: the newer command may already have changed production.
  - A failed deploy or confirmation write fails the workflow and excludes that package from GitHub finalization; other successfully deployed and npm-published packages can still be finalized. If the deployment succeeded but its confirmation was not written, retrying can redeploy it only until a newer commit has attempted deployment.
  - `finalize-github-releases.ts` uses the recorded deployment commit for a previously deployed version and the workflow commit otherwise. It creates a release at that commit (or only a tag if there are no matching release notes). A stable release can become the repository's Latest only if it is not from a superseded deployment and its commit is at or ahead of the current Latest release's tag, or there is no Latest release. It verifies tags for the packages handed to it, not historical tags omitted by Changesets, and surfaces API failures. Finalization is not atomic across packages.
  - Run `node tools/deployments/publish-packages.ts --dry-run` to print the computed tiers without publishing.

### Warm caches (warm-caches.yml)

- Triggers
  - Commits merged to the `main` branch that change `pnpm-lock.yaml`, the install action or this workflow, on the Cloudflare fork.
  - A daily schedule, and manual dispatch.
- Actions
  - Downloads Playwright's Chromium on each OS and saves it on `main`, unless that lockfile's browsers are already cached. Fixture partitions in `test-and-check.yml` restore it with the same key and paths.
- Why
  - PR and merge queue runs can only restore caches saved on their own ref or on `main`, and `test-and-check.yml` never runs on `main`. Without this workflow every new PR downloads Chromium, which took ~9 minutes on macOS.
  - The pnpm store is not cached. Restoring it took longer than downloading the packages on every OS (run 47868810603).

### Rerun Code Owners (rerun-codeowners.yml + rerun-codeowners-privileged.yml)

- Triggers
  - A review is submitted or dismissed on a PR.
- Actions
  - Re-runs the "Run Codeowners Plus" check so it re-evaluates approval status after the review change.
  - Uses the `workflow_run` pattern: the trigger workflow exists solely to fire a `workflow_run` event; the privileged companion workflow (which has full permissions) reads the PR head SHA from `github.event.workflow_run.head_sha` and performs the re-run. This is necessary because `pull_request_review` gives a read-only token for fork PRs and has no `_target` variant.

### Rerun Remote Tests (rerun-remote-tests.yml)

- Triggers
  - The `ci:run-remote-tests` label is added to or removed from a PR.
- Actions
  - `ci:run-remote-tests` re-runs the Wrangler and Vite E2E workflows so they pick up the label change and pass (or withhold) API credentials to the test steps.
  - Uses `pull_request_target` to get a privileged token even for fork PRs (safe because no untrusted code is checked out).
