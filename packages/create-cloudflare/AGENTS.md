# Create Cloudflare (C3)

- Framework E2E tests run as case shards of one test file, selected by `E2E_FRAMEWORK_SHARD`. Preserve coverage across every shard, and keep shard selections in the test's Turbo cache inputs.
- Whole-framework tests keep one retry for transient failures in external registries, generators, and runtime startup. Per-case allowances live in `e2e/tests/frameworks/test-config.ts`. Keep recovered attempts visible in retry reports, and fix their causes before reducing an allowance. `E2E_TEST_RETRIES=0` disables retries for local investigation.
