# @cloudflare/autoconfig

## 0.23.1

### Patch Changes

- [#17866](https://github.com/cloudflare/workers-sdk/pull/17866) [`acc1aba`](https://github.com/cloudflare/workers-sdk/commit/acc1aba9c1f0515ade1b228ed4c7f6ad8480c539) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-23
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.
- Updated dependencies [[`acc1aba`](https://github.com/cloudflare/workers-sdk/commit/acc1aba9c1f0515ade1b228ed4c7f6ad8480c539), [`7e6f5ca`](https://github.com/cloudflare/workers-sdk/commit/7e6f5caf49254411164d47ff9c5f7c0cb78f3d3c)]:
  - @cloudflare/workers-utils@0.67.2
  - @cloudflare/cli-shared-helpers@0.4.10
  - @cloudflare/config@1.3.2

## 0.23.0

### Minor Changes

- [#17750](https://github.com/cloudflare/workers-sdk/pull/17750) [`dc5cafc`](https://github.com/cloudflare/workers-sdk/commit/dc5cafc86e39f9b23f132e9dab77e1c6d1a33f06) Thanks [@edmundhung](https://github.com/edmundhung)! - Narrow what `Framework.configure()` returns to the Worker settings that frameworks set
  
  `configure()` now returns `entrypoint`, `compatibilityFlags` and `assets` (`directory`, `binding`, `notFoundHandling` and `htmlHandling`) in place of a whole `workerConfig` and a `buildConfig`. A framework that writes the Worker's config itself returns `createsWorkerConfig`, which replaces `workerConfig: null` and `createsCloudflareConfig`. Setup generates the same config as before.

- [#17750](https://github.com/cloudflare/workers-sdk/pull/17750) [`dc5cafc`](https://github.com/cloudflare/workers-sdk/commit/dc5cafc86e39f9b23f132e9dab77e1c6d1a33f06) Thanks [@edmundhung](https://github.com/edmundhung)! - Migrate a project's Wrangler config when setting it up for cf
  
  On cf, setting up a project that has a Wrangler config now migrates it to `cloudflare.config.ts` in the same step. The framework's entry point replaces the Wrangler `main`, and frameworks keep a `main` that is the project's own Worker. The framework's other settings fill in the ones the Wrangler config doesn't set, in each environment and preview too. Nothing is written before setup is confirmed, and a Wrangler project without a framework is migrated without framework setup.
  
  `Framework.configure()` can now return `entrypoint: null` for a Worker without server code, and any `followUps` that the config needs. `migrateWranglerConfig()` takes these settings as `frameworkSettings`.

## 0.22.0

### Minor Changes

- [#17742](https://github.com/cloudflare/workers-sdk/pull/17742) [`dd0b70d`](https://github.com/cloudflare/workers-sdk/commit/dd0b70ddf5c5116996b5fc9e639fcb29863c1200) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Support client-rendered Angular CLI applications in `cf`
  
  Use `ng serve` for development and `ng build` to produce static assets with single-page application routing. Detect the browser output directory from `angular.json` without changing the Angular project or running Wrangler's server setup.

### Patch Changes

- [#17786](https://github.com/cloudflare/workers-sdk/pull/17786) [`3bdbd5a`](https://github.com/cloudflare/workers-sdk/commit/3bdbd5ad0e7918c0761dab8abec2fe9f8687bf3a) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-17
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.
- Updated dependencies [[`3bdbd5a`](https://github.com/cloudflare/workers-sdk/commit/3bdbd5ad0e7918c0761dab8abec2fe9f8687bf3a)]:
  - @cloudflare/workers-utils@0.67.1
  - @cloudflare/cli-shared-helpers@0.4.9
  - @cloudflare/config@1.3.1

## 0.21.1

### Patch Changes

- [#17661](https://github.com/cloudflare/workers-sdk/pull/17661) [`4b4d0a7`](https://github.com/cloudflare/workers-sdk/commit/4b4d0a7a982c1fc38117d27ec887455faee5a4fb) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-14
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17722](https://github.com/cloudflare/workers-sdk/pull/17722) [`11d699e`](https://github.com/cloudflare/workers-sdk/commit/11d699eaec491c69e668bee768968675916a812f) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-16
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.
- Updated dependencies [[`4b4d0a7`](https://github.com/cloudflare/workers-sdk/commit/4b4d0a7a982c1fc38117d27ec887455faee5a4fb), [`11d699e`](https://github.com/cloudflare/workers-sdk/commit/11d699eaec491c69e668bee768968675916a812f), [`001bb80`](https://github.com/cloudflare/workers-sdk/commit/001bb80346cae919ac6925ff865cf93bb2d67ca9)]:
  - @cloudflare/workers-utils@0.67.0
  - @cloudflare/cli-shared-helpers@0.4.8
  - @cloudflare/config@1.3.0

## 0.21.0

### Minor Changes

- [#17651](https://github.com/cloudflare/workers-sdk/pull/17651) [`9b19885`](https://github.com/cloudflare/workers-sdk/commit/9b19885e23f049aebfd2ff70fc4a2d52470d725e) Thanks [@irvinebroque](https://github.com/irvinebroque)! - Enable logs, sampled traces and Issues when autoconfig supplies the observability settings for a new Worker
  
  Assets-only sites and existing Worker configurations keep their settings. Autoconfig also preserves settings written by frameworks. For example, Qwik’s adapter enables only logs.
  
  When autoconfig enables tracing, setup explains in the terminal and in CI logs, including Workers Builds, that tracing samples 5% of requests on average. Sampling is not a spending cap; usage charges may apply.

### Patch Changes

- [#17609](https://github.com/cloudflare/workers-sdk/pull/17609) [`c4d9731`](https://github.com/cloudflare/workers-sdk/commit/c4d973161e142489a24438aa75a10ffb7064667a) Thanks [@edmundhung](https://github.com/edmundhung)! - Set up Astro projects for cf with the stable `astro add cloudflare` instead of the Astro beta
  
  Astro 7.5.1 is the first stable release whose `astro add` writes `cloudflare.config.ts`, so autoconfig first updates projects on an earlier Astro 7 release to Astro 7.5.1 or later.

- [#17668](https://github.com/cloudflare/workers-sdk/pull/17668) [`bcb9edf`](https://github.com/cloudflare/workers-sdk/commit/bcb9edf8ccef015a644135241bdb081408d8f0b8) Thanks [@edmundhung](https://github.com/edmundhung)! - Fix Astro and Qwik setup in pnpm projects that have an `astro` or `qwik` script
  
  Setup ran `pnpm astro add cloudflare`, and pnpm runs a `package.json` script with that name instead of the installed program. A project with a script such as `"astro": "astro dev"` therefore ran that script instead of adding the adapter. Setup now runs the installed `astro` and `qwik` programs directly.

- [#17631](https://github.com/cloudflare/workers-sdk/pull/17631) [`cb6483b`](https://github.com/cloudflare/workers-sdk/commit/cb6483b929a4cd790ab5b7b9513560fb40864da8) Thanks [@hyfdev](https://github.com/hyfdev)! - Warn when a migrated Vite project's deploy script still runs `wrangler deploy`
  
  The migration keeps the script and suggests replacing its final `wrangler deploy` with `cf deploy --prebuilt`, so the build steps still run and the Vite build is deployed.

- [#17697](https://github.com/cloudflare/workers-sdk/pull/17697) [`fceee4c`](https://github.com/cloudflare/workers-sdk/commit/fceee4cdb9a62e7222e631f5210f338bd2d6e676) Thanks [@hyfdev](https://github.com/hyfdev)! - Fix missing routes in Waku 1.0 beta and RC projects set up by Wrangler
  
  From `1.0.0-beta.0` on, Waku's file router expects page keys under `pages/` by default. Setup now writes `import.meta.glob('./pages/**/*.{tsx,ts}')` for those versions and keeps the `{ base: './pages' }` glob for older ones.

- [#17519](https://github.com/cloudflare/workers-sdk/pull/17519) [`74b35d5`](https://github.com/cloudflare/workers-sdk/commit/74b35d59f41f5bccb09046b4720d2fdefab29b09) Thanks [@hyfdev](https://github.com/hyfdev)! - Support Vite+ `lazyPlugins` in Wrangler setup and deploy
  
  Vite+ defers plugin creation with a `lazyPlugins` callback. Wrangler setup and deploy now handle the array that callback returns in the exported Vite config the same way as a plain `plugins` array.
- Updated dependencies [[`c4d9731`](https://github.com/cloudflare/workers-sdk/commit/c4d973161e142489a24438aa75a10ffb7064667a), [`bcb9edf`](https://github.com/cloudflare/workers-sdk/commit/bcb9edf8ccef015a644135241bdb081408d8f0b8)]:
  - @cloudflare/cli-shared-helpers@0.4.7
  - @cloudflare/workers-utils@0.66.0
  - @cloudflare/config@1.2.0

## 0.20.0

### Minor Changes

- [#17491](https://github.com/cloudflare/workers-sdk/pull/17491) [`32ed580`](https://github.com/cloudflare/workers-sdk/commit/32ed5807cbe95f13311b3d40a304e144a13aad51) Thanks [@efalcao](https://github.com/efalcao)! - Support `remote: true` on `federated_credentials` bindings in local development
  
  A `federated_credentials` binding exchanges the Worker's OIDC token, and there's no local signer, so the binding wasn't available in `wrangler dev`, and `remote: true` was a configuration error. With `remote: true`, the binding's requests now go to a remote dev session of the deployed Worker, which gets real credentials from the provider:
  
  ```jsonc
  "federated_credentials": [
  	{
  		"binding": "ORDERS_AWS",
  		"provider": "aws",
  		"role_arn": "arn:aws:iam::123456789012:role/orders-worker-dev",
  		"region": "eu-west-1",
  		"remote": true
  	}
  ]
  ```
  
  or in `cloudflare.config.ts`, where the Vite and Vitest plugins use it too:
  
  ```ts
  env: {
  	ORDERS_AWS: bindings.federatedCredential({
  		provider: "aws",
  		roleArn: "arn:aws:iam::123456789012:role/orders-worker-dev",
  		region: "eu-west-1",
  		dev: { remote: true },
  	}),
  }
  ```
  
  Migrating a Wrangler configuration to `cloudflare.config.ts` keeps the setting, and `remote` isn't uploaded on deploy.
  
  The token that the binding exchanges has the subject `worker:<script tag>:dev`, never the deployed Worker's `worker:<script tag>`. A trust policy that matches `worker:<script tag>` exactly refuses it, so use a role, service account or federation rule that trusts the dev subject. The Worker must already be deployed: the session names it by its script tag.

- [#17491](https://github.com/cloudflare/workers-sdk/pull/17491) [`32ed580`](https://github.com/cloudflare/workers-sdk/commit/32ed5807cbe95f13311b3d40a304e144a13aad51) Thanks [@efalcao](https://github.com/efalcao)! - Support `remote: true` on `oidc_tokens` bindings in local development
  
  There's no local OIDC token signer, so an `oidc_tokens` binding wasn't available in `wrangler dev`, and `remote: true` was a configuration error. With `remote: true`, `getToken()` now goes to a remote dev session of the deployed Worker, which signs real tokens:
  
  ```jsonc
  "oidc_tokens": [{ "binding": "AWS_TOKEN", "audience": "sts.amazonaws.com", "remote": true }]
  ```
  
  or in `cloudflare.config.ts`, where the Vite and Vitest plugins use it too:
  
  ```ts
  env: {
  	AWS_TOKEN: bindings.oidcToken({
  		audience: "sts.amazonaws.com",
  		dev: { remote: true },
  	}),
  }
  ```
  
  Migrating a Wrangler configuration to `cloudflare.config.ts` keeps the setting.
  
  The tokens' subject is `worker:<script tag>:dev`, never the deployed Worker's `worker:<script tag>`. A trust policy that matches `worker:<script tag>` exactly refuses them, so add the dev subject to a role you use for development. The Worker must already be deployed: the session names it by its script tag.

- [#17577](https://github.com/cloudflare/workers-sdk/pull/17577) [`4bdaacb`](https://github.com/cloudflare/workers-sdk/commit/4bdaacb4b8dd9ed85df1b3b2ff3653758be82178) Thanks [@kvatz](https://github.com/kvatz)! - Add an optional `scope` field to rate limit bindings
  
  Rate limit bindings now accept `scope: "global"`. By default each Cloudflare location counts requests on its own. A global binding counts requests across every location, so the limit applies to the namespace as a whole. Global scope is only available to accounts that have been given access; for other accounts, the deploy fails with an API error.
  
  In a Cloudflare config (`cloudflare.config.ts`):
  
  ```ts
  import { bindings, defineConfig } from "cf/config";
  
  export default defineConfig({
  	worker: {
  		// ...
  		env: {
  			MY_RATE_LIMITER: bindings.rateLimit({
  				namespace: "1001",
  				simple: { limit: 100, period: 60 },
  				scope: "global",
  			}),
  		},
  	},
  });
  ```
  
  Or in a Wrangler config (`wrangler.jsonc`):
  
  ```jsonc
  {
  	"ratelimits": [
  		{
  			"name": "MY_RATE_LIMITER",
  			"namespace_id": "1001",
  			"simple": { "limit": 100, "period": 60 },
  			"scope": "global",
  		},
  	],
  }
  ```
  
  `scope` must be `"global"` when set. Leaving it out keeps per-location counting and sends nothing to the API, so existing bindings deploy unchanged. Worker Previews deployments send the scope in the same way. Local development ignores the field and counts requests in one process.

### Patch Changes

- [#17647](https://github.com/cloudflare/workers-sdk/pull/17647) [`7af6e5e`](https://github.com/cloudflare/workers-sdk/commit/7af6e5ea983780f81a38a50ad36a66aa16fba428) Thanks [@hyfdev](https://github.com/hyfdev)! - Keep the detected framework when a pnpm project lists its root as a workspace package
  
  When `pnpm-workspace.yaml` lists the project root itself (`packages: ['.']`), as TanStack Start apps created with pnpm do, `cf` now uses the detected framework's commands instead of falling back to plain Vite.

- [#17652](https://github.com/cloudflare/workers-sdk/pull/17652) [`4e55a3e`](https://github.com/cloudflare/workers-sdk/commit/4e55a3ee9a3910f89a6c4adda95de68976cbf59e) Thanks [@workers-devprod](https://github.com/workers-devprod)! - Fix framework detection for an application at the root of a workspace
  
  When a workspace root is also one of its workspace packages, `wrangler setup`, `wrangler deploy` and `cf build` now only consider the root application's frameworks. Before, frameworks found in the other workspace packages were also considered, which in CI could fail with "multiple frameworks were found".

- [#17558](https://github.com/cloudflare/workers-sdk/pull/17558) [`1b0449f`](https://github.com/cloudflare/workers-sdk/commit/1b0449fc169fd894aa01eebba9543ea26720ffeb) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-09
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17633](https://github.com/cloudflare/workers-sdk/pull/17633) [`82b7299`](https://github.com/cloudflare/workers-sdk/commit/82b7299dcbd1f3c7df611b7942919365d010609e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-10
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17630](https://github.com/cloudflare/workers-sdk/pull/17630) [`4605255`](https://github.com/cloudflare/workers-sdk/commit/4605255d7b070b250936f9be5ac6af46ef563336) Thanks [@hyfdev](https://github.com/hyfdev)! - Support Vite configs exported through a top-level `const`
  
  When `export default config` refers to a top-level `const config = defineConfig(...)` that nothing else in the file uses, the Vite config rewrite now updates that `defineConfig()` call instead of failing.
  
  This fixes `wrangler setup` and `cf migrate` for Vite projects written this way.

- [#17646](https://github.com/cloudflare/workers-sdk/pull/17646) [`be462b0`](https://github.com/cloudflare/workers-sdk/commit/be462b04dc60a3e598e1c81161d7e0afe2a1de3d) Thanks [@dario-piotrowicz](https://github.com/dario-piotrowicz)! - Fix SvelteKit setup with the latest Cloudflare adapter
  
  Generate SvelteKit projects with the `cf` CLI and the latest Cloudflare adapter in C3, including experimental mode. Use the project's Cloudflare configuration to select its CLI, matching other frameworks that already generate `cf` projects.
  
  Keep direct `wrangler setup` compatible with SvelteKit 2 and 3 by using the current Svelte CLI options and installing the appropriate Wrangler-compatible adapter major.
- Updated dependencies [[`a21ab10`](https://github.com/cloudflare/workers-sdk/commit/a21ab10a8d3d64c2df48b01b91d052769e0191a2), [`1cbe847`](https://github.com/cloudflare/workers-sdk/commit/1cbe8475d29f83c91099b04ff8fafa5cfa5aa5b8), [`1b0449f`](https://github.com/cloudflare/workers-sdk/commit/1b0449fc169fd894aa01eebba9543ea26720ffeb), [`82b7299`](https://github.com/cloudflare/workers-sdk/commit/82b7299dcbd1f3c7df611b7942919365d010609e), [`32ed580`](https://github.com/cloudflare/workers-sdk/commit/32ed5807cbe95f13311b3d40a304e144a13aad51), [`32ed580`](https://github.com/cloudflare/workers-sdk/commit/32ed5807cbe95f13311b3d40a304e144a13aad51), [`4bdaacb`](https://github.com/cloudflare/workers-sdk/commit/4bdaacb4b8dd9ed85df1b3b2ff3653758be82178), [`6a72be1`](https://github.com/cloudflare/workers-sdk/commit/6a72be19f9b32850d88b8243188d0e5379500012)]:
  - @cloudflare/workers-utils@0.65.0
  - @cloudflare/config@1.2.0
  - @cloudflare/cli-shared-helpers@0.4.6

## 0.19.1

### Patch Changes

- Updated dependencies [[`26dd075`](https://github.com/cloudflare/workers-sdk/commit/26dd0757009600601694c8ab999c5ce9f15a8e6a)]:
  - @cloudflare/config@1.1.1

## 0.19.0

### Minor Changes

- [#17415](https://github.com/cloudflare/workers-sdk/pull/17415) [`5a5662a`](https://github.com/cloudflare/workers-sdk/commit/5a5662ada4f6d7c169aa2e0cee6bded00e604ef5) Thanks [@edevil](https://github.com/edevil)! - Add the `federated_credentials` binding
  
  A federated credential binding exchanges the Worker's OIDC identity for short-lived credentials with a cloud or AI provider, and signs or authenticates the Worker's requests to that provider. No long-lived keys are stored as secrets. Each binding names a `provider` (`aws`, `gcp`, `anthropic` or `openai`) and that provider's fields. In `cloudflare.config.ts`, with `bindings` from `cf/config`:
  
  ```ts
  env: {
  	ORDERS_AWS: bindings.federatedCredential({
  		provider: "aws",
  		roleArn: "arn:aws:iam::123456789012:role/orders-worker",
  		region: "eu-west-1",
  	}),
  },
  ```
  
  Or in a Wrangler config:
  
  ```jsonc
  "federated_credentials": [
  	{
  		"binding": "ORDERS_AWS",
  		"provider": "aws",
  		"role_arn": "arn:aws:iam::123456789012:role/orders-worker",
  		"region": "eu-west-1"
  	}
  ]
  ```
  
  `env.ORDERS_AWS.fetch(request)` sends the request with credentials for the role. Wrangler validates each provider's fields, uploads the binding, generates its type (`AwsCredentialBinding`, `GcpCredentialBinding`, `AnthropicCredentialBinding` or `OpenAiCredentialBinding`), and prints it in the bindings table. `audience` is optional and defaults to the provider's standard audience. A `gcp` entry with `target_url` and `service_account` calls that private Cloud Run service with the service account's ID token instead, and sends only to it. In `cloudflare.config.ts`, the binding's runtime type follows `provider`, and the `wrangler-to-cf` codemod converts `federated_credentials` entries. The binding isn't available in local or remote development yet. Accounts must be enabled for the binding before they can deploy it.

### Patch Changes

- [#17510](https://github.com/cloudflare/workers-sdk/pull/17510) [`6e3a7dc`](https://github.com/cloudflare/workers-sdk/commit/6e3a7dcbf2afc5423def3080cca064da3a8b6d68) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-08
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17497](https://github.com/cloudflare/workers-sdk/pull/17497) [`39ae21d`](https://github.com/cloudflare/workers-sdk/commit/39ae21db18d9a26cc342c5e48d4f174cffe402bf) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Recommend `cf deploy` flags for a Wrangler Durable Object code update strategy
  
  `cloudflare.config.ts` can't express `durable_objects.code_update_strategy`, so migrating a Wrangler config still reports it for manual follow-up. The follow-up now gives the `cf deploy` command that keeps the strategy, for example `cf deploy --durable-objects-code-update-mode deferred --durable-objects-code-update-max-delay 30`, and adds `--mode <name>` for a strategy set in a Wrangler environment.
- Updated dependencies [[`6e3a7dc`](https://github.com/cloudflare/workers-sdk/commit/6e3a7dcbf2afc5423def3080cca064da3a8b6d68), [`5a5662a`](https://github.com/cloudflare/workers-sdk/commit/5a5662ada4f6d7c169aa2e0cee6bded00e604ef5), [`4f21146`](https://github.com/cloudflare/workers-sdk/commit/4f21146bb1ba4c1c52bb64e143e35e8beab04f3f)]:
  - @cloudflare/workers-utils@0.64.0
  - @cloudflare/cli-shared-helpers@0.4.5
  - @cloudflare/config@1.1.0

## 0.18.0

### Minor Changes

- [#17455](https://github.com/cloudflare/workers-sdk/pull/17455) [`85a5a49`](https://github.com/cloudflare/workers-sdk/commit/85a5a4999a2f57cc77cd240af88dc3689727296e) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Point `cf migrate` users to `exports` for bindings to the Worker's own exports

  A Wrangler binding to a Durable Object, Workflow or entrypoint of the same Worker migrates to a binding that names the Worker. That binding targets the Worker by name, so in a Preview it reaches the deployed Worker, and it isn't typed against the Worker's exports. `cf migrate` now reports each one, with a comment on the binding, and suggests `exports` from `cloudflare:workers` (or `ctx.exports`) instead. The follow-up doesn't block the migration.

  A `previews` Durable Object binding without `script_name` is the exception. In Wrangler, each Preview had its own namespace for it. The migrated binding names the Worker, so Previews would call the deployed Worker's Durable Objects, which run the deployed code and use the deployed data. `cf migrate` now reports this as a required item.

- [#17394](https://github.com/cloudflare/workers-sdk/pull/17394) [`d45921e`](https://github.com/cloudflare/workers-sdk/commit/d45921eaec0e2c2723422f5d796d6f981483ecc5) Thanks [@WalshyDev](https://github.com/WalshyDev)! - Add the `otlp` binding

  An OTLP binding sends OpenTelemetry traces from a Worker to Observability without an API token or endpoint. Configure it in your Wrangler config:

  ```jsonc
  "otlp": { "binding": "OTLP" }
  ```

  or in `cloudflare.config.ts`:

  ```ts
  import { bindings, defineConfig } from "cf/config";

  export default defineConfig({
    worker: {
      // ...
      env: { OTLP: bindings.otlp() },
    },
  });
  ```

  `env.OTLP.ingest(payload, options?)` takes an OTLP traces export request as protobuf bytes, OTLP/JSON text or an OTLP/JSON object, and returns the same empty-body status as OTLP/HTTP `POST /v1/traces`. There is no local simulator, so set `"remote": true` (`dev: { remote: true }` in `cloudflare.config.ts`) to send traces to Observability during local development.

### Patch Changes

- [#17463](https://github.com/cloudflare/workers-sdk/pull/17463) [`af3353f`](https://github.com/cloudflare/workers-sdk/commit/af3353ff08733dac87d3e3d97f8452774f7fddd8) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Require a stable Vite plugin v2 release for `cf` projects

  `cf dev`, `cf build`, `cf deploy` and `cf previews deploy` now report an installed 2.0.0 release candidate or beta of `@cloudflare/vite-plugin` as incompatible, and suggest installing `@cloudflare/vite-plugin@^2.0.0`. Previously they accepted 2.0.0-beta.v.13 and later.

- [#17463](https://github.com/cloudflare/workers-sdk/pull/17463) [`af3353f`](https://github.com/cloudflare/workers-sdk/commit/af3353ff08733dac87d3e3d97f8452774f7fddd8) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Install the stable Vite plugin v2 when setting up or migrating a project for `cf`

  Automatic configuration and the Wrangler-to-`cf` migration now install `@cloudflare/vite-plugin@^2.0.0` instead of `^2.0.0-rc.0`. The migration now treats an installed 2.0.0 release candidate as outdated and upgrades it to a stable release.

- [#17463](https://github.com/cloudflare/workers-sdk/pull/17463) [`af3353f`](https://github.com/cloudflare/workers-sdk/commit/af3353ff08733dac87d3e3d97f8452774f7fddd8) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Install Vite plugin v1 when configuring a project for Wrangler

  Vite plugin v2 doesn't load Wrangler configuration files, so automatic configuration now installs `@cloudflare/vite-plugin@^1.72.1` instead of the latest release when it sets up a project for Wrangler. This keeps those projects working once v2 becomes the latest release. Projects set up for `cf` still install v2.

- [#17450](https://github.com/cloudflare/workers-sdk/pull/17450) [`bf8dcea`](https://github.com/cloudflare/workers-sdk/commit/bf8dceaef3712387599766a8d40fbfbde71b4755) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-07

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17462](https://github.com/cloudflare/workers-sdk/pull/17462) [`030585d`](https://github.com/cloudflare/workers-sdk/commit/030585daae8761a5ce567e1be77d6aec06411317) Thanks [@dario-piotrowicz](https://github.com/dario-piotrowicz)! - Fix production builds in newly configured Qwik Workers projects

  Use `@cloudflare/workers-types` v4 in the C3 Workers template and Qwik autoconfiguration, matching the adapter's dependency range. This prevents Workers types v5 from breaking the TypeScript 5.4 compiler provided by Qwik's starter, including projects created with C3's experimental setup flow.

- [#17350](https://github.com/cloudflare/workers-sdk/pull/17350) [`61ffeea`](https://github.com/cloudflare/workers-sdk/commit/61ffeeaecf19fc66284b01d3966aa16b1986fd40) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Fix TypeScript declaration resolution for package exports

  Conditional exports are order-sensitive. Putting `types` first lets TypeScript select the declaration entry before another condition matches. The `@cloudflare/workers-utils` root export keeps separate declarations for browser and Node consumers without changing either runtime entry point.

- Updated dependencies [[`ed127d7`](https://github.com/cloudflare/workers-sdk/commit/ed127d78a4d22c11b066b7f71588f8dc5def5e89), [`af3353f`](https://github.com/cloudflare/workers-sdk/commit/af3353ff08733dac87d3e3d97f8452774f7fddd8), [`af3353f`](https://github.com/cloudflare/workers-sdk/commit/af3353ff08733dac87d3e3d97f8452774f7fddd8), [`bf8dcea`](https://github.com/cloudflare/workers-sdk/commit/bf8dceaef3712387599766a8d40fbfbde71b4755), [`61ffeea`](https://github.com/cloudflare/workers-sdk/commit/61ffeeaecf19fc66284b01d3966aa16b1986fd40), [`d80ceb5`](https://github.com/cloudflare/workers-sdk/commit/d80ceb572fc9528beb59e5f1bc30b071bedd2998), [`6785e9e`](https://github.com/cloudflare/workers-sdk/commit/6785e9e8f2f65c966e296e88ed7f268f73f71ed2), [`d45921e`](https://github.com/cloudflare/workers-sdk/commit/d45921eaec0e2c2723422f5d796d6f981483ecc5), [`96ed5b3`](https://github.com/cloudflare/workers-sdk/commit/96ed5b3f959987b86b9b4913e1e50184617b0710)]:
  - @cloudflare/config@1.0.0
  - @cloudflare/workers-utils@0.63.0
  - @cloudflare/cli-shared-helpers@0.4.4

## 0.17.0

### Minor Changes

- [#17281](https://github.com/cloudflare/workers-sdk/pull/17281) [`8ee591d`](https://github.com/cloudflare/workers-sdk/commit/8ee591d76c6babde370ee70527dda50f7bf3f83a) Thanks [@edmundhung](https://github.com/edmundhung)! - Deploy static Astro sites on cf without the Cloudflare adapter

  On cf, an Astro site whose config sets `output: "static"` and no adapter is now built with `astro build` and deployed as a static site from `dist`, or the `outDir` its config sets, instead of having the Cloudflare adapter added. Such a site needs no Worker, and its Astro config is left unchanged. A config that cf can't read without running it, such as one built with `mergeConfig`, keeps the adapter setup.

- [#16892](https://github.com/cloudflare/workers-sdk/pull/16892) [`08a05ac`](https://github.com/cloudflare/workers-sdk/commit/08a05ac52c85244dbb5c5cf12bc057355bf6e63a) Thanks [@edmundhung](https://github.com/edmundhung)! - Support Nuxt with the `cf` CLI

  Autoconfig now sets up Nuxt projects for `cf` with Nuxt's Vite server builder and the Cloudflare Vite plugin. That builder is experimental and doesn't support Nuxt's server routes, middleware or plugins, so autoconfig stops with an error when a project has any of the `server/api/`, `server/routes/`, `server/middleware/` or `server/plugins/` folders.

### Patch Changes

- [#17344](https://github.com/cloudflare/workers-sdk/pull/17344) [`a23df62`](https://github.com/cloudflare/workers-sdk/commit/a23df6252a7866317f569b746f9de1fa2fcbddd4) Thanks [@edmundhung](https://github.com/edmundhung)! - Explain that Python and Rust Workers can't be set up automatically yet

  Automatic setup now recognises a project whose `Cargo.toml` depends on the `worker` crate, or whose `pyproject.toml` depends on `workers-py`, and refuses it with a pointer to Wrangler or pywrangler. Previously, these projects got "Could not detect a directory containing static files", or were set up as a static site when they had an `index.html` folder.

- [#16892](https://github.com/cloudflare/workers-sdk/pull/16892) [`08a05ac`](https://github.com/cloudflare/workers-sdk/commit/08a05ac52c85244dbb5c5cf12bc057355bf6e63a) Thanks [@edmundhung](https://github.com/edmundhung)! - Keep existing framework settings when autoconfig merges into a value set from a variable or a function call

  Autoconfig used to replace such a value, dropping its settings. It now spreads it instead, so `vite: viteConfig` becomes `vite: { ...viteConfig, plugins: [...(viteConfig?.plugins ?? []), cloudflare()] }`.

- [#17377](https://github.com/cloudflare/workers-sdk/pull/17377) [`ce261ba`](https://github.com/cloudflare/workers-sdk/commit/ce261ba7aa4a615e92368d780ef5dc9f021d6a6e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-02

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17410](https://github.com/cloudflare/workers-sdk/pull/17410) [`cf49002`](https://github.com/cloudflare/workers-sdk/commit/cf49002afb4439475cdc864f589e5a9cddfd3aa1) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-03

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17379](https://github.com/cloudflare/workers-sdk/pull/17379) [`80c2c01`](https://github.com/cloudflare/workers-sdk/commit/80c2c019a14e2e1faed8bc2b51203babf4f64b73) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Detect standard OpenNext projects before attempting cf setup

  The OpenNext template uses `next build` in `package.json` and points Wrangler at `.open-next/worker.js`. Autoconfig now recognizes that combination when the OpenNext dependency is declared, so cf can direct users to migrate to Vinext before writing configuration files. Supported static exports and the Wrangler target are unchanged.

- Updated dependencies [[`13ea184`](https://github.com/cloudflare/workers-sdk/commit/13ea184589d4138f33e1d64fc0843ce84f2cfeec), [`ce261ba`](https://github.com/cloudflare/workers-sdk/commit/ce261ba7aa4a615e92368d780ef5dc9f021d6a6e), [`cf49002`](https://github.com/cloudflare/workers-sdk/commit/cf49002afb4439475cdc864f589e5a9cddfd3aa1), [`b6987df`](https://github.com/cloudflare/workers-sdk/commit/b6987dfeec47edfc7c730760888ff87eb16a7c61), [`ce6552d`](https://github.com/cloudflare/workers-sdk/commit/ce6552d5b710806745f8cf7b93d21d2b91773088)]:
  - @cloudflare/config@1.0.0-rc.8
  - @cloudflare/workers-utils@0.62.0
  - @cloudflare/cli-shared-helpers@0.4.3

## 0.16.0

### Minor Changes

- [#17314](https://github.com/cloudflare/workers-sdk/pull/17314) [`b5d6e21`](https://github.com/cloudflare/workers-sdk/commit/b5d6e219cdaa432b93f194d09e66965b59b7f7f7) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Remove the experimental `cf:build` script override

  Autoconfig no longer selects `cf:build` for Next.js projects. OpenNext applications that want to use `cf` should migrate to vinext. Wrangler's OpenNext support and the existing Next.js static export path are unchanged.

- [#16054](https://github.com/cloudflare/workers-sdk/pull/16054) [`c99d3ee`](https://github.com/cloudflare/workers-sdk/commit/c99d3ee1a4a2bd39baafeedcbc177acb5bcb6355) Thanks [@minwookshin](https://github.com/minwookshin)! - Pre-approve esbuild and workerd builds when autoconfig installs dependencies with pnpm

  Autoconfig updates the nearest pnpm workspace after setup confirmation, before installation. Existing build decisions remain unchanged, and dry runs do not write build approvals.

### Patch Changes

- [#17298](https://github.com/cloudflare/workers-sdk/pull/17298) [`dbcb8c2`](https://github.com/cloudflare/workers-sdk/commit/dbcb8c28d9e6d0aaff7f8a182086845aa88e11bd) Thanks [@edmundhung](https://github.com/edmundhung)! - Stop listing an existing `cloudflare.config.ts` as a file to create in the setup summary

  On cf, the summary said it would create `cloudflare.config.ts` and showed generated defaults, even when the project already had one, such as one written by `cf migrate`. Setup keeps that file, so the summary no longer lists it.

- [#17334](https://github.com/cloudflare/workers-sdk/pull/17334) [`265616b`](https://github.com/cloudflare/workers-sdk/commit/265616b3d5df034f0ee53faa7a8cb6279e349f6e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-01

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17305](https://github.com/cloudflare/workers-sdk/pull/17305) [`222f836`](https://github.com/cloudflare/workers-sdk/commit/222f8368ccaff74dcc6e830def7a7c33f04748f8) Thanks [@edmundhung](https://github.com/edmundhung)! - Keep the final newline and line-ending style of config files edited during setup

  Setup used to drop the trailing newline from every config file it edited, such as `vite.config.ts`, even when nothing else changed, and rewrote its line endings to the operating system's. Edited files now keep their final newline and use the LF or CRLF style of their first line.

- [#17324](https://github.com/cloudflare/workers-sdk/pull/17324) [`0c57e65`](https://github.com/cloudflare/workers-sdk/commit/0c57e65f0c3747bea84695356026d10d24d5ad4f) Thanks [@edmundhung](https://github.com/edmundhung)! - Set up React Router projects in their own folder

  When the project isn't the current directory, React Router's setup now writes `workers/app.ts` and `app/entry.server.tsx`, and installs `isbot`, in the project's folder instead of the current directory. Setup also works with an existing `workers/` folder, and keeps an existing `workers/app.ts`.

- Updated dependencies [[`265616b`](https://github.com/cloudflare/workers-sdk/commit/265616b3d5df034f0ee53faa7a8cb6279e349f6e), [`2e19c17`](https://github.com/cloudflare/workers-sdk/commit/2e19c17f9f2a160ff19b698b4a06b79aea3a2b00)]:
  - @cloudflare/workers-utils@0.61.0
  - @cloudflare/cli-shared-helpers@0.4.2
  - @cloudflare/config@1.0.0-rc.7

## 0.15.0

### Minor Changes

- [#17246](https://github.com/cloudflare/workers-sdk/pull/17246) [`d28fede`](https://github.com/cloudflare/workers-sdk/commit/d28fedec973962e36dcd5b39b06300fc3e0a3690) Thanks [@edmundhung](https://github.com/edmundhung)! - Set up Hono projects for cf

  Previously, autoconfig refused every Hono project on cf. It now sets them up to build with Vite and the Cloudflare plugin, as in Hono's Workers + Vite starter: it adds Vite when the project doesn't use it, replaces Hono's own Vite dev server and build plugins, and uses the app's entry file as the Worker entry point. An entry file that doesn't export the app, such as one that starts a Node.js server, and HonoX projects are refused with a message. The Wrangler target is unchanged.

- [#17280](https://github.com/cloudflare/workers-sdk/pull/17280) [`0fc70f2`](https://github.com/cloudflare/workers-sdk/commit/0fc70f25797544c1e2918a4e8537487011353fce) Thanks [@edmundhung](https://github.com/edmundhung)! - Build Hugo sites on cf

  cf now recognises Hugo sites, runs `hugo`, and deploys the folder it builds: `public`, or the `publishDir` that Hugo's config sets. Before, cf deployed whatever was already in `public` without building the site. The deploy script spells out both steps, `hugo && cf deploy public`, so you can see and change them.

- [#17247](https://github.com/cloudflare/workers-sdk/pull/17247) [`8803621`](https://github.com/cloudflare/workers-sdk/commit/8803621e7b38981f2c006de34349047671e1e166) Thanks [@edmundhung](https://github.com/edmundhung)! - Set up static sites for cf without Wrangler

  On cf, static setup no longer installs Wrangler or writes `wrangler.config.ts`, and it writes the deploy script as `cf deploy <directory>`, so cf can build and deploy the site itself. It asks before creating `cloudflare.config.ts`, which is the only place the Worker name is saved. A framework autoconfig doesn't list is refused on cf, with a pointer to `cf deploy <directory>`.

- [#17238](https://github.com/cloudflare/workers-sdk/pull/17238) [`8ffd9b3`](https://github.com/cloudflare/workers-sdk/commit/8ffd9b3de00260e8620eebfcbab586f5fb90a782) Thanks [@edmundhung](https://github.com/edmundhung)! - Report the project's Wrangler config in `getDetailsForAutoConfig`

  The details now include `wranglerConfig`: the one the caller passes, or else the file named by the new `wranglerConfigPath` option, or else the one in the project folder. The `wranglerConfig` option also accepts a config as written in its file.

- [#17238](https://github.com/cloudflare/workers-sdk/pull/17238) [`8ffd9b3`](https://github.com/cloudflare/workers-sdk/commit/8ffd9b3de00260e8620eebfcbab586f5fb90a782) Thanks [@edmundhung](https://github.com/edmundhung)! - Report the build tool in the setup summary for cf

  `runAutoConfig` now returns the build tool the framework set up as `buildTool`, for example `vite` for Astro.

- [#17266](https://github.com/cloudflare/workers-sdk/pull/17266) [`b9bb1b0`](https://github.com/cloudflare/workers-sdk/commit/b9bb1b0764a1330b3df612352e17f494b702ac8d) Thanks [@dependabot](https://github.com/apps/dependabot)! - Support Analog 3 in `wrangler setup`

  Configure Analog’s standalone Nitro Vite plugin for Cloudflare Workers. Both `wrangler setup` and `create-cloudflare` configure the Minimal starter as a static site. Analog 2 projects continue to use the Nitro options on the Analog Vite plugin. Projects using native Nitro 3 (`nitro/vite`) should use Nitro’s generated Wrangler configuration instead.

- [#17288](https://github.com/cloudflare/workers-sdk/pull/17288) [`bc09bb3`](https://github.com/cloudflare/workers-sdk/commit/bc09bb3b603bc1087481732988f66f38d951a048) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Support Next.js static exports in cf autoconfig for projects that would otherwise use OpenNext. Build with Next.js and deploy the exported directory as static assets without setting up OpenNext or vinext. Existing vinext and Wrangler projects keep their current setup paths.

- [#17278](https://github.com/cloudflare/workers-sdk/pull/17278) [`960292a`](https://github.com/cloudflare/workers-sdk/commit/960292ad27cfd69b9a00336ad0a9b528c7b81cd4) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Reject OpenNext setup for the cf target before modifying the project

  OpenNext builds a Worker but does not produce cf Build Output v1. Report this incompatibility during read-only detection and direct users to Wrangler with OpenNext. Expose `assertCfBuildSupported` for callers to enforce this check before setup or build. Already-configured Next.js projects can opt in with a `cf:build` package script that produces Build Output v1.

### Patch Changes

- [#17238](https://github.com/cloudflare/workers-sdk/pull/17238) [`8ffd9b3`](https://github.com/cloudflare/workers-sdk/commit/8ffd9b3de00260e8620eebfcbab586f5fb90a782) Thanks [@edmundhung](https://github.com/edmundhung)! - Detect Pages projects for cf from their Wrangler config

  For cf, detection only checked `pages_build_output_dir` in a Wrangler config passed by the caller, so a Pages project was set up as a new Worker. Detection now also checks the project's own Wrangler config, and setup stops as it does for other Pages projects.

- [#17238](https://github.com/cloudflare/workers-sdk/pull/17238) [`8ffd9b3`](https://github.com/cloudflare/workers-sdk/commit/8ffd9b3de00260e8620eebfcbab586f5fb90a782) Thanks [@edmundhung](https://github.com/edmundhung)! - Keep a project's own Worker files when setting it up

  React Router setup no longer writes `workers/app.ts` and `app/entry.server.tsx` or reinstalls `isbot` when the project's Wrangler config already names a Worker entry. Setup for cf also keeps an existing `cloudflare.config.ts`.

- [#17299](https://github.com/cloudflare/workers-sdk/pull/17299) [`2a10aff`](https://github.com/cloudflare/workers-sdk/commit/2a10aff2cd185bc8eaca6e15f555fe579f7747c1) Thanks [@edmundhung](https://github.com/edmundhung)! - Use the Wrangler config's Worker name in detected project settings

  When a project has a Wrangler config with a `name`, `getDetailsForAutoConfig` now reports that name exactly as written, and the prompt to change it accepts it unchanged. Before, the detected settings showed the package.json name. `WRANGLER_CI_OVERRIDE_NAME` still takes precedence, and the package.json name and then the folder name are still used when the Wrangler config has no name.

- [#17284](https://github.com/cloudflare/workers-sdk/pull/17284) [`5b6e6bf`](https://github.com/cloudflare/workers-sdk/commit/5b6e6bf27a5f3e2d5e16c09b7185f906bc55e7b4) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-29

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17245](https://github.com/cloudflare/workers-sdk/pull/17245) [`13126e0`](https://github.com/cloudflare/workers-sdk/commit/13126e0db6362449aff6f79fde31545d5cf8714f) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Configure Vite projects that omit the `plugins` array

  Autoconfiguration now adds the Cloudflare plugin to supported Vite configs without a `plugins` property. If the config cannot be rewritten safely, setup stops before installing dependencies or changing project files.

- [#17238](https://github.com/cloudflare/workers-sdk/pull/17238) [`8ffd9b3`](https://github.com/cloudflare/workers-sdk/commit/8ffd9b3de00260e8620eebfcbab586f5fb90a782) Thanks [@edmundhung](https://github.com/edmundhung)! - Only ask about a Wrangler assets directory that Vite won't deploy

  Migrating to the Vite bundler always left a required TODO for `assets.directory`, although Vite deploys its build output and public folder. The TODO now only appears for another folder, and says how to make Vite deploy it.

- Updated dependencies [[`7d57524`](https://github.com/cloudflare/workers-sdk/commit/7d57524dd15a711a4ad7ce24e631a61c6af2ba2a), [`97bb683`](https://github.com/cloudflare/workers-sdk/commit/97bb68318cda32718fc89d38072d1860d22afcdb), [`5b6e6bf`](https://github.com/cloudflare/workers-sdk/commit/5b6e6bf27a5f3e2d5e16c09b7185f906bc55e7b4), [`7d57524`](https://github.com/cloudflare/workers-sdk/commit/7d57524dd15a711a4ad7ce24e631a61c6af2ba2a), [`fd54492`](https://github.com/cloudflare/workers-sdk/commit/fd544927145d481921d4f48ebb6e69ab20bf6c12), [`97bb683`](https://github.com/cloudflare/workers-sdk/commit/97bb68318cda32718fc89d38072d1860d22afcdb), [`a332568`](https://github.com/cloudflare/workers-sdk/commit/a33256830dc008a2b20195d9c08c95a46fa60eb7), [`2a10aff`](https://github.com/cloudflare/workers-sdk/commit/2a10aff2cd185bc8eaca6e15f555fe579f7747c1)]:
  - @cloudflare/workers-utils@0.60.0
  - @cloudflare/config@1.0.0-rc.6
  - @cloudflare/cli-shared-helpers@0.4.1

## 0.14.0

### Minor Changes

- [#17164](https://github.com/cloudflare/workers-sdk/pull/17164) [`7072797`](https://github.com/cloudflare/workers-sdk/commit/7072797d13393c4f431c7c797f851f67442bd2ee) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Create missing project files and install their tooling when autoconfig generates `cloudflare.config.ts`.

  Projects get a local manifest and TypeScript config where needed, along with default `cf dev` and `cf build` scripts when those scripts are missing. Interactive setup asks before creating these files; non-interactive runs, such as CI, accept the additions without prompting. Existing scripts, compiler settings, and the project's choice of build tool are preserved, including Vite runners declared at the workspace root. New manifests set `"type": "module"` so Node loads `cloudflare.config.ts` without a module-type warning. Existing manifests keep their module type. Autoconfig reports when an explicit CommonJS package setting prevents it from writing a usable `cloudflare.config.ts`.

  For static sites that serve the project root, autoconfig adds `node_modules`, `.cloudflare`, and the new configuration and package-manager files to `.assetsignore`. Wrangler's asset watcher, local asset serving, and build output skip directories according to those rules, which you can edit to include paths you want to serve. Local dev still follows directory symlinks, but does not revisit ancestor directories.

  Builds do not support broken asset symlinks. A missing target fails the build unless `.assetsignore` excludes the link regardless of whether it points to a file or a directory.

  `writeAssets` accepts an optional filter. It does not apply `.assetsignore` when no filter is provided. Wrangler uses the shared `createAssetsCopyFilter` helper to honor `.assetsignore` and preserve asset metadata in build output.

- [#17234](https://github.com/cloudflare/workers-sdk/pull/17234) [`7217f26`](https://github.com/cloudflare/workers-sdk/commit/7217f26757df9e8f03b4212c40e9edab0c7b4f1d) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Share scaffolded asset ignore patterns and support fallback filtering for static Build Output.

  Consumers can pass the scaffolded rules as fallback patterns to `createAssetsCopyFilter` and supply the resulting filter to `writeAssets`. Fallbacks apply only when `.assetsignore` is missing, and `writeAssets` can report skipped entries through `onSkip` without modifying the source tree.

- [#17222](https://github.com/cloudflare/workers-sdk/pull/17222) [`89bc2d5`](https://github.com/cloudflare/workers-sdk/commit/89bc2d562ee0fb30f70e0577e338a8234d503fcb) Thanks [@edmundhung](https://github.com/edmundhung)! - Move the `convertWranglerConfig` entry point to `@cloudflare/autoconfig/wrangler-to-cf`

  Import `convertWranglerConfig` from `@cloudflare/autoconfig/wrangler-to-cf` instead of `@cloudflare/codemods/wrangler-to-cf`. The `wrangler-to-cf` codemod works as before.

### Patch Changes

- Updated dependencies [[`7072797`](https://github.com/cloudflare/workers-sdk/commit/7072797d13393c4f431c7c797f851f67442bd2ee), [`89bc2d5`](https://github.com/cloudflare/workers-sdk/commit/89bc2d562ee0fb30f70e0577e338a8234d503fcb), [`7217f26`](https://github.com/cloudflare/workers-sdk/commit/7217f26757df9e8f03b4212c40e9edab0c7b4f1d)]:
  - @cloudflare/cli-shared-helpers@0.4.0
  - @cloudflare/workers-utils@0.59.0
  - @cloudflare/config@1.0.0-rc.5

## 0.13.5

### Patch Changes

- [#17140](https://github.com/cloudflare/workers-sdk/pull/17140) [`b645124`](https://github.com/cloudflare/workers-sdk/commit/b6451243417e541f61f239c6275b20c59927b497) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-24

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17160](https://github.com/cloudflare/workers-sdk/pull/17160) [`8d3e953`](https://github.com/cloudflare/workers-sdk/commit/8d3e9538d67c46cab48201c97e2fcdff7edf451f) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-25

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17220](https://github.com/cloudflare/workers-sdk/pull/17220) [`b89dfcf`](https://github.com/cloudflare/workers-sdk/commit/b89dfcf23a473860649138dd5641141d7569cca6) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-27

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`41bacf7`](https://github.com/cloudflare/workers-sdk/commit/41bacf7ce166b2151c858e06289d1711e41e4ff9), [`4475a8e`](https://github.com/cloudflare/workers-sdk/commit/4475a8ec6b4e80b0c6821c8e690acb23d43cc28c), [`b645124`](https://github.com/cloudflare/workers-sdk/commit/b6451243417e541f61f239c6275b20c59927b497), [`8d3e953`](https://github.com/cloudflare/workers-sdk/commit/8d3e9538d67c46cab48201c97e2fcdff7edf451f), [`b89dfcf`](https://github.com/cloudflare/workers-sdk/commit/b89dfcf23a473860649138dd5641141d7569cca6), [`43da328`](https://github.com/cloudflare/workers-sdk/commit/43da3289c5f715c03143d31fde6dc46b4d90b28b), [`e46c7c6`](https://github.com/cloudflare/workers-sdk/commit/e46c7c6a4c9c797f5d8f40827c9f2e4ef8e3fd6c)]:
  - @cloudflare/workers-utils@0.58.0
  - @cloudflare/cli-shared-helpers@0.3.14
  - @cloudflare/config@1.0.0-rc.5

## 0.13.4

### Patch Changes

- [#17070](https://github.com/cloudflare/workers-sdk/pull/17070) [`657179d`](https://github.com/cloudflare/workers-sdk/commit/657179d3d707a244038168675292b288e0a1f4ef) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-23

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`657179d`](https://github.com/cloudflare/workers-sdk/commit/657179d3d707a244038168675292b288e0a1f4ef), [`b007991`](https://github.com/cloudflare/workers-sdk/commit/b00799168dc2580013ea3c9b7d4f4505e120afa2), [`5970e6a`](https://github.com/cloudflare/workers-sdk/commit/5970e6a842b36665ab092f54ae276d34b02e3a29)]:
  - @cloudflare/workers-utils@0.57.0
  - @cloudflare/cli-shared-helpers@0.3.13
  - @cloudflare/config@1.0.0-rc.4

## 0.13.3

### Patch Changes

- [#17031](https://github.com/cloudflare/workers-sdk/pull/17031) [`95fd4c2`](https://github.com/cloudflare/workers-sdk/commit/95fd4c2500f96b80bdf712a78f4546a2dd8e7d22) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-19

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17059](https://github.com/cloudflare/workers-sdk/pull/17059) [`5858179`](https://github.com/cloudflare/workers-sdk/commit/5858179a9349819dc5eaf4f9643350991ca02972) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Generate cf configuration without a runtime dependency on cf

  Use a type-only import when generating `cloudflare.config.ts`, so static directories without a `package.json` or local cf installation can load their configuration after setup.

- Updated dependencies [[`95fd4c2`](https://github.com/cloudflare/workers-sdk/commit/95fd4c2500f96b80bdf712a78f4546a2dd8e7d22), [`be6aa81`](https://github.com/cloudflare/workers-sdk/commit/be6aa81eb24c8ac86e6fa0a0274a3c9257f58e24), [`56974d4`](https://github.com/cloudflare/workers-sdk/commit/56974d49141e72b19b33b74a19c160f734128108), [`08eeaf4`](https://github.com/cloudflare/workers-sdk/commit/08eeaf4846ee4cd65a3cf73d063dbb88df322033), [`629f135`](https://github.com/cloudflare/workers-sdk/commit/629f135e4259c6a19aa9331a7346d993b8ef328a), [`4f5b118`](https://github.com/cloudflare/workers-sdk/commit/4f5b1182f2481ddafbc84e32d654fd4fa415128f), [`629f135`](https://github.com/cloudflare/workers-sdk/commit/629f135e4259c6a19aa9331a7346d993b8ef328a)]:
  - @cloudflare/workers-utils@0.56.0
  - @cloudflare/cli-shared-helpers@0.3.12
  - @cloudflare/config@1.0.0-rc.3

## 0.13.2

### Patch Changes

- [#16995](https://github.com/cloudflare/workers-sdk/pull/16995) [`c79c1fc`](https://github.com/cloudflare/workers-sdk/commit/c79c1fccc307cb16450121fef5353c7ff6ba5c00) Thanks [@edmundhung](https://github.com/edmundhung)! - Fix Astro projects set up for cf getting a `wrangler.jsonc` instead of a `cloudflare.config.ts`

  Autoconfig installed `astro@beta` to get the `astro add` that writes `cloudflare.config.ts`, but package managers such as pnpm kept the project's newer stable Astro, whose `astro add` writes `wrangler.jsonc`, so the build failed. Autoconfig now runs the beta's `astro add` once without installing it, and keeps the project's Astro version.

- [#17009](https://github.com/cloudflare/workers-sdk/pull/17009) [`496a062`](https://github.com/cloudflare/workers-sdk/commit/496a062afca5587050e21ff026d541b730b4e125) Thanks [@edmundhung](https://github.com/edmundhung)! - Require Vite 7 or later when autoconfiguring Vite projects for `cf`

  `cf` installs `@cloudflare/vite-plugin` v2, which requires Vite 7 or 8, so a Vite 6 project is now rejected before any changes are made instead of failing during dependency installation.

- [#16992](https://github.com/cloudflare/workers-sdk/pull/16992) [`f1c64b5`](https://github.com/cloudflare/workers-sdk/commit/f1c64b5c8aae426a85c57aac1def4f7b46019102) Thanks [@edmundhung](https://github.com/edmundhung)! - Stop adding the SolidStart pre-bundling exclude on `cf` for SolidStart 2.2.3 and later

  SolidStart 2.2.3 keeps `@solidjs/start` out of server pre-bundling itself, so autoconfig now adds `environments.ssr.optimizeDeps.exclude` to the Vite config, or asks you to add it, only for earlier 2.x versions.

- [#17010](https://github.com/cloudflare/workers-sdk/pull/17010) [`a959051`](https://github.com/cloudflare/workers-sdk/commit/a95905118cbc64083db1edb861dfa36162a16d3e) Thanks [@edmundhung](https://github.com/edmundhung)! - Suggest a compatible Cloudflare Vite plugin version when the installed one doesn't support cf

  When `@cloudflare/vite-plugin` was missing or too old, autoconfig suggested installing `@cloudflare/vite-plugin@beta`, which resolves to a version that cf rejects. The suggested command now installs `@cloudflare/vite-plugin@^2.0.0-rc.0`, matching the version autoconfig installs when it configures a project for cf.

- [#16019](https://github.com/cloudflare/workers-sdk/pull/16019) [`8f26e90`](https://github.com/cloudflare/workers-sdk/commit/8f26e9008c8fb50a677f7cb7836beaf6deb66073) Thanks [@penalosa](https://github.com/penalosa)! - Correct the dry-run setup message to say "exiting now" instead of "existing now".

  The previous wording contained a typo and appeared in Wrangler setup output and other consumers of shared autoconfig.

- [#17003](https://github.com/cloudflare/workers-sdk/pull/17003) [`3595295`](https://github.com/cloudflare/workers-sdk/commit/3595295869341f8c6e7ec369e24181e8bb95e20c) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-18

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#14578](https://github.com/cloudflare/workers-sdk/pull/14578) [`6750663`](https://github.com/cloudflare/workers-sdk/commit/67506630c514912ad02d74c44a3b30c959e9a9f3) Thanks [@penalosa](https://github.com/penalosa)! - Fix `Dynamic require` errors when importing packages from ES modules

  Importing these packages in a Node.js ES module could fail with `Dynamic require of "..." is not supported` when a dependency loaded a Node.js built-in. These imports now work without requiring a CommonJS wrapper.

- Updated dependencies [[`3595295`](https://github.com/cloudflare/workers-sdk/commit/3595295869341f8c6e7ec369e24181e8bb95e20c), [`d04e667`](https://github.com/cloudflare/workers-sdk/commit/d04e667fadbc4b28666236ae9d85a3cae6bee557), [`6750663`](https://github.com/cloudflare/workers-sdk/commit/67506630c514912ad02d74c44a3b30c959e9a9f3)]:
  - @cloudflare/workers-utils@0.55.0
  - @cloudflare/cli-shared-helpers@0.3.11
  - @cloudflare/config@1.0.0-rc.2

## 0.13.1

### Patch Changes

- [#16967](https://github.com/cloudflare/workers-sdk/pull/16967) [`092ac28`](https://github.com/cloudflare/workers-sdk/commit/092ac28e1f4097d09d012cabf589a185b3b7a032) Thanks [@james-elicx](https://github.com/james-elicx)! - Use vinext 1.4.6 or later when configuring Next.js projects

  Autoconfig now runs `vinext init` with `vinext@^1.4.6` (previously `^1.3.0`), so newly configured Next.js projects pick up the latest vinext fixes.

- [#16974](https://github.com/cloudflare/workers-sdk/pull/16974) [`77b5ca7`](https://github.com/cloudflare/workers-sdk/commit/77b5ca764e55c936137442b918aa32e7bafb8666) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-17

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`77b5ca7`](https://github.com/cloudflare/workers-sdk/commit/77b5ca764e55c936137442b918aa32e7bafb8666)]:
  - @cloudflare/workers-utils@0.54.2
  - @cloudflare/cli-shared-helpers@0.3.10
  - @cloudflare/config@1.0.0-rc.1

## 0.13.0

### Minor Changes

- [#16803](https://github.com/cloudflare/workers-sdk/pull/16803) [`b219078`](https://github.com/cloudflare/workers-sdk/commit/b219078a4c1b008485ce022f01ad7292d613d9f0) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Run experimental cf projects with their installed Vite or Vite+ commands

  `cf dev`, `cf build`, and deployments that build your project can use Vite or Vite+ even when no framework command is detected. This removes the need for the internal `cf-vite` delegate and supports dependencies declared and hoisted at the root of a configured workspace. A workspace application using a custom-named Vite config should declare `@cloudflare/vite-plugin` in its own manifest, or add `vite` or `vite-plus` as a dependency or dev dependency to identify its tooling; this keeps shared root tools from selecting Vite for non-Vite siblings. Configs passed later via `--config` are evaluated by Vite when the command runs. Existing framework commands keep their priority. Consumers resolve bare executables using the detected `nodeModulesPaths` in order, adding `.bin` to each directory. Lookup stops at the validated workspace root; standalone applications use only their own `node_modules/.bin`.

  Project inspection can recognize an existing Cloudflare configuration before dependencies are installed. Running a command provides guidance when the required tools are missing or the plugin version does not support cf profiles (`>=2.0.0-beta.v.13 <3`). Vite evaluates the project configuration when the command runs, including dynamic configs and custom config files. Repair guidance uses the project’s detected package manager. Automatic setup asks users to convert CommonJS `.cjs` and `.cts` Vite configs to ESM imports and exports in `.mjs` or `.mts` before adding the ESM-only Cloudflare plugin. Native builds also work with the Windows shell. Pages migration safeguards, unsupported-framework setup checks, and Wrangler command selection retain their existing behavior.

### Patch Changes

- [#16921](https://github.com/cloudflare/workers-sdk/pull/16921) [`6785363`](https://github.com/cloudflare/workers-sdk/commit/6785363bc2d9b7cda463d8cc71765c4780f8d64d) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Install the Vite plugin release candidate when configuring projects for `cf`

  Configuring a Vite project for `cf` now installs `@cloudflare/vite-plugin@^2.0.0-rc.0` instead of `^2.0.0-beta.v.0`, so an existing lockfile can't keep a beta that doesn't support the generated configuration.

- [#16946](https://github.com/cloudflare/workers-sdk/pull/16946) [`e97c9f8`](https://github.com/cloudflare/workers-sdk/commit/e97c9f8bd2cdbd15faf402b146582e49d65dd1a7) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-16

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`d36b39d`](https://github.com/cloudflare/workers-sdk/commit/d36b39d440a8f408f41dcf4925a81f2f8a58f73b), [`0bf81ac`](https://github.com/cloudflare/workers-sdk/commit/0bf81ac16041a1f47f5474f7d6f5b0da6160f76b), [`e97c9f8`](https://github.com/cloudflare/workers-sdk/commit/e97c9f8bd2cdbd15faf402b146582e49d65dd1a7), [`349fc4e`](https://github.com/cloudflare/workers-sdk/commit/349fc4e7443aa744cbe129f84f28571bf8625155)]:
  - @cloudflare/config@1.0.0-rc.0
  - @cloudflare/workers-utils@0.54.1
  - @cloudflare/cli-shared-helpers@0.3.9

## 0.12.1

### Patch Changes

- [#16849](https://github.com/cloudflare/workers-sdk/pull/16849) [`3cea40b`](https://github.com/cloudflare/workers-sdk/commit/3cea40b078519222db432b5edf827ddc3e629a2a) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-12

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16886](https://github.com/cloudflare/workers-sdk/pull/16886) [`63eb6da`](https://github.com/cloudflare/workers-sdk/commit/63eb6daa0eda348e1f9e86a506cfd80d104a1e28) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-13

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`f005593`](https://github.com/cloudflare/workers-sdk/commit/f005593c1ed0d1f429dafc6919c4335f4d5070c7), [`3cea40b`](https://github.com/cloudflare/workers-sdk/commit/3cea40b078519222db432b5edf827ddc3e629a2a), [`63eb6da`](https://github.com/cloudflare/workers-sdk/commit/63eb6daa0eda348e1f9e86a506cfd80d104a1e28), [`3b1b408`](https://github.com/cloudflare/workers-sdk/commit/3b1b40832ac323de709001d9cc3823517b988985)]:
  - @cloudflare/workers-utils@0.54.0
  - @cloudflare/cli-shared-helpers@0.3.8
  - @cloudflare/config@0.32.1

## 0.12.0

### Minor Changes

- [#16559](https://github.com/cloudflare/workers-sdk/pull/16559) [`575d136`](https://github.com/cloudflare/workers-sdk/commit/575d1366aa4c3a83cca69253bc5247e7fa1ab002) Thanks [@edmundhung](https://github.com/edmundhung)! - Support SolidStart on `cf` from version 2.0.0

  Autoconfig now sets up SolidStart 2 projects for `cf` with the Cloudflare Vite plugin. Projects configured for Wrangler keep using Nitro.

### Patch Changes

- [#16559](https://github.com/cloudflare/workers-sdk/pull/16559) [`575d136`](https://github.com/cloudflare/workers-sdk/commit/575d1366aa4c3a83cca69253bc5247e7fa1ab002) Thanks [@edmundhung](https://github.com/edmundhung)! - Update `@netlify/build-info` to 11.3.1

- Updated dependencies []:
  - @cloudflare/workers-utils@0.53.1

## 0.11.1

### Patch Changes

- Updated dependencies [[`877b249`](https://github.com/cloudflare/workers-sdk/commit/877b249292307ae4dd282080e68b1d88c0fd0bb0), [`8d2bb3d`](https://github.com/cloudflare/workers-sdk/commit/8d2bb3dccf55ba8ac3fdf8ac12cca7cd52a5bad0)]:
  - @cloudflare/config@0.32.0
  - @cloudflare/workers-utils@0.53.1
  - @cloudflare/cli-shared-helpers@0.3.7

## 0.11.0

### Minor Changes

- [#16787](https://github.com/cloudflare/workers-sdk/pull/16787) [`0d4741a`](https://github.com/cloudflare/workers-sdk/commit/0d4741ad6345009b39a6a0b1ccca3bcc8485a062) Thanks [@dario-piotrowicz](https://github.com/dario-piotrowicz)! - Detect cf applications inside package-manager workspaces without requiring an application-local lockfile.

  Use the enclosing workspace's package manager while keeping framework commands, output directories, and package.json updates local to the application. Wrangler's detection and command behavior are unchanged.

  This changes the pre-1.0 cf integration contract: framework commands are returned without package-manager prefixes for all cf projects, including standalone applications. Before upgrading, cf consumers must resolve executables from the application's and ancestor directories' `node_modules/.bin` for build, dev, and the autoconfig `runCommand` callback. Older cf runners without local executable resolution must be updated first.

### Patch Changes

- [#16810](https://github.com/cloudflare/workers-sdk/pull/16810) [`cdc970b`](https://github.com/cloudflare/workers-sdk/commit/cdc970b7bd39dcd42af65bdadab7c38ce0b409fb) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-10

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16758](https://github.com/cloudflare/workers-sdk/pull/16758) [`325dc69`](https://github.com/cloudflare/workers-sdk/commit/325dc69bb06a78ef237322b89ac9aeafc7060534) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Fix JavaScript configuration parsing for Svelte projects using object spread

  Use a parser that supports object spread when updating JavaScript configuration files. This prevents configuration failures for Svelte projects using Drizzle or Better Auth and other framework configurations containing modern JavaScript syntax.

  Vite autoconfiguration reports a configuration error when an object spread, computed property, or accessor after the plugins array could override the Cloudflare plugin. Place the effective plugins array after these properties before retrying autoconfiguration.

- Updated dependencies [[`6af492e`](https://github.com/cloudflare/workers-sdk/commit/6af492e92394c3e638bda4cf6d560698cef1c715), [`cdc970b`](https://github.com/cloudflare/workers-sdk/commit/cdc970b7bd39dcd42af65bdadab7c38ce0b409fb), [`44b39b0`](https://github.com/cloudflare/workers-sdk/commit/44b39b02765d246479f49b690f9e9b3d8645a303)]:
  - @cloudflare/workers-utils@0.53.0
  - @cloudflare/cli-shared-helpers@0.3.6
  - @cloudflare/config@0.31.1

## 0.10.0

### Minor Changes

- [#16018](https://github.com/cloudflare/workers-sdk/pull/16018) [`bd6b82a`](https://github.com/cloudflare/workers-sdk/commit/bd6b82a8d401dad64df2b5d98c7be76fa422f647) Thanks [@edmundhung](https://github.com/edmundhung)! - Configure Astro projects for cf with the latest compatible beta releases

  Astro 7 projects can now be automatically configured for cf with the latest compatible beta releases of Astro and the Cloudflare adapter.

### Patch Changes

- [#16746](https://github.com/cloudflare/workers-sdk/pull/16746) [`abf924e`](https://github.com/cloudflare/workers-sdk/commit/abf924ee1820b4af139f21dffc877eaf6122c056) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-06

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16792](https://github.com/cloudflare/workers-sdk/pull/16792) [`de10016`](https://github.com/cloudflare/workers-sdk/commit/de100160f243451355480e8f815d0f7d4b3ec8b9) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-09

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`abf924e`](https://github.com/cloudflare/workers-sdk/commit/abf924ee1820b4af139f21dffc877eaf6122c056), [`de10016`](https://github.com/cloudflare/workers-sdk/commit/de100160f243451355480e8f815d0f7d4b3ec8b9), [`cff83d0`](https://github.com/cloudflare/workers-sdk/commit/cff83d0220b51c7cfdf422bcd5091a8fbea76d81), [`c64fdfb`](https://github.com/cloudflare/workers-sdk/commit/c64fdfba7d2531b4f58d7b76474f2ae636b17044)]:
  - @cloudflare/workers-utils@0.52.1
  - @cloudflare/cli-shared-helpers@0.3.5
  - @cloudflare/config@0.31.0

## 0.9.3

### Patch Changes

- [#16700](https://github.com/cloudflare/workers-sdk/pull/16700) [`dc35efb`](https://github.com/cloudflare/workers-sdk/commit/dc35efbd3cdfe67b3ef972c75b8faae65dfed195) Thanks [@cjol](https://github.com/cjol)! - Bump bundled `brace-expansion` to pick up security fixes

  These packages bundle `brace-expansion` (a dependency of `minimatch`), and the bundled versions were affected by published advisories. The bundles now include `brace-expansion` 2.1.7 (from 2.0.1) and 5.0.12 (from 5.0.5). Normal glob patterns expand as before; only the pathological patterns targeted by the advisories are handled differently.

- [#16695](https://github.com/cloudflare/workers-sdk/pull/16695) [`b2061f4`](https://github.com/cloudflare/workers-sdk/commit/b2061f40f812d8888b461f68506552b58f8e468b) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-04

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`dc35efb`](https://github.com/cloudflare/workers-sdk/commit/dc35efbd3cdfe67b3ef972c75b8faae65dfed195), [`dc35efb`](https://github.com/cloudflare/workers-sdk/commit/dc35efbd3cdfe67b3ef972c75b8faae65dfed195), [`b2061f4`](https://github.com/cloudflare/workers-sdk/commit/b2061f40f812d8888b461f68506552b58f8e468b), [`f1d81a2`](https://github.com/cloudflare/workers-sdk/commit/f1d81a20c8e535ec7cb870143283f4a683fec70d)]:
  - @cloudflare/workers-utils@0.52.0
  - @cloudflare/cli-shared-helpers@0.3.4
  - @cloudflare/config@0.30.2

## 0.9.2

### Patch Changes

- [#16670](https://github.com/cloudflare/workers-sdk/pull/16670) [`b14b9dc`](https://github.com/cloudflare/workers-sdk/commit/b14b9dcc360d1e05bb29a87287624603c2c60815) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-03

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`b14b9dc`](https://github.com/cloudflare/workers-sdk/commit/b14b9dcc360d1e05bb29a87287624603c2c60815)]:
  - @cloudflare/workers-utils@0.51.1
  - @cloudflare/cli-shared-helpers@0.3.3
  - @cloudflare/config@0.30.1

## 0.9.1

### Patch Changes

- [#16642](https://github.com/cloudflare/workers-sdk/pull/16642) [`d38cb02`](https://github.com/cloudflare/workers-sdk/commit/d38cb020c1540f61126657d0ae077972c0e23b67) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-02

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`1598fd3`](https://github.com/cloudflare/workers-sdk/commit/1598fd39bda582e62dddd37d539d1e50dada5e72), [`d38cb02`](https://github.com/cloudflare/workers-sdk/commit/d38cb020c1540f61126657d0ae077972c0e23b67), [`51bbf8b`](https://github.com/cloudflare/workers-sdk/commit/51bbf8b257dbf5c7a8f26600f5875ba45acbe89c), [`1598fd3`](https://github.com/cloudflare/workers-sdk/commit/1598fd39bda582e62dddd37d539d1e50dada5e72), [`1598fd3`](https://github.com/cloudflare/workers-sdk/commit/1598fd39bda582e62dddd37d539d1e50dada5e72)]:
  - @cloudflare/config@0.30.0
  - @cloudflare/workers-utils@0.51.0
  - @cloudflare/cli-shared-helpers@0.3.2

## 0.9.0

### Minor Changes

- [#16366](https://github.com/cloudflare/workers-sdk/pull/16366) [`d174de8`](https://github.com/cloudflare/workers-sdk/commit/d174de8818c79ff82293150917fa6da11516e795) Thanks [@MattieTK](https://github.com/MattieTK)! - Add an `outputDir` option to `getDetailsForAutoConfig`

  Callers that already know which directory holds their built static assets can pass it as `outputDir` instead of having autoconfig detect one. Relative paths are resolved against the project path. This selects static-asset configuration for unconfigured projects even when framework dependencies are present, without running framework migrations or builds that could replace the requested assets. Existing Workers and Pages configurations, including deployments configured through the Cloudflare Vite plugin alone, retain their usual detection behavior.

  Checking whether a Vite project already uses the Cloudflare plugin no longer writes the Vite config back to disk, preserving its line endings and trailing newline.

### Patch Changes

- [#16635](https://github.com/cloudflare/workers-sdk/pull/16635) [`76e18a8`](https://github.com/cloudflare/workers-sdk/commit/76e18a8fb42ac9df45e052c8c2d8747873fb1286) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-01

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16537](https://github.com/cloudflare/workers-sdk/pull/16537) [`a2d1338`](https://github.com/cloudflare/workers-sdk/commit/a2d1338708fa36881bb265d277a579e64fe59eb7) Thanks [@edmundhung](https://github.com/edmundhung)! - Support React Router on `cf` from version 8.5.1

  React Router 8.5.1 builds into the output directories that the Cloudflare Vite plugin v2 uses, which `cf` needs. Autoconfig now requires React Router 8.5.1 or later when configuring a project for `cf`, and stops with a clear message on earlier versions instead of letting `cf build` fail later. Projects configured for Wrangler keep the existing minimum of React Router 7.0.0.

- [#16588](https://github.com/cloudflare/workers-sdk/pull/16588) [`3f14c76`](https://github.com/cloudflare/workers-sdk/commit/3f14c760aba638b3ef4ade1a1c5b935e64ddcc64) Thanks [@irvinebroque](https://github.com/irvinebroque)! - Run the project-local Vite+ executable for Vite+ projects

  Use `vp dev` and `vp build` when Vite+ is declared. Its Vite alias does not expose a `vite` executable, so invoking `vite` can fail with pnpm or cause npm to fetch a separate Vite. Preserve framework-owned commands and custom scripts.

- Updated dependencies [[`91f0e03`](https://github.com/cloudflare/workers-sdk/commit/91f0e03b28790e349d0bd7371fae7b59d755f79d), [`76e18a8`](https://github.com/cloudflare/workers-sdk/commit/76e18a8fb42ac9df45e052c8c2d8747873fb1286)]:
  - @cloudflare/config@0.29.1
  - @cloudflare/workers-utils@0.50.2
  - @cloudflare/cli-shared-helpers@0.3.1

## 0.8.3

### Patch Changes

- [#16369](https://github.com/cloudflare/workers-sdk/pull/16369) [`ec0bea4`](https://github.com/cloudflare/workers-sdk/commit/ec0bea48d6316c8ca893241efbf31f1ffcfa6134) Thanks [@MattieTK](https://github.com/MattieTK)! - Stop autoconfig in non-interactive runs when a project root holds both static files and a Pages `functions` directory

  When a project without a detected framework has a `functions` directory, autoconfig asks whether it is a Cloudflare Pages project. Non-interactive runs (CI and coding agents) assume it is not and continue as a static site. When the static files are in the project root, that deploys the root as static assets, and the Pages Functions (the project's API routes) are not deployed.

  In that case autoconfig now stops with an error explaining that Pages Functions cannot be migrated automatically yet. For Pages Functions it suggests moving the static files into a subdirectory and deploying with `wrangler pages deploy`, or migrating the Functions to a Worker; for a `functions` directory that is not Pages Functions, it suggests moving the static files into a subdirectory or adding a configuration file. Projects whose static files are already in a subdirectory, projects detected as Pages or with a detected framework, and interactive runs where the user answers the prompt are unaffected.

- [#16367](https://github.com/cloudflare/workers-sdk/pull/16367) [`b4653b4`](https://github.com/cloudflare/workers-sdk/commit/b4653b40cdc6e176c4e5ac98696cf0dae641ff6b) Thanks [@MattieTK](https://github.com/MattieTK)! - Write a protective `.assetsignore` when autoconfig uses the project root as the static assets directory

  Autoconfig is meant to write an `.assetsignore` when the project root itself is the assets directory, so that local files are not uploaded as public assets. The check compared the detected output directory, which is relative (`"."`), with the absolute project path, so it never matched and no `.assetsignore` was written. A static project with an `index.html` at its root (for example after `wrangler setup` or a zero-config `wrangler deploy`) then uploaded files such as `.env`, `.dev.vars`, `.git` and `node_modules` as public assets.

  The check now resolves the assets directory that the generated configuration uses and compares it with the project root, so frameworks that set their own build output directory (such as Nuxt or SvelteKit) do not get an unused root `.assetsignore`. The generated `.assetsignore` also covers what a Cloudflare Pages upload skips, alongside the existing `.wrangler`, `.dev.vars*` and `.env*` entries: `/_worker.js`, `/_routes.json` and `/functions` at the root (so nested paths such as `blog/functions/index.html` are still uploaded), `node_modules`, `.git` and `.DS_Store` at any depth, and `.npmrc`. If an existing `.assetsignore` only lists a narrower pattern such as `.env`, `.env*` is added so that files like `.env.production` are skipped too. When the project root of an assets-only project contains a Pages `functions` directory or `_worker.js`, autoconfig now warns that it will not be deployed, since it is excluded from the assets and not run as server code.

- Updated dependencies [[`b4653b4`](https://github.com/cloudflare/workers-sdk/commit/b4653b40cdc6e176c4e5ac98696cf0dae641ff6b), [`8b64bec`](https://github.com/cloudflare/workers-sdk/commit/8b64becbd3817abb28654e270c0e0104170f29d7)]:
  - @cloudflare/cli-shared-helpers@0.3.0
  - @cloudflare/workers-utils@0.50.1
  - @cloudflare/config@0.29.0

## 0.8.2

### Patch Changes

- [#16546](https://github.com/cloudflare/workers-sdk/pull/16546) [`dd31809`](https://github.com/cloudflare/workers-sdk/commit/dd31809eb76dd385b68f8c63d921444c0203ebe8) Thanks [@edmundhung](https://github.com/edmundhung)! - Include the types generated by `cf workers types` in `tsconfig.json` when configuring for `cf`

  `cf workers types` writes the Worker's types to `.cloudflare/types`. Patterns in the `include` array of `tsconfig.json`, such as `**/*`, skip folders whose names start with a dot, so type checking couldn't find `Env` after autoconfig. Autoconfig now adds `.cloudflare/types` to that `include` array for `cf` projects with a Worker, as `cf init` does for new projects. When `tsconfig.json` has no `include` array, autoconfig asks you to add the entry yourself.

- Updated dependencies [[`a95d647`](https://github.com/cloudflare/workers-sdk/commit/a95d647f9459e40a00871346b81082abbb27d2b3)]:
  - @cloudflare/config@0.29.0
  - @cloudflare/workers-utils@0.50.0
  - @cloudflare/cli-shared-helpers@0.2.10

## 0.8.1

### Patch Changes

- [#16403](https://github.com/cloudflare/workers-sdk/pull/16403) [`5f82a56`](https://github.com/cloudflare/workers-sdk/commit/5f82a5699d3e5a58c3218c7c375d780d54cadf4e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-10-22

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16437](https://github.com/cloudflare/workers-sdk/pull/16437) [`e651d7c`](https://github.com/cloudflare/workers-sdk/commit/e651d7c0dd8e171dcc1820679f9f46601971d876) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-10-23

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`5f82a56`](https://github.com/cloudflare/workers-sdk/commit/5f82a5699d3e5a58c3218c7c375d780d54cadf4e), [`e651d7c`](https://github.com/cloudflare/workers-sdk/commit/e651d7c0dd8e171dcc1820679f9f46601971d876), [`8a30d8e`](https://github.com/cloudflare/workers-sdk/commit/8a30d8eec16110dcaaeb0822768ac03a5b45a902), [`23ef63a`](https://github.com/cloudflare/workers-sdk/commit/23ef63a0aaa0264e9611b364f6d635297c287d90), [`bcd618d`](https://github.com/cloudflare/workers-sdk/commit/bcd618d0e622a020fd2cb658df0620a5e3ec2206)]:
  - @cloudflare/workers-utils@0.49.0
  - @cloudflare/cli-shared-helpers@0.2.9
  - @cloudflare/config@0.28.1

## 0.8.0

### Minor Changes

- [#16200](https://github.com/cloudflare/workers-sdk/pull/16200) [`5e77584`](https://github.com/cloudflare/workers-sdk/commit/5e7758406308b1e2a34c893230dc8173d5e99af9) Thanks [@MattieTK](https://github.com/MattieTK)! - Configure Next.js 16 and later projects with vinext when targeting `cf`

  Autoconfig now runs `vinext init` (from `vinext@^1.3.0`) instead of `@opennextjs/cloudflare migrate` for projects on Next.js 16 or later that target `cf`. vinext builds the project with the Cloudflare Vite plugin, producing the Build Output that `cf` deploys, and creates the project's `cloudflare.config.ts`. Autoconfig passes `--platform=cloudflare --cdn-cache=none --image-optimization=cloudflare-images --no-prerender` so that `vinext init` does not prompt and can run in agent environments, and passes the selected Worker name with `--name` so that vinext uses it rather than deriving one from `package.json`.

  Projects on earlier Next.js versions (including 16.0.0 prereleases), which vinext does not support, and all projects targeting Wrangler continue to be configured with OpenNext.

### Patch Changes

- [#16285](https://github.com/cloudflare/workers-sdk/pull/16285) [`3b3e64f`](https://github.com/cloudflare/workers-sdk/commit/3b3e64f65b04b586696642311c235467d3b88699) Thanks [@edmundhung](https://github.com/edmundhung)! - Install `@cloudflare/vite-plugin@^2.0.0-beta.v.0` when autoconfiguring projects for cf

- Updated dependencies [[`08f22d3`](https://github.com/cloudflare/workers-sdk/commit/08f22d36f42100af8b83ae9556643f63b536a4e9), [`182d6de`](https://github.com/cloudflare/workers-sdk/commit/182d6ded7126c29daa6f8d2eea5f175421b29917)]:
  - @cloudflare/config@0.28.0
  - @cloudflare/workers-utils@0.48.0
  - @cloudflare/cli-shared-helpers@0.2.8

## 0.7.11

### Patch Changes

- Updated dependencies [[`017bf9b`](https://github.com/cloudflare/workers-sdk/commit/017bf9b5117a8a511f4ed2c10dd2bd0b80b24c31)]:
  - @cloudflare/workers-utils@0.47.3
  - @cloudflare/cli-shared-helpers@0.2.7
  - @cloudflare/config@0.27.0

## 0.7.10

### Patch Changes

- Updated dependencies [[`68f86a3`](https://github.com/cloudflare/workers-sdk/commit/68f86a32cb9f9fb8a8875bb5b2121c30b70c7b4c)]:
  - @cloudflare/config@0.27.0

## 0.7.9

### Patch Changes

- Updated dependencies [[`f360829`](https://github.com/cloudflare/workers-sdk/commit/f3608290da40c11b248fff40101f30fc295652be)]:
  - @cloudflare/config@0.26.0

## 0.7.8

### Patch Changes

- Updated dependencies [[`dc3e4df`](https://github.com/cloudflare/workers-sdk/commit/dc3e4df999e9d774469c6292a7b92b1f427b3dd9), [`d8b1fca`](https://github.com/cloudflare/workers-sdk/commit/d8b1fca2ba2fec3d3945fa6ec719b8f6766ad610)]:
  - @cloudflare/workers-utils@0.47.2
  - @cloudflare/config@0.25.0
  - @cloudflare/cli-shared-helpers@0.2.6

## 0.7.7

### Patch Changes

- Updated dependencies [[`aaa6a88`](https://github.com/cloudflare/workers-sdk/commit/aaa6a880682fcc33a02366d7b193474f05e36717), [`ad7ff45`](https://github.com/cloudflare/workers-sdk/commit/ad7ff45076f762253268d03c28b5384f43889999), [`b606624`](https://github.com/cloudflare/workers-sdk/commit/b6066245aaccb0a6bb718ff063df4fa5a54e4215), [`93c1069`](https://github.com/cloudflare/workers-sdk/commit/93c10696930e50e310b8b49a8e792671bf371e82)]:
  - @cloudflare/config@0.24.1
  - @cloudflare/workers-utils@0.47.1
  - @cloudflare/cli-shared-helpers@0.2.5

## 0.7.6

### Patch Changes

- Updated dependencies [[`f025bbf`](https://github.com/cloudflare/workers-sdk/commit/f025bbfddcdab0193bffffc9fe5a9bf143f2fa65), [`b75421f`](https://github.com/cloudflare/workers-sdk/commit/b75421fcd5b2d8208cefb38882479773a7387df4), [`2b1a0ca`](https://github.com/cloudflare/workers-sdk/commit/2b1a0ca78c30403934ab9df9b6264185d473b3ef), [`aa2f9b7`](https://github.com/cloudflare/workers-sdk/commit/aa2f9b73ed1177bceb83fd730eb9e47cbabc8c7f)]:
  - @cloudflare/config@0.24.0
  - @cloudflare/workers-utils@0.47.0
  - @cloudflare/cli-shared-helpers@0.2.4

## 0.7.5

### Patch Changes

- Updated dependencies [[`7f57b1c`](https://github.com/cloudflare/workers-sdk/commit/7f57b1c60002ae3f077dd9c1e8cc482371065ef4)]:
  - @cloudflare/config@0.23.0
  - @cloudflare/workers-utils@0.46.0
  - @cloudflare/cli-shared-helpers@0.2.3

## 0.7.4

### Patch Changes

- Updated dependencies [[`aee2842`](https://github.com/cloudflare/workers-sdk/commit/aee2842bd1852b3187202f7746da5fd59ed36d44)]:
  - @cloudflare/workers-utils@0.45.1
  - @cloudflare/cli-shared-helpers@0.2.2
  - @cloudflare/config@0.22.0

## 0.7.3

### Patch Changes

- Updated dependencies [[`b9f1cdc`](https://github.com/cloudflare/workers-sdk/commit/b9f1cdc198533687f6b64ce72499a3ca04b2bf85), [`a0712e5`](https://github.com/cloudflare/workers-sdk/commit/a0712e578e45908ed5e46235828a434b49cf8f22), [`27bc20d`](https://github.com/cloudflare/workers-sdk/commit/27bc20d5b22e7156b59940275bd3d809e269d7ce)]:
  - @cloudflare/config@0.22.0
  - @cloudflare/workers-utils@0.45.0
  - @cloudflare/cli-shared-helpers@0.2.1

## 0.7.2

### Patch Changes

- Updated dependencies [[`2a15ae2`](https://github.com/cloudflare/workers-sdk/commit/2a15ae21d210fcd36e485e7492b75198c8d7856c)]:
  - @cloudflare/config@0.21.0

## 0.7.1

### Patch Changes

- [#15913](https://github.com/cloudflare/workers-sdk/pull/15913) [`3ea1365`](https://github.com/cloudflare/workers-sdk/commit/3ea1365509e64786471bac5dfee37ff60e5f75ff) Thanks [@NuroDev](https://github.com/NuroDev)! - Fix the type generation script added to TypeScript projects configured for `cf`.

  The `cf-typegen` script now runs `cf workers types` instead of the unsupported `cf types` command. Projects configured for Wrangler continue to use `wrangler types`.

## 0.7.0

### Minor Changes

- [#15805](https://github.com/cloudflare/workers-sdk/pull/15805) [`3572193`](https://github.com/cloudflare/workers-sdk/commit/35721935014b6740f39e5ed4cea1af717f26e252) Thanks [@edmundhung](https://github.com/edmundhung)! - Install the beta Cloudflare Vite plugin for cf

  When targeting cf, autoconfig now installs `@cloudflare/vite-plugin@beta` so supported projects use the Vite plugin v2 prerelease instead of the latest stable release. Wrangler autoconfiguration continues to install the latest stable release.

- [#15805](https://github.com/cloudflare/workers-sdk/pull/15805) [`3572193`](https://github.com/cloudflare/workers-sdk/commit/35721935014b6740f39e5ed4cea1af717f26e252) Thanks [@edmundhung](https://github.com/edmundhung)! - Reject frameworks that cf cannot currently configure

  Autoconfig now directs Analog, Angular, Nuxt, Qwik, Solid Start, SvelteKit, Vike, and Waku projects to Wrangler when invoked by cf, before changing project files. Wrangler autoconfiguration remains supported for these frameworks.

### Patch Changes

- Updated dependencies [[`cde5d99`](https://github.com/cloudflare/workers-sdk/commit/cde5d99651678cde06da6721e194d2e6a21789ff), [`77e79b2`](https://github.com/cloudflare/workers-sdk/commit/77e79b2f5f1fa6a8f8ec2b04f8b288edac64bf9f)]:
  - @cloudflare/config@0.20.0
  - @cloudflare/workers-utils@0.44.0

## 0.6.6

### Patch Changes

- [#15870](https://github.com/cloudflare/workers-sdk/pull/15870) [`8c4b8a3`](https://github.com/cloudflare/workers-sdk/commit/8c4b8a3ee8d2f6cc6df96338ee819d25a10a7394) Thanks [@dario-piotrowicz](https://github.com/dario-piotrowicz)! - Keep Node.js ESM packages working when consumers rebundle them as CommonJS

  Node.js-targeted ESM bundles now provide a real `require` implementation for bundled CommonJS dependencies. This avoids downstream patches for dynamic require calls and keeps the packages usable when a consumer rebundles them to CommonJS.

- Updated dependencies [[`a34edd4`](https://github.com/cloudflare/workers-sdk/commit/a34edd4939479a5ae58277803178b87d9bd44b33), [`8c4b8a3`](https://github.com/cloudflare/workers-sdk/commit/8c4b8a3ee8d2f6cc6df96338ee819d25a10a7394), [`8280086`](https://github.com/cloudflare/workers-sdk/commit/8280086df5571607ab614fa09684c2d78fcdd58b), [`74a520e`](https://github.com/cloudflare/workers-sdk/commit/74a520ea55c56e8f61764bfdcff1c5aceabcfefd)]:
  - @cloudflare/config@0.19.0
  - @cloudflare/workers-utils@0.44.0
  - @cloudflare/cli-shared-helpers@0.2.0

## 0.6.5

### Patch Changes

- Updated dependencies [[`8f7916c`](https://github.com/cloudflare/workers-sdk/commit/8f7916cd72cd0f6a3bcef80abc8ad4509b13026a)]:
  - @cloudflare/workers-utils@0.43.0
  - @cloudflare/cli-shared-helpers@0.1.39
  - @cloudflare/config@0.18.0

## 0.6.4

### Patch Changes

- Updated dependencies [[`479e1e8`](https://github.com/cloudflare/workers-sdk/commit/479e1e8eaf05764da7950c42c38cff2a98f00e3f), [`15799d4`](https://github.com/cloudflare/workers-sdk/commit/15799d4b61adc6317a506d700846ebaeeb558095), [`bdda4c3`](https://github.com/cloudflare/workers-sdk/commit/bdda4c3b3c028d3d4dab5ea4c5af8040ed7ed1d8), [`fc3cbaa`](https://github.com/cloudflare/workers-sdk/commit/fc3cbaa4150a3cf30502286452153806bf8800d2)]:
  - @cloudflare/workers-utils@0.42.0
  - @cloudflare/config@0.18.0
  - @cloudflare/cli-shared-helpers@0.1.38

## 0.6.3

### Patch Changes

- [#15812](https://github.com/cloudflare/workers-sdk/pull/15812) [`b37c5df`](https://github.com/cloudflare/workers-sdk/commit/b37c5df9b23fd2c06116d54bbeaf8da65014847c) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Prevent static-site detection from failing on inaccessible child directories

  Autoconfig now checks each candidate directory's `index.html` directly and ignores expected missing-file and permission errors. This allows commands such as `cf build` to run from directories containing protected folders, including a macOS home directory with `.Trash`.

- Updated dependencies [[`8fade73`](https://github.com/cloudflare/workers-sdk/commit/8fade73f63289d3e4b64004669bca7e06d19c0e3)]:
  - @cloudflare/workers-utils@0.41.2
  - @cloudflare/cli-shared-helpers@0.1.37
  - @cloudflare/config@0.17.0

## 0.6.2

### Patch Changes

- Updated dependencies [[`59267fc`](https://github.com/cloudflare/workers-sdk/commit/59267fc79d1f7925a15369ca0125290df2404bfb)]:
  - @cloudflare/workers-utils@0.41.1
  - @cloudflare/cli-shared-helpers@0.1.36
  - @cloudflare/config@0.17.0

## 0.6.1

### Patch Changes

- Updated dependencies [[`ec5251a`](https://github.com/cloudflare/workers-sdk/commit/ec5251a92f561dbbba77694ac954d85298f44039)]:
  - @cloudflare/config@0.17.0

## 0.6.0

### Minor Changes

- [#15713](https://github.com/cloudflare/workers-sdk/pull/15713) [`3c75cad`](https://github.com/cloudflare/workers-sdk/commit/3c75cad95ce8dc80973d4aba33a59a406f791e63) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Define experimental Cloudflare configuration with a single default export

  Experimental `cloudflare.config.ts` files now define settings and resources together in a default-exported `defineConfig()` call. Add a Worker under `worker`, add Containers to the `containers` array, or omit both to provide settings only.

  ```ts
  import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

  export default defineConfig({
  	accountId: "...",
  	complianceRegion: "public",
  	worker: {
  		name: "my-worker",
  		compatibilityDate: "2026-09-18",
  		entrypoint,
  	},
  });
  ```

### Patch Changes

- Updated dependencies [[`3c75cad`](https://github.com/cloudflare/workers-sdk/commit/3c75cad95ce8dc80973d4aba33a59a406f791e63), [`3c75cad`](https://github.com/cloudflare/workers-sdk/commit/3c75cad95ce8dc80973d4aba33a59a406f791e63), [`45b3b81`](https://github.com/cloudflare/workers-sdk/commit/45b3b810809ee01cefbd53bea3a5ebc50bdb1c6c), [`95af41d`](https://github.com/cloudflare/workers-sdk/commit/95af41d564f7476cdda8c5923208c3b8a3ec2a11)]:
  - @cloudflare/config@0.16.0
  - @cloudflare/workers-utils@0.41.0
  - @cloudflare/cli-shared-helpers@0.1.35

## 0.5.1

### Patch Changes

- [#15694](https://github.com/cloudflare/workers-sdk/pull/15694) [`6e7c12e`](https://github.com/cloudflare/workers-sdk/commit/6e7c12eaf4cbd4545f9ba7144525198e9cf5f072) Thanks [@tpmmorris](https://github.com/tpmmorris)! - Defer configured unsupported frameworks to an installed Cloudflare dev server

  Configured `cf` projects whose detected framework is not supported by autoconfig no longer run inferred package scripts: `npm run build` as these may be invalid, e.g a build script `cf build` causes recursive calls `cf build -> npm run build -> cf build`. This allows `cf` to use its existing Cloudflare dev-server delegation instead.

- Updated dependencies [[`1f070c8`](https://github.com/cloudflare/workers-sdk/commit/1f070c8a5a0b12247071551ed58d19444a427036), [`c4c9b75`](https://github.com/cloudflare/workers-sdk/commit/c4c9b75c54a095dc4b7ac82e44330f5650a2e4ac), [`643e5cc`](https://github.com/cloudflare/workers-sdk/commit/643e5ccb9e2ad7d85966af241e001465c0e1b1c6)]:
  - @cloudflare/config@0.15.0
  - @cloudflare/workers-utils@0.40.1
  - @cloudflare/cli-shared-helpers@0.1.34

## 0.5.0

### Minor Changes

- [#15593](https://github.com/cloudflare/workers-sdk/pull/15593) [`e24795b`](https://github.com/cloudflare/workers-sdk/commit/e24795bcd04fdf0d27a38f4f46b58009fde197ca) Thanks [@edmundhung](https://github.com/edmundhung)! - Expose mode support for autoconfigured framework commands

  Detected Astro and Vite frameworks now report that their build and development commands support `--mode`. Other frameworks remain unsupported by default.

### Patch Changes

- Updated dependencies [[`6874aa9`](https://github.com/cloudflare/workers-sdk/commit/6874aa978144469927831de59834e8cdc47a5114)]:
  - @cloudflare/config@0.14.0
  - @cloudflare/workers-utils@0.40.0
  - @cloudflare/cli-shared-helpers@0.1.33

## 0.4.7

### Patch Changes

- [#15651](https://github.com/cloudflare/workers-sdk/pull/15651) [`53c2189`](https://github.com/cloudflare/workers-sdk/commit/53c21892922f93a11b75d13d663acf327dad1695) Thanks [@edmundhung](https://github.com/edmundhung)! - Stop adding a `preview` script when configuring projects for `cf`

  Projects can continue using their existing development and preview scripts, or invoke `cf dev` directly. Wrangler-targeted autoconfiguration continues to add its existing `preview` script.

- Updated dependencies [[`9515011`](https://github.com/cloudflare/workers-sdk/commit/9515011dc5ecdc5abf3a0c685d80f78e307fb513)]:
  - @cloudflare/workers-utils@0.39.1
  - @cloudflare/cli-shared-helpers@0.1.32
  - @cloudflare/config@0.13.0

## 0.4.6

### Patch Changes

- [#15491](https://github.com/cloudflare/workers-sdk/pull/15491) [`6c15da1`](https://github.com/cloudflare/workers-sdk/commit/6c15da10a6f486b0cf29cbbe30cabe50b16f4b4a) Thanks [@penalosa](https://github.com/penalosa)! - Recognize Astro 7 as officially supported by autoconfig

  Astro 7 projects no longer receive an unsupported-version warning during automatic configuration. Astro 7 uses the existing native `astro add cloudflare` configuration path introduced for Astro 6.

- Updated dependencies [[`a83d7ac`](https://github.com/cloudflare/workers-sdk/commit/a83d7ac4d4d52811e11b61753aa60c10ca5c8c78), [`a83d7ac`](https://github.com/cloudflare/workers-sdk/commit/a83d7ac4d4d52811e11b61753aa60c10ca5c8c78), [`cb0955f`](https://github.com/cloudflare/workers-sdk/commit/cb0955f274102afb30b8502193edf66c0d3cb4d6), [`fa79b26`](https://github.com/cloudflare/workers-sdk/commit/fa79b26ef442303797013c70078c7acdd2c79247), [`ca71205`](https://github.com/cloudflare/workers-sdk/commit/ca71205bb45d9182e6c748e7097baed67739a891), [`a83d7ac`](https://github.com/cloudflare/workers-sdk/commit/a83d7ac4d4d52811e11b61753aa60c10ca5c8c78)]:
  - @cloudflare/workers-utils@0.39.0
  - @cloudflare/config@0.13.0
  - @cloudflare/cli-shared-helpers@0.1.31

## 0.4.5

### Patch Changes

- Updated dependencies [[`3f42b10`](https://github.com/cloudflare/workers-sdk/commit/3f42b10a40d2b3aae1d8d5142ea0bc3ac58fa954), [`60d40f8`](https://github.com/cloudflare/workers-sdk/commit/60d40f88e6109ef31aa13a9feb15f5d64b3ffe1d)]:
  - @cloudflare/config@0.12.0
  - @cloudflare/workers-utils@0.38.1
  - @cloudflare/cli-shared-helpers@0.1.30

## 0.4.4

### Patch Changes

- [#15576](https://github.com/cloudflare/workers-sdk/pull/15576) [`5e0d6d3`](https://github.com/cloudflare/workers-sdk/commit/5e0d6d37194c0306a736a7d11995f5544b5715b3) Thanks [@edmundhung](https://github.com/edmundhung)! - Remove the unused Nitro Vite import when autoconfiguring TanStack Start for Cloudflare

  TanStack Start projects created for Node.js no longer retain an unused Nitro Vite import after Cloudflare autoconfiguration.

- Updated dependencies [[`36aed7f`](https://github.com/cloudflare/workers-sdk/commit/36aed7f0f2db5056af9df917cf6c22a2be950b1e), [`bff525d`](https://github.com/cloudflare/workers-sdk/commit/bff525d66dd3785481148353d782dd33c3a644ed)]:
  - @cloudflare/workers-utils@0.38.0
  - @cloudflare/cli-shared-helpers@0.1.29
  - @cloudflare/config@0.11.0

## 0.4.3

### Patch Changes

- Updated dependencies [[`9c60d14`](https://github.com/cloudflare/workers-sdk/commit/9c60d14c0e4cd9306a58c830023f5b43fe6ed054), [`a849e0d`](https://github.com/cloudflare/workers-sdk/commit/a849e0d6d2253034fc158d5442c5124e77a39bd9)]:
  - @cloudflare/config@0.11.0
  - @cloudflare/workers-utils@0.37.0
  - @cloudflare/cli-shared-helpers@0.1.28

## 0.4.2

### Patch Changes

- Updated dependencies [[`fd17fc5`](https://github.com/cloudflare/workers-sdk/commit/fd17fc5c5fb86423e37ff5b142391e03cd7dbf59)]:
  - @cloudflare/workers-utils@0.36.0
  - @cloudflare/cli-shared-helpers@0.1.27
  - @cloudflare/config@0.10.0

## 0.4.1

### Patch Changes

- Updated dependencies [[`dbbb795`](https://github.com/cloudflare/workers-sdk/commit/dbbb795c47ff663857b605b484c63730e1e3ff45), [`b3f2628`](https://github.com/cloudflare/workers-sdk/commit/b3f26289a735279e463fb4802d4a4481cfaaac71), [`ea28cc3`](https://github.com/cloudflare/workers-sdk/commit/ea28cc33e5d39031e9bf512e17f3a57cccbd3f46), [`10d6bfb`](https://github.com/cloudflare/workers-sdk/commit/10d6bfbaf0ab7466892f4d97af1301494ca71e37)]:
  - @cloudflare/workers-utils@0.35.0
  - @cloudflare/config@0.10.0
  - @cloudflare/cli-shared-helpers@0.1.26

## 0.4.0

### Minor Changes

- [#15363](https://github.com/cloudflare/workers-sdk/pull/15363) [`baa7bd0`](https://github.com/cloudflare/workers-sdk/commit/baa7bd02af1dd9ad3b9ae8d175ca5b39c1b5fdd6) Thanks [@edmundhung](https://github.com/edmundhung)! - Resolve canonical framework build commands for the `cf` target

  Autoconfig now returns framework commands instead of package scripts for `cf`. Generated deploy scripts delegate build selection to `cf deploy`. Wrangler's existing package-script detection remains unchanged.

### Patch Changes

- Updated dependencies [[`3650d29`](https://github.com/cloudflare/workers-sdk/commit/3650d29f1cfcd6db103c25d22819e8fe41d592f3)]:
  - @cloudflare/config@0.9.0

## 0.3.0

### Minor Changes

- [#15246](https://github.com/cloudflare/workers-sdk/pull/15246) [`daefb3c`](https://github.com/cloudflare/workers-sdk/commit/daefb3cc0f0b884b8ce82b22ed9b67a9c43919be) Thanks [@edmundhung](https://github.com/edmundhung)! - Prepare autoconfig for multiple configuration targets

  Add target-specific configuration output and command detection while preserving Wrangler's existing setup and deployment behavior.

### Patch Changes

- Updated dependencies [[`ead8f69`](https://github.com/cloudflare/workers-sdk/commit/ead8f69e85efa758dd066b4d1cfc2fec406939dd), [`9fcb1c9`](https://github.com/cloudflare/workers-sdk/commit/9fcb1c9c0a8a0edee04675c4446cd88b34c85b8a), [`9fcb1c9`](https://github.com/cloudflare/workers-sdk/commit/9fcb1c9c0a8a0edee04675c4446cd88b34c85b8a), [`82d11fc`](https://github.com/cloudflare/workers-sdk/commit/82d11fca0c826ef54000e5fbe1dc87db73a5ef9c), [`7f66836`](https://github.com/cloudflare/workers-sdk/commit/7f668362bd5675afb95c1cb5128fad6aa092a430), [`acb14d0`](https://github.com/cloudflare/workers-sdk/commit/acb14d01d64f21f0f21c247da7c2fcb0557ebb3d)]:
  - @cloudflare/config@0.8.0

## 0.2.9

### Patch Changes

- Updated dependencies [[`59872c4`](https://github.com/cloudflare/workers-sdk/commit/59872c41d4417d9b8c2efddb4b35662453efcaae), [`c68f9cb`](https://github.com/cloudflare/workers-sdk/commit/c68f9cb866a2eae4416d20f584f733527189f18a), [`5c10e39`](https://github.com/cloudflare/workers-sdk/commit/5c10e398979c0a054f58dcf2751012cc99e977d2), [`39dcea6`](https://github.com/cloudflare/workers-sdk/commit/39dcea6c9362e2d651e3108fa769dbbc32db5a7b)]:
  - @cloudflare/workers-utils@0.34.0
  - @cloudflare/cli-shared-helpers@0.1.25

## 0.2.8

### Patch Changes

- Updated dependencies [[`fb6b51b`](https://github.com/cloudflare/workers-sdk/commit/fb6b51b87bf73edca9866bdf2d0810d7bf491108), [`1b73c87`](https://github.com/cloudflare/workers-sdk/commit/1b73c879c168dcc78b0f2657d04bc784b8af7da3)]:
  - @cloudflare/workers-utils@0.33.1
  - @cloudflare/cli-shared-helpers@0.1.24

## 0.2.7

### Patch Changes

- [#15123](https://github.com/cloudflare/workers-sdk/pull/15123) [`d0c976c`](https://github.com/cloudflare/workers-sdk/commit/d0c976c04ad890fcef56305ded11f1405e89273e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Stop adding a redundant `nodejs_compat` flag to generated Wrangler configurations

  `create-cloudflare` and `wrangler setup` write today's date as the `compatibility_date`, and from `2026-08-04` that already enables `nodejs_compat`. Adding the flag as well made the generated project fail to start with "The compatibility flag nodejs_compat became the default as of 2026-08-04 so does not need to be specified anymore", so the flag is now only added for earlier compatibility dates.

  `create-cloudflare` also removes the flag when a template, or a framework's own scaffolder, already wrote it into a configuration that ends up using such a compatibility date, and still installs `@types/node` for these projects even though there is no longer a flag to detect them by.

  `wrangler setup` does the same for a `wrangler.json(c)` that is already in the project: it writes today's date over whatever date that configuration was written for, so a `nodejs_compat` it finds there is removed as part of writing the file.

- Updated dependencies [[`d0c976c`](https://github.com/cloudflare/workers-sdk/commit/d0c976c04ad890fcef56305ded11f1405e89273e)]:
  - @cloudflare/workers-utils@0.33.0
  - @cloudflare/cli-shared-helpers@0.1.23

## 0.2.6

### Patch Changes

- Updated dependencies [[`0aa8fa5`](https://github.com/cloudflare/workers-sdk/commit/0aa8fa5e12bc64facb4e9fece321a762269d0357)]:
  - @cloudflare/workers-utils@0.32.0
  - @cloudflare/cli-shared-helpers@0.1.22

## 0.2.5

### Patch Changes

- Updated dependencies [[`8cf78c8`](https://github.com/cloudflare/workers-sdk/commit/8cf78c83cb4c64be8b458d7bd618b47e7c6e7d25), [`6946da1`](https://github.com/cloudflare/workers-sdk/commit/6946da1123f3c8484af80ec4f5426c5fe0bbdb34)]:
  - @cloudflare/workers-utils@0.31.2
  - @cloudflare/cli-shared-helpers@0.1.21

## 0.2.4

### Patch Changes

- Updated dependencies [[`b5c083b`](https://github.com/cloudflare/workers-sdk/commit/b5c083bf601d71bad82ccc044df55ba4584085e2)]:
  - @cloudflare/workers-utils@0.31.1
  - @cloudflare/cli-shared-helpers@0.1.20

## 0.2.3

### Patch Changes

- Updated dependencies [[`5a56dda`](https://github.com/cloudflare/workers-sdk/commit/5a56ddaf8548fe79787482506b3d5e0233c329c6)]:
  - @cloudflare/workers-utils@0.31.0
  - @cloudflare/cli-shared-helpers@0.1.19

## 0.2.2

### Patch Changes

- Updated dependencies [[`5e6556a`](https://github.com/cloudflare/workers-sdk/commit/5e6556a0c788679b6ac149ba3018a2cfd7cc73e9)]:
  - @cloudflare/workers-utils@0.30.0
  - @cloudflare/cli-shared-helpers@0.1.18

## 0.2.1

### Patch Changes

- Updated dependencies [[`552bcfc`](https://github.com/cloudflare/workers-sdk/commit/552bcfc8d44f8625b09dfd5d821c132b626cb7bb)]:
  - @cloudflare/workers-utils@0.29.0
  - @cloudflare/cli-shared-helpers@0.1.17

## 0.2.0

### Minor Changes

- [#14595](https://github.com/cloudflare/workers-sdk/pull/14595) [`2b390d7`](https://github.com/cloudflare/workers-sdk/commit/2b390d7831ff27aa13cdf05aa8e11e4c0086f924) Thanks [@colinhacks](https://github.com/colinhacks)! - Recognise nub as a package manager

  wrangler now detects nub — from its `npm_config_user_agent` and an installed `nub` binary — and autoconfig detects nub projects by their `nub.lock`, alongside npm, pnpm, yarn, and bun.

### Patch Changes

- [#14534](https://github.com/cloudflare/workers-sdk/pull/14534) [`a330170`](https://github.com/cloudflare/workers-sdk/commit/a330170e8dfbe481a99597b3e07c1438e20f5ebb) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Preserve existing Nuxt `modules` when configuring a project for Cloudflare

  Configuring an existing Nuxt project whose `nuxt.config.ts` already declares a `modules` array previously overwrote that array when adding `nitro-cloudflare-dev`, dropping modules such as `@nuxt/ui`. Existing entries are now retained and the Cloudflare module is appended instead.

- Updated dependencies [[`2b390d7`](https://github.com/cloudflare/workers-sdk/commit/2b390d7831ff27aa13cdf05aa8e11e4c0086f924), [`a6c214f`](https://github.com/cloudflare/workers-sdk/commit/a6c214fb311215b1ed09b273171b7995033fb7d7)]:
  - @cloudflare/workers-utils@0.28.0
  - @cloudflare/cli-shared-helpers@0.1.16

## 0.1.6

### Patch Changes

- Updated dependencies [[`8cd805d`](https://github.com/cloudflare/workers-sdk/commit/8cd805db2f9901cba52d574b385577bafd595cb5)]:
  - @cloudflare/cli-shared-helpers@0.1.15
  - @cloudflare/workers-utils@0.27.0

## 0.1.5

### Patch Changes

- Updated dependencies [[`42df9bb`](https://github.com/cloudflare/workers-sdk/commit/42df9bbf07e37032a3e61027e33d504d74a25ccd)]:
  - @cloudflare/workers-utils@0.27.0
  - @cloudflare/cli-shared-helpers@0.1.14

## 0.1.4

### Patch Changes

- Updated dependencies [[`0283a1f`](https://github.com/cloudflare/workers-sdk/commit/0283a1fcdc635244f731010422e513e8b4ab0be3)]:
  - @cloudflare/workers-utils@0.26.0
  - @cloudflare/cli-shared-helpers@0.1.13

## 0.1.3

### Patch Changes

- [#14548](https://github.com/cloudflare/workers-sdk/pull/14548) [`383e679`](https://github.com/cloudflare/workers-sdk/commit/383e679b52e39dcb71cbbb66909218c008d9aac4) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Fix Vite version detection for vite+ projects during autoconfiguration

  vite+ installs `@voidzero-dev/vite-plus-core` under the `vite` npm alias, so the resolved `node_modules/vite/package.json` reports the wrapper's own version (e.g. `0.2.2`) rather than the underlying Vite version it bundles. This caused autoconfiguration to fail with an error claiming the Vite version was too old to be configured automatically. Autoconfiguration now detects the correct underlying Vite version for these projects.

- Updated dependencies [[`aad35b7`](https://github.com/cloudflare/workers-sdk/commit/aad35b79d07df1bb764a4a5912d6b4328a34474b), [`1ac96a1`](https://github.com/cloudflare/workers-sdk/commit/1ac96a14b7fb022acada114ab8793fe8a4ba79a5), [`1ca8d8f`](https://github.com/cloudflare/workers-sdk/commit/1ca8d8f0bbd012a1d65cabadf7b6987b252775e9)]:
  - @cloudflare/workers-utils@0.25.1
  - @cloudflare/cli-shared-helpers@0.1.12

## 0.1.2

### Patch Changes

- Updated dependencies [[`aa5d580`](https://github.com/cloudflare/workers-sdk/commit/aa5d5801450b7e4417bfdbd477f86de3a4bc6933)]:
  - @cloudflare/workers-utils@0.25.0
  - @cloudflare/cli-shared-helpers@0.1.11

## 0.1.1

### Patch Changes

- [#14368](https://github.com/cloudflare/workers-sdk/pull/14368) [`a55b29a`](https://github.com/cloudflare/workers-sdk/commit/a55b29a4ba8a24f4d539538e2bf38e6a7e5b8e52) Thanks [@penalosa](https://github.com/penalosa)! - Add repository URL to `@cloudflare/autoconfig`

## 0.1.0

### Minor Changes

- [#14365](https://github.com/cloudflare/workers-sdk/pull/14365) [`f224ce2`](https://github.com/cloudflare/workers-sdk/commit/f224ce2009b6844a606eb53a71fb114434e8a7a0) Thanks [@dario-piotrowicz](https://github.com/dario-piotrowicz)! - Add experimental package for framework autoconfig detection and configuration

- [#14365](https://github.com/cloudflare/workers-sdk/pull/14365) [`f224ce2`](https://github.com/cloudflare/workers-sdk/commit/f224ce2009b6844a606eb53a71fb114434e8a7a0) Thanks [@dario-piotrowicz](https://github.com/dario-piotrowicz)! - Add support for React Router >= 8.0.0

  React Router v8 enables `viteEnvironmentApi` and `middleware` by default, so autoconfig no longer adds `future` flags to `react-router.config.ts` for v8+ projects and uses the middleware code pattern unconditionally.

### Patch Changes

- Updated dependencies [[`cfd6205`](https://github.com/cloudflare/workers-sdk/commit/cfd6205fe86f6afd74b5881f09524c93c83b8359), [`cfd6205`](https://github.com/cloudflare/workers-sdk/commit/cfd6205fe86f6afd74b5881f09524c93c83b8359)]:
  - @cloudflare/workers-utils@0.24.0
  - @cloudflare/cli-shared-helpers@0.1.10
