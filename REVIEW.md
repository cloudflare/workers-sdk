# Review Guidelines

This file provides guidance when reviewing PRs in this repository. For general development guidelines, see [AGENTS.md](./AGENTS.md).

## Review Scope (Mandatory)

These rules apply to all AI review feedback, including reviews requested directly in chat, and take precedence over every other review guideline in this file:

- **Your first review of a PR:** Review the full cumulative PR diff, covering the changes across all commits currently in the PR, even if additional commits were pushed after the PR opened but before your first review. Compare the current PR head against its merge base with the target branch. Code or logic unchanged by the PR remains out of scope.
- **Subsequent review after a normal push:** Once you have reviewed the PR and new commits are pushed, review the cumulative diff of all new commits since your previous review. Compare the PR head you last reviewed with the current PR head. Include every new commit in a multi-commit push, and any additional unreviewed pushes. Do not re-review code or logic unchanged by those new commits.
- **Force push or rewritten history (rebase, squash, amend, etc.):** Compare the current PR changes with those you previously reviewed, accounting for rebases and ignoring unrelated target-branch updates. Review only new or meaningfully changed logic; new commit SHAs do not make already reviewed code new.
- Use PR review history to identify the version you last reviewed. Use the PR branch head, not a CI merge commit. If the baseline is unavailable, only report findings you can verify concern new or changed logic.
- Scope applies to changed code or logic, not whole files. Read any surrounding code for context, but do not report on unchanged or previously reviewed logic unless the severe-regression exception below applies.
- **The only exception for out-of-scope code is a demonstrated severe regression caused by the in-scope changes**, such as a critical security exposure, data loss, or a core workflow becoming unusable. Explain the causal link and concrete impact. Existing bugs unaffected by the in-scope changes, speculative interactions, cleanup, style, and minor issues never qualify.
- Apply this scope to all feedback: inline comments, suggestions, review summaries, and top-level comments. Do not move an out-of-scope finding elsewhere or attach it to a changed line to bypass the restriction.

## Code Quality

- Avoid using global variables. Repository maintainers will reject code that introduces global variables.
- When a function needs to return multiple related objects, prefer changing the function signature to return an object with named properties (e.g., `return { wrangler, registry }`) rather than using `Object.defineProperty` to attach additional properties to one of the return values.
- When implementing multiple similar validation checks (like BOM detection in different formats), prefer using data structures like arrays of objects to reduce code duplication. For example, when checking for different byte patterns, use an array of objects with shape `{name: string, buffer: Buffer}` and loop over the array instead of writing separate conditional blocks for each pattern.

## CI Failures

- Test failures in CI are often flakes that can be rerun rather than actual issues requiring code fixes. If a test fails on one OS but passes on another, it is likely a flake and should be rerun at least twice before investigating further.

## Changesets

- Changesets should target users of the tools (e.g. Wrangler users) rather than maintainers. Avoid including implementation details like "moves X from hybridModules to nativeModules" or "removes polyfill implementation" or "adds comprehensive tests". Instead, focus on user-facing impact and benefits.
- Do NOT prefix changeset titles with a "type" (e.g. `fix:`, `feat:`, `chore:`). The changeset title should be a plain description without conventional commit prefixes.

### Semver Classification

- **Minor (new features):** Adding support for new frameworks (even in experimental mode), new commands/flags/options, new API capabilities or exports, behavior changes that add functionality.
- **Patch (bug fixes and improvements):** Fixing bugs where something was not working correctly, dependency updates, internal refactoring without user-facing changes, performance improvements, error message improvements.
- The description text matters less than the actual change. A changeset described as "Support X" is adding a new feature (minor), while "filters out invalid X" is fixing a bug (patch). Analyze what the change actually does for users rather than relying on keywords.

## Version Packages PR Review

Within the review scope above, use a structured two-pass review process when reviewing Version Packages PRs:

1. **Pass 1 - Extract Facts:** For each changeset, identify filename/slug, package(s) affected, declared classification (from front-matter), description, and source PR number.
2. **Pass 2 - Analyze and Compare:** For each changeset, determine recommended classification, rationale, and whether it matches the declared classification.
3. **Pass 3 - Report Only Mismatches:** Only flag changesets where declared does not match recommended. State: "Currently classified as X, should be Y because..."

Use the semver classification guidelines above to determine correct classification.
