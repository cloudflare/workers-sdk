# `@cloudflare/codemods`

Codemods for upgrading Cloudflare developer projects.

Run a codemod by name:

```sh
npx @cloudflare/codemods vitest:v3-to-v4
```

Available codemods:

- `wrangler-to-cf` - set up a Wrangler project for `cf`, the same way
  `cf migrate` does
- `vitest:v3-to-v4` — migrate `@cloudflare/vitest-pool-workers` configuration from
  Vitest v3 to v4
- `vitest:pool-workers-to-vitest-plugin` — rename `@cloudflare/vitest-pool-workers`
  to `@cloudflare/vitest-plugin` v1

Use `--dry-run` to list changes without writing them, `--cwd <path>` to target
another project, or repeat `--files <glob>` to restrict the files considered.
When the target is inside a Git worktree, the worktree must be clean, except for
`wrangler-to-cf`, which names uncommitted changes in a warning instead. Use
`--force` to bypass this safety check.

To migrate a Wrangler project:

```sh
npx @cloudflare/codemods wrangler-to-cf --cwd ./path/to/project
```

The codemod runs the same setup as `cf migrate` without a terminal: it migrates the Wrangler config to `cloudflare.config.ts`, sets up the project's framework, installs the packages the project needs, and adds the cf scripts its `package.json` is missing, without asking first. The CLI detects a single root `wrangler.json`, `wrangler.jsonc`, or `wrangler.toml`. Pass `--config <path>` to select another file. `--bundler` chooses the bundler when the framework's setup doesn't require one; otherwise the codemod uses Vite when the project declares `@cloudflare/vite-plugin`, and Wrangler when it doesn't. For this codemod, `--files` filters the selected Wrangler config and skips the migration when it does not match.

## Programmatic usage

Codemods can also be run from JavaScript or TypeScript:

```ts
import { runCodemod } from "@cloudflare/codemods";

const { changedFiles } = await runCodemod("vitest:v3-to-v4", {
	cwd: process.cwd(),
	dryRun: false,
});
```

`runCodemod` accepts the same codemod names and aliases as the CLI. Its context also accepts optional `files` and `force` fields corresponding to the CLI flags, and setting `dryRun` lists changed files without writing them. It returns a `CodemodResult` containing `changedFiles` and rejects if the codemod cannot be run. The CLI's clean-worktree check also applies to programmatic runs.

### Migrate Wrangler config to cf

Pass the exact Wrangler config file to `migrateWranglerToCf`:

```ts
import { migrateWranglerToCf } from "@cloudflare/codemods";

const result = await migrateWranglerToCf("./wrangler.jsonc", {
	bundler: "vite",
});
```

The options object and all of its fields are optional. `bundler` works like the CLI flag, `dryRun` reports the changes without making them, and `installDependencies: false` skips installation, like `cf migrate --no-install`. The migration always creates `cloudflare.config.ts`, and creates `wrangler.config.ts` when the project builds with Wrangler and its Wrangler config has Wrangler-specific tooling settings. A project that already has `cloudflare.config.ts` is refused, so an earlier migration is never overwritten. Inspect `result.followUps` when `result.status` is `needs-intervention`.

### Convert Wrangler config in memory

Tools that already hold a parsed Wrangler configuration can convert it without files or a project. Import `convertWranglerConfig` from the `@cloudflare/autoconfig/wrangler-to-cf` entry point, which loads only the converter:

```ts
import { convertWranglerConfig } from "@cloudflare/autoconfig/wrangler-to-cf";

const { base, environments, followUps } = convertWranglerConfig(rawConfig);
```

`base` is the top-level `ConvertedBranch`, and `environments` is a `Map<string, ConvertedBranch>` keyed by Wrangler environment name. Each branch has a `config: OutputObject` and, if the source branch defines `previews`, a `previewConfig: OutputObject`. For example, read the top-level tree from `base.config` or the `staging` tree from `environments.get("staging")?.config`. These trees contain plain values, objects (`kind: "object"`), and calls to `cf/config` helpers (`kind: "call"`, for example `bindings.kv`). `migrateWranglerToCf` renders these trees into `cloudflare.config.ts`.

Pass `{ bundler: "wrangler" }` to convert for the Wrangler bundler. The function reads and writes no files, so it reports no dependency or secret-file follow-ups.
