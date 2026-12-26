# @cloudflare/config

## 1.3.2

### Patch Changes

- [#17866](https://github.com/cloudflare/workers-sdk/pull/17866) [`acc1aba`](https://github.com/cloudflare/workers-sdk/commit/acc1aba9c1f0515ade1b228ed4c7f6ad8480c539) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-23
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 1.3.1

### Patch Changes

- [#17786](https://github.com/cloudflare/workers-sdk/pull/17786) [`3bdbd5a`](https://github.com/cloudflare/workers-sdk/commit/3bdbd5ad0e7918c0761dab8abec2fe9f8687bf3a) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-17
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 1.3.0

### Minor Changes

- [#16843](https://github.com/cloudflare/workers-sdk/pull/16843) [`001bb80`](https://github.com/cloudflare/workers-sdk/commit/001bb80346cae919ac6925ff865cf93bb2d67ca9) Thanks [@flakey5](https://github.com/flakey5)! - Store experimental Durable Object-managed Container images in jurisdictions
  
  Images for Containers using `scheduling_policy: "durable_object"` can now set `jurisdictions` to one or more of `"eu"`, `"fedramp"`, `"retail"`, and `"us"`. Each jurisdiction has its own managed registry, with the same authentication as the default managed registry:
  
  - `eu`: `eu.registry.cloudflare.com`
  - `fedramp`: the FedRAMP Moderate registry, `frm.registry.cloudflare.com`
  - `retail`: the default managed registry, `registry.cloudflare.com`
  - `us`: `us.registry.cloudflare.com`
  
  ```jsonc
  // wrangler.jsonc
  {
  	"containers": [
  		{
  			"name": "sandbox",
  			"class_name": "Sandbox",
  			"scheduling_policy": "durable_object",
  			"images": {
  				"app": {
  					"dockerfile": "./container/Dockerfile",
  					"build_context": "./container",
  					"jurisdictions": ["retail", "fedramp"],
  				},
  			},
  		},
  	],
  }
  ```
  
  Dockerfile images are pushed to, and prepared in, each jurisdiction's registry. Prebuilt `image` entries must be digest-pinned, either in one of their jurisdictions' registries or without a registry host, as `<account-id>/<repository>@sha256:<digest>`, and must already be in every jurisdiction's registry. Images without `jurisdictions` are still built into the default managed registry, and their prebuilt `image` may now be digest-pinned in any of these registries. Listing a jurisdiction more than once is an error.
  
  An image in one registry runs from its full reference. An image in several registries runs from its reference without a registry host, which each Container pulls from the registry of its own jurisdiction, with no fallback to the retail registry, so it runs only in Containers whose jurisdiction's registry stores it. `eu` and `us` Containers can also run an image that is only in the retail registry, such as one without `jurisdictions`, but take no snapshots while doing so. Local development pulls an image with `jurisdictions` from the registry of its first jurisdiction.
  
  The FedRAMP High compliance region has a single registry, `registry.fed.cloudflare.com`, so `jurisdictions` isn't supported there.
  
  `@cloudflare/config` adds the same setting to Durable Object-managed `defineContainer()` images and keeps it in the Build Output.

### Patch Changes

- [#17661](https://github.com/cloudflare/workers-sdk/pull/17661) [`4b4d0a7`](https://github.com/cloudflare/workers-sdk/commit/4b4d0a7a982c1fc38117d27ec887455faee5a4fb) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-14
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17722](https://github.com/cloudflare/workers-sdk/pull/17722) [`11d699e`](https://github.com/cloudflare/workers-sdk/commit/11d699eaec491c69e668bee768968675916a812f) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-16
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 1.2.0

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

- [#17576](https://github.com/cloudflare/workers-sdk/pull/17576) [`1cbe847`](https://github.com/cloudflare/workers-sdk/commit/1cbe8475d29f83c91099b04ff8fafa5cfa5aa5b8) Thanks [@NuroDev](https://github.com/NuroDev)! - Fix Worker code collapsing to `any` when its exported types depend on the inferred `Env`
  
  Checking a `defineConfig()` input read the type of every export of the Worker's `entrypoint` module. When those types depended on the `Env` inferred from the same config, for example `new Hono<{ Bindings: Env }>().get("/", (c) => c.text(c.env.MESSAGE))`, TypeScript reported a circular reference and typed the app, the config, and `Env` as `any`.

- [#17558](https://github.com/cloudflare/workers-sdk/pull/17558) [`1b0449f`](https://github.com/cloudflare/workers-sdk/commit/1b0449fc169fd894aa01eebba9543ea26720ffeb) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-09
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17633](https://github.com/cloudflare/workers-sdk/pull/17633) [`82b7299`](https://github.com/cloudflare/workers-sdk/commit/82b7299dcbd1f3c7df611b7942919365d010609e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-10
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 1.1.1

### Patch Changes

- [#17512](https://github.com/cloudflare/workers-sdk/pull/17512) [`26dd075`](https://github.com/cloudflare/workers-sdk/commit/26dd0757009600601694c8ab999c5ce9f15a8e6a) Thanks [@edmundhung](https://github.com/edmundhung)! - Type a cross-Worker Durable Object binding as the class named by `exportName`
  
  When `bindings.durableObject({ worker, exportName })` was written inline in `env`, its type was the union of every Durable Object class the referenced Worker exports. The binding is now typed as the class named by `exportName`, as Worker and Workflow bindings already were.

## 1.1.0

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

## 1.0.0

### Major Changes

- [#17463](https://github.com/cloudflare/workers-sdk/pull/17463) [`af3353f`](https://github.com/cloudflare/workers-sdk/commit/af3353ff08733dac87d3e3d97f8452774f7fddd8) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Release `@cloudflare/config` 1.0

  This is the first stable release of the configuration format for Cloudflare Workers and related products. Releases are now published under the `latest` npm dist-tag instead of `rc`, and breaking changes will only be made in a new major version.

### Minor Changes

- [#17463](https://github.com/cloudflare/workers-sdk/pull/17463) [`af3353f`](https://github.com/cloudflare/workers-sdk/commit/af3353ff08733dac87d3e3d97f8452774f7fddd8) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Remove the deprecated `name` option from Pipelines bindings and `stream` option from K2 bindings

  These options were renamed to `streamId` and `id` in the 1.0 release candidate. Setting either one now fails validation as an unrecognized key, instead of with an error that names its replacement.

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

- [#17460](https://github.com/cloudflare/workers-sdk/pull/17460) [`ed127d7`](https://github.com/cloudflare/workers-sdk/commit/ed127d78a4d22c11b066b7f71588f8dc5def5e89) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Improve the JSDoc for config fields, bindings, triggers, and exports

  The JSDoc now uses consistent wording, links each feature's docs page instead of the Wrangler configuration reference, and corrects several descriptions.

- [#17450](https://github.com/cloudflare/workers-sdk/pull/17450) [`bf8dcea`](https://github.com/cloudflare/workers-sdk/commit/bf8dceaef3712387599766a8d40fbfbde71b4755) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-07

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 1.0.0-rc.8

### Minor Changes

- [#17343](https://github.com/cloudflare/workers-sdk/pull/17343) [`13ea184`](https://github.com/cloudflare/workers-sdk/commit/13ea184589d4138f33e1d64fc0843ce84f2cfeec) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Throw a formatted `ConfigValidationError` from `loadAndParseConfig` and `loadAndParseConfigSettings`

  This is a breaking change to the release candidate API. The load functions no longer return a Zod safe-parse result. They return the parsed value with the imported files, as `{ config, dependencies }` or `{ settings, dependencies }`, and throw a `ConfigValidationError` when the config is invalid. Its `message` is ready to show to users, so every tool reports an invalid config the same way without a copy of Zod to format it:

  ```text
  Invalid `cloudflare.config.ts`:
  ✖ Invalid input: expected string, received number
    → at worker.compatibilityDate
  ```

  The error also has `configPath` and `issues`, the plain list of Zod issues, for structured output. Like `ZodError`'s `issues`, they are not enumerable, so logging the error shows only its message. Detect it with `instanceof ConfigValidationError`. Errors loading the file, such as a missing default export, are thrown as before. `resolveAndParseConfig` and `resolveAndParseConfigSettings`, which validate a value that is already loaded, still return a safe-parse result.

- [#17341](https://github.com/cloudflare/workers-sdk/pull/17341) [`b6987df`](https://github.com/cloudflare/workers-sdk/commit/b6987dfeec47edfc7c730760888ff87eb16a7c61) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Require `outputPath` in `generateTypes()` and import the config relative to it

  `generateTypes()` now takes the path of the generated `.d.ts` file, and `configPath` is the config file's own path. It works out the relative import path from one to the other, so tools no longer need to calculate that path and convert Windows separators themselves.

  This is a breaking change to the release candidate API. Callers that passed an import path such as `"../../cloudflare.config.ts"` as `configPath` should pass the config file path and `outputPath` instead:

  ```ts
  generateTypes({
    configPath: "cloudflare.config.ts",
    outputPath: ".cloudflare/types/index.d.ts",
    packageName: "cf/config",
  });
  ```

### Patch Changes

- [#17377](https://github.com/cloudflare/workers-sdk/pull/17377) [`ce261ba`](https://github.com/cloudflare/workers-sdk/commit/ce261ba7aa4a615e92368d780ef5dc9f021d6a6e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-02

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17410](https://github.com/cloudflare/workers-sdk/pull/17410) [`cf49002`](https://github.com/cloudflare/workers-sdk/commit/cf49002afb4439475cdc864f589e5a9cddfd3aa1) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-03

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 1.0.0-rc.7

### Patch Changes

- [#17334](https://github.com/cloudflare/workers-sdk/pull/17334) [`265616b`](https://github.com/cloudflare/workers-sdk/commit/265616b3d5df034f0ee53faa7a8cb6279e349f6e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-01

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 1.0.0-rc.6

### Patch Changes

- [#17286](https://github.com/cloudflare/workers-sdk/pull/17286) [`97bb683`](https://github.com/cloudflare/workers-sdk/commit/97bb68318cda32718fc89d38072d1860d22afcdb) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Report invalid async config factories passed to `defineConfig`, `defineWorker`, and `defineContainer` as type errors

  Previously, async factories and factories returning a promise type-checked without errors even when their result was not a valid configuration, such as a Worker without `compatibilityDate`. Factories returning a value that shares no properties with the expected type, such as `observability: { logs: true }`, were also accepted. Both are now type errors.

- [#17284](https://github.com/cloudflare/workers-sdk/pull/17284) [`5b6e6bf`](https://github.com/cloudflare/workers-sdk/commit/5b6e6bf27a5f3e2d5e16c09b7185f906bc55e7b4) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-29

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16678](https://github.com/cloudflare/workers-sdk/pull/16678) [`7d57524`](https://github.com/cloudflare/workers-sdk/commit/7d57524dd15a711a4ad7ce24e631a61c6af2ba2a) Thanks [@mglewis](https://github.com/mglewis)! - Clarify the `images.url_transformations.allowed_origins` documentation

  When `allowed_origins` is set, only the listed origins are allowed. The Worker's own zone isn't included unless it's listed.

- [#17286](https://github.com/cloudflare/workers-sdk/pull/17286) [`97bb683`](https://github.com/cloudflare/workers-sdk/commit/97bb68318cda32718fc89d38072d1860d22afcdb) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Report unknown properties passed to `defineConfig`, `defineWorker`, and `defineContainer` as type errors

  Previously, misspelled or unsupported properties such as `compatibilityFlag` type-checked without errors. Properties that the configuration does not declare are now type errors, including in nested objects, `env` and `exports` entries, array elements, and the result of config factories. Fields typed as open records or `unknown`, such as `entrypoint` and `unsafe`, are not restricted. Editors also now show documentation for the fields of `env` and `exports` entries.

- [#17244](https://github.com/cloudflare/workers-sdk/pull/17244) [`a332568`](https://github.com/cloudflare/workers-sdk/commit/a33256830dc008a2b20195d9c08c95a46fa60eb7) Thanks [@dario-piotrowicz](https://github.com/dario-piotrowicz)! - Explain where misplaced fields belong in `cloudflare.config.ts` validation errors

  Errors for top-level fields such as `accountId` placed under `worker` now explain that they belong at the top level. Worker fields placed at the top level also include a hint to move them inside `worker`.

## 1.0.0-rc.5

### Minor Changes

- [#17088](https://github.com/cloudflare/workers-sdk/pull/17088) [`43da328`](https://github.com/cloudflare/workers-sdk/commit/43da3289c5f715c03143d31fde6dc46b4d90b28b) Thanks [@efalcao](https://github.com/efalcao)! - Add the `oidc_tokens` binding

  An OIDC token binding issues short-lived OpenID Connect tokens for the Worker's own identity, for one audience. Exchange them for cloud credentials, or send them to an API as a bearer token, instead of storing long-lived credentials as secrets:

  ```jsonc
  "oidc_tokens": [{ "binding": "API_TOKEN", "audience": "https://api.example.com" }]
  ```

  `env.API_TOKEN.getToken()` returns a newly signed JWT. Set `"alg": "RS256"` for verifiers that don't accept the default, ES256. Wrangler validates the audience (1 to 2048 printable ASCII characters, no whitespace), uploads the binding, generates its `OidcTokenBinding` type, and prints it in the bindings table. After a deploy, `wrangler deploy` prints the issuer and subject to put in the verifier's trust policy. The subject contains the Worker's immutable ID, which the deploy output doesn't otherwise show. The binding isn't available in local development yet. Accounts must be enabled for the binding before they can deploy it.

- [#17161](https://github.com/cloudflare/workers-sdk/pull/17161) [`e46c7c6`](https://github.com/cloudflare/workers-sdk/commit/e46c7c6a4c9c797f5d8f40827c9f2e4ef8e3fd6c) Thanks [@thisisamank](https://github.com/thisisamank)! - Add RealtimeKit bindings

  Bind an existing RealtimeKit app to a Worker in your Wrangler configuration file:

  ```jsonc
  {
    "realtimekit": [
      {
        "binding": "RTK",
        "app_id": "<APP_ID>",
        "remote": true
      }
    ]
  }
  ```

  RealtimeKit has no local simulator, so set `remote: true` to use the real app during local development. Calls during development, including calls on returned meetings, go through the existing remote bindings proxy. The experimental configuration API supports `bindings.realtimeKit({ id: "<APP_ID>", dev: { remote: true } })`, and the `wrangler-to-cf` codemod converts `realtimekit` entries. Deployments upload only the binding name and `app_id`. `wrangler types` generates `RealtimeKitBinding` for these bindings.

### Patch Changes

- [#17140](https://github.com/cloudflare/workers-sdk/pull/17140) [`b645124`](https://github.com/cloudflare/workers-sdk/commit/b6451243417e541f61f239c6275b20c59927b497) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-24

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17160](https://github.com/cloudflare/workers-sdk/pull/17160) [`8d3e953`](https://github.com/cloudflare/workers-sdk/commit/8d3e9538d67c46cab48201c97e2fcdff7edf451f) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-25

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17220](https://github.com/cloudflare/workers-sdk/pull/17220) [`b89dfcf`](https://github.com/cloudflare/workers-sdk/commit/b89dfcf23a473860649138dd5641141d7569cca6) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-27

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 1.0.0-rc.4

### Patch Changes

- [#17070](https://github.com/cloudflare/workers-sdk/pull/17070) [`657179d`](https://github.com/cloudflare/workers-sdk/commit/657179d3d707a244038168675292b288e0a1f4ef) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-23

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 1.0.0-rc.3

### Minor Changes

- [#16679](https://github.com/cloudflare/workers-sdk/pull/16679) [`be6aa81`](https://github.com/cloudflare/workers-sdk/commit/be6aa81eb24c8ac86e6fa0a0274a3c9257f58e24) Thanks [@mglewis](https://github.com/mglewis)! - Add `images.url_transformations` to the Wrangler configuration

  The `images` block now accepts a `url_transformations` object for controlling `/cdn-cgi/image/` transformations on requests served by a Worker. `enabled` is required, and `allowed_origins` optionally lists the origins images may be fetched from (use `["*"]` to allow any origin). `binding` is now optional, so `url_transformations` can be configured without an Images binding:

  ```jsonc
  {
    "images": {
      "url_transformations": {
        "enabled": true,
        "allowed_origins": ["images.example.com"]
      }
    }
  }
  ```

  Like the rest of the `images` block, `url_transformations` is not inherited by named environments, and must be specified in each environment that needs it.

  `cloudflare.config.ts` gains the equivalent setting as a top-level `images` field on the Worker, with the Images binding remaining in `env`:

  ```ts
  export default defineConfig({
    worker: {
      name: "my-worker",
      compatibilityDate: "2026-11-01",
      images: {
        urlTransformations: {
          enabled: true,
          allowedOrigins: ["images.example.com"],
        },
      },
    },
  });
  ```

  `cf migrate` carries `images.url_transformations` over to this field.

  This change adds configuration and validation only. `url_transformations` is not supported in `previews`.

### Patch Changes

- [#17031](https://github.com/cloudflare/workers-sdk/pull/17031) [`95fd4c2`](https://github.com/cloudflare/workers-sdk/commit/95fd4c2500f96b80bdf712a78f4546a2dd8e7d22) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-19

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 1.0.0-rc.2

### Patch Changes

- [#17003](https://github.com/cloudflare/workers-sdk/pull/17003) [`3595295`](https://github.com/cloudflare/workers-sdk/commit/3595295869341f8c6e7ec369e24181e8bb95e20c) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-18

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 1.0.0-rc.1

### Patch Changes

- [#16974](https://github.com/cloudflare/workers-sdk/pull/16974) [`77b5ca7`](https://github.com/cloudflare/workers-sdk/commit/77b5ca764e55c936137442b918aa32e7bafb8666) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-17

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 1.0.0-rc.0

### Major Changes

- [#16907](https://github.com/cloudflare/workers-sdk/pull/16907) [`0bf81ac`](https://github.com/cloudflare/workers-sdk/commit/0bf81ac16041a1f47f5474f7d6f5b0da6160f76b) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Release the 1.0 release candidate

  This release finalises the binding and Worker field names, and includes breaking changes:

  - `firstPartyWorker` moves from the Worker's top level to `experimental.firstPartyWorker`.
  - `bindings.pipeline()` takes `streamId` in place of `name`. Set it to the ID of the Pipelines stream, not its name. Legacy pipelines aren't supported.
  - `bindings.k2()` takes `id` in place of `stream`. Set it to the ID of the K2 stream.
  - `bindings.analytics()` is renamed to `bindings.analyticsSql()`. Its binding type changes from `"analytics"` to `"analytics-sql"`. The `AnalyticsSQLBinding`, `AnalyticsSQLBindingOptions` and `AnalyticsSQLBindingSchema` exports are renamed to `AnalyticsSqlBinding`, `AnalyticsSqlBindingOptions` and `AnalyticsSqlBindingSchema`.
  - The `KVBindingSchema` export is renamed to `KvBindingSchema`.
  - The `ConnectTriggerOptionsBase` type is no longer exported. Use `ConnectTriggerOptions` instead.
  - The `InputWorkerConfig` type is no longer exported. Use `z.input<typeof WorkerConfigSchema>` if you need it.
  - The config schemas and their parsed types are renamed after what they describe. The `Input` and `Output` prefixes are replaced by the public type names and `BuildOutput`:
    - `InputConfigSchema` → `CloudflareConfigSchema`, `ParsedInputConfig` → `ParsedCloudflareConfig`
    - `InputSettingsSchema` → `SettingsSchema`, `ParsedInputSettingsConfig` → `ParsedSettings`
    - `InputWorkerSchema` → `WorkerConfigSchema`, `ParsedInputWorkerConfig` → `ParsedWorkerConfig`
    - `InputContainerSchema` → `ContainerConfigSchema`, `ParsedInputContainerConfig` → `ParsedContainerConfig`
    - `OutputRootConfigSchema` → `BuildOutputRootConfigSchema`, `ParsedOutputRootConfig` → `ParsedBuildOutputRootConfig`
    - `OutputWorkerSchema` → `BuildOutputWorkerConfigSchema`, `ParsedOutputWorkerConfig` → `ParsedBuildOutputWorkerConfig`
    - `OutputContainerSchema` → `BuildOutputContainerConfigSchema`, `ParsedOutputContainerConfig` → `ParsedBuildOutputContainerConfig`

  Setting the old `name` or `stream` field fails with an error that names the replacement field. Editors also show both fields as deprecated.

  The schema no longer fills in defaults. A parsed config without Containers leaves `containers` undefined instead of setting it to `[]`, and a Container without `maxInstances` leaves it undefined instead of setting it to `20`. Deploying still uses 20 instances when `maxInstances` isn't set.

  Queue consumer `maxConcurrency` no longer accepts `null`. Wrangler already rejected it.

### Minor Changes

- [#16917](https://github.com/cloudflare/workers-sdk/pull/16917) [`d36b39d`](https://github.com/cloudflare/workers-sdk/commit/d36b39d440a8f408f41dcf4925a81f2f8a58f73b) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Nest settings under an optional `settings` and add an optional `producer` in `BuildOutputRootConfigSchema`

  The root `config.json` in Build Output v1 has the shape `{ producer?, settings?, buildContext }`. `settings` holds the account settings from `cloudflare.config.ts`, is validated strictly, and is left out when none are set. `producer` is `{ name, version }` for the tool that wrote the output and is used only in diagnostics. The new `BuildOutputProducerSchema` and `ParsedBuildOutputProducer` are also exported.

- [#16246](https://github.com/cloudflare/workers-sdk/pull/16246) [`349fc4e`](https://github.com/cloudflare/workers-sdk/commit/349fc4e7443aa744cbe129f84f28571bf8625155) Thanks [@leostera](https://github.com/leostera)! - Start local Workflows from Artifacts events

  Declare Artifacts events on `exports.workflow({ name, events })` in `cloudflare.config.ts` to start the owning Workflow locally in `cf`, Vite, and Workers Vitest. Wrangler configurations continue to use `triggers.events`. Native config conversion derives those targets from the Workflow export, and `cf migrate` attaches existing event subscriptions to their matching Workflow exports.

  Local Artifacts namespaces publish the documented `cf.artifacts.*` messages for repository create, import, fork, and delete operations and token creation and revocation. Successful create, import, and fork operations also publish the initial token-created event. Delivery follows the committed mutation, is unordered, and does not fail the repository operation if a destination rejects it. Push, clone, and fetch events are not yet published locally. This feature does not provide local Artifacts-to-queue subscriptions.

### Patch Changes

- [#16946](https://github.com/cloudflare/workers-sdk/pull/16946) [`e97c9f8`](https://github.com/cloudflare/workers-sdk/commit/e97c9f8bd2cdbd15faf402b146582e49d65dd1a7) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-16

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.32.1

### Patch Changes

- [#16849](https://github.com/cloudflare/workers-sdk/pull/16849) [`3cea40b`](https://github.com/cloudflare/workers-sdk/commit/3cea40b078519222db432b5edf827ddc3e629a2a) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-12

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16886](https://github.com/cloudflare/workers-sdk/pull/16886) [`63eb6da`](https://github.com/cloudflare/workers-sdk/commit/63eb6daa0eda348e1f9e86a506cfd80d104a1e28) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-13

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.32.0

### Minor Changes

- [#16824](https://github.com/cloudflare/workers-sdk/pull/16824) [`877b249`](https://github.com/cloudflare/workers-sdk/commit/877b249292307ae4dd282080e68b1d88c0fd0bb0) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Move streaming tail consumers to `experimental.streamingTailConsumers` in `cloudflare.config.ts`

  Streaming Tail Workers are now declared in a separate, experimental list instead of with `streaming: true` on a `tailConsumers` entry. `tailConsumers` now only lists Tail Workers with a `tail()` handler. This is a breaking change to the experimental config API: move each entry that set `streaming: true` to `experimental.streamingTailConsumers`, without the `streaming` field.

  ```ts
  export default defineConfig({
    worker: {
      tailConsumers: [{ worker: "tail-worker" }],
      experimental: {
        streamingTailConsumers: [{ worker: "streaming-tail-worker" }],
      },
    },
  });
  ```

  Fields under `experimental` may change or be removed without a major version bump. The `wrangler-to-cf` codemod now converts `streaming_tail_consumers` to `experimental.streamingTailConsumers`.

## 0.31.1

### Patch Changes

- [#16810](https://github.com/cloudflare/workers-sdk/pull/16810) [`cdc970b`](https://github.com/cloudflare/workers-sdk/commit/cdc970b7bd39dcd42af65bdadab7c38ce0b409fb) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-10

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.31.0

### Minor Changes

- [#15615](https://github.com/cloudflare/workers-sdk/pull/15615) [`c64fdfb`](https://github.com/cloudflare/workers-sdk/commit/c64fdfba7d2531b4f58d7b76474f2ae636b17044) Thanks [@svetch](https://github.com/svetch)! - Support jurisdiction when automatically provisioning D1 databases

  Set `jurisdiction` on a D1 binding without a `database_id` to create the database in that jurisdiction during deployment. For example, `{"d1_databases":[{"binding":"DB","jurisdiction":"eu"}]}` creates an EU-jurisdiction database.

### Patch Changes

- [#16746](https://github.com/cloudflare/workers-sdk/pull/16746) [`abf924e`](https://github.com/cloudflare/workers-sdk/commit/abf924ee1820b4af139f21dffc877eaf6122c056) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-06

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16792](https://github.com/cloudflare/workers-sdk/pull/16792) [`de10016`](https://github.com/cloudflare/workers-sdk/commit/de100160f243451355480e8f815d0f7d4b3ec8b9) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-09

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.30.2

### Patch Changes

- [#16695](https://github.com/cloudflare/workers-sdk/pull/16695) [`b2061f4`](https://github.com/cloudflare/workers-sdk/commit/b2061f40f812d8888b461f68506552b58f8e468b) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-04

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.30.1

### Patch Changes

- [#16670](https://github.com/cloudflare/workers-sdk/pull/16670) [`b14b9dc`](https://github.com/cloudflare/workers-sdk/commit/b14b9dcc360d1e05bb29a87287624603c2c60815) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-03

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.30.0

### Minor Changes

- [#16424](https://github.com/cloudflare/workers-sdk/pull/16424) [`1598fd3`](https://github.com/cloudflare/workers-sdk/commit/1598fd39bda582e62dddd37d539d1e50dada5e72) Thanks [@edmundhung](https://github.com/edmundhung)! - Export `SINGLETON_BINDING_TYPES`

  These are the binding types a Worker can only have one of, for tools that merge bindings from more than one source.

### Patch Changes

- [#16642](https://github.com/cloudflare/workers-sdk/pull/16642) [`d38cb02`](https://github.com/cloudflare/workers-sdk/commit/d38cb020c1540f61126657d0ae077972c0e23b67) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-02

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.29.1

### Patch Changes

- [#16573](https://github.com/cloudflare/workers-sdk/pull/16573) [`91f0e03`](https://github.com/cloudflare/workers-sdk/commit/91f0e03b28790e349d0bd7371fae7b59d755f79d) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Reject duplicate Container names and invalid Container links

  Duplicate Container names, references to missing Containers, and multiple Durable Objects linked to the same Container now produce configuration errors before development starts or build output is generated. This also catches invalid Container links introduced by the Vite plugin's `config` customizer.

- [#16635](https://github.com/cloudflare/workers-sdk/pull/16635) [`76e18a8`](https://github.com/cloudflare/workers-sdk/commit/76e18a8fb42ac9df45e052c8c2d8747873fb1286) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-01

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.29.0

### Minor Changes

- [#16536](https://github.com/cloudflare/workers-sdk/pull/16536) [`a95d647`](https://github.com/cloudflare/workers-sdk/commit/a95d647f9459e40a00871346b81082abbb27d2b3) Thanks [@WalshyDev](https://github.com/WalshyDev)! - Support remote Analytics Engine bindings in local development

  Setting `remote: true` on an Analytics Engine dataset now sends `writeDataPoint()` calls from `wrangler dev` and the Vite plugin to the real dataset. Without it, writes are still dropped locally.

  ```jsonc
  {
    "analytics_engine_datasets": [
      {
        "binding": "EVENTS",
        "dataset": "my-dataset",
        "remote": true
      }
    ]
  }
  ```

## 0.28.1

### Patch Changes

- [#16403](https://github.com/cloudflare/workers-sdk/pull/16403) [`5f82a56`](https://github.com/cloudflare/workers-sdk/commit/5f82a5699d3e5a58c3218c7c375d780d54cadf4e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-10-22

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16437](https://github.com/cloudflare/workers-sdk/pull/16437) [`e651d7c`](https://github.com/cloudflare/workers-sdk/commit/e651d7c0dd8e171dcc1820679f9f46601971d876) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-10-23

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16490](https://github.com/cloudflare/workers-sdk/pull/16490) [`bcd618d`](https://github.com/cloudflare/workers-sdk/commit/bcd618d0e622a020fd2cb658df0620a5e3ec2206) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Update Zod to 4.6.6 to address GHSA-mrhx-c7xc-m3w5

  The updated shared dependency fixes excessive memory consumption when validating oversized collections. This updates both the published Zod dependencies and the copies bundled into development tools and Workers.

## 0.28.0

### Minor Changes

- [#14900](https://github.com/cloudflare/workers-sdk/pull/14900) [`08f22d3`](https://github.com/cloudflare/workers-sdk/commit/08f22d36f42100af8b83ae9556643f63b536a4e9) Thanks [@mack-erel](https://github.com/mack-erel)! - Support remote Hyperdrive bindings in local development

  ```jsonc
  {
    "hyperdrive": [
      {
        "binding": "HYPERDRIVE",
        "id": "<your-hyperdrive-id>",
        "remote": true
      }
    ]
  }
  ```

- [#16357](https://github.com/cloudflare/workers-sdk/pull/16357) [`182d6de`](https://github.com/cloudflare/workers-sdk/commit/182d6ded7126c29daa6f8d2eea5f175421b29917) Thanks [@Naapperas](https://github.com/Naapperas)! - Add a `jurisdiction` setting to Workflows

  A Workflow defined by the Worker can now set the jurisdiction that its instances run and store their data in, on either a `workflows` binding or a `workflow` export:

  ```jsonc
  {
    "workflows": [
      {
        "binding": "MY_WORKFLOW",
        "name": "my-workflow",
        "class_name": "MyWorkflow",
        "jurisdiction": "eu"
      }
    ]
  }
  ```

  The accepted values are `eu`, `fedramp`, and `us`. `wrangler deploy` and `wrangler triggers deploy` send the jurisdiction when they create or update the Workflow. A Workflow's jurisdiction is set when it is created and cannot be changed afterwards, so `wrangler deploy` and `wrangler versions upload` stop before uploading when an existing Workflow has a different jurisdiction from the configured one. Leaving `jurisdiction` out keeps the Workflow's existing jurisdiction. `@cloudflare/config` adds the setting to `exports.workflow()`, `cf migrate` carries it over, and `wrangler workflows describe` prints it. Local development ignores it.

## 0.27.0

### Minor Changes

- [#16266](https://github.com/cloudflare/workers-sdk/pull/16266) [`68f86a3`](https://github.com/cloudflare/workers-sdk/commit/68f86a32cb9f9fb8a8875bb5b2121c30b70c7b4c) Thanks [@GregBrimble](https://github.com/GregBrimble)! - Add custom domain traffic settings to experimental programmatic Worker configuration

  Domain objects accept `hostname`, `production`, and `previews` to serve production traffic, Preview traffic, or both. String domains continue to serve production traffic only. Apply hosting settings with a parent Worker or trigger deployment.

## 0.26.0

### Minor Changes

- [#16239](https://github.com/cloudflare/workers-sdk/pull/16239) [`f360829`](https://github.com/cloudflare/workers-sdk/commit/f3608290da40c11b248fff40101f30fc295652be) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Support Cloudflare Access local development configuration in `cloudflare.config.ts`

  Workers can now configure an Access audience and mock identity under `access.dev`, and `cf migrate` preserves this setting when converting a Wrangler configuration. Miniflare v5 now reads the setting from `config.access.dev`, aligning its Worker configuration with `@cloudflare/config`; the Miniflare v4 compatibility adapter continues to accept its existing `access` option.

  ```ts
  export default defineConfig({
    worker: {
      name: "api",
      access: {
        dev: {
          aud: "my-access-audience",
          identity: { email: "developer@example.com" },
        },
      },
    },
  });
  ```

  This is a breaking change for direct Miniflare v5 users: move `workers[].dev.access` to `workers[].config.access.dev`. Miniflare v5 is currently in beta.

## 0.25.0

### Minor Changes

- [#16175](https://github.com/cloudflare/workers-sdk/pull/16175) [`d8b1fca`](https://github.com/cloudflare/workers-sdk/commit/d8b1fca2ba2fec3d3945fa6ec719b8f6766ad610) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Allow Worker bindings to be included conditionally

  Binding entries set to `false`, `null`, or `undefined` are now omitted from `env`. Generated environment types make conditionally included bindings optional.

  ```ts
  export default defineConfig(({ mode }) => ({
    worker: {
      name: "my-worker",
      compatibilityDate: "2026-10-09",
      env: {
        PRODUCTION_KV:
          mode === "production" && bindings.kv({ id: "production-kv-id" }),
        STAGING_API_ORIGIN:
          mode === "staging"
            ? bindings.text("https://staging.example.com")
            : undefined,
      },
    },
  }));
  ```

## 0.24.1

### Patch Changes

- [#16140](https://github.com/cloudflare/workers-sdk/pull/16140) [`aaa6a88`](https://github.com/cloudflare/workers-sdk/commit/aaa6a880682fcc33a02366d7b193474f05e36717) Thanks [@cpojer](https://github.com/cpojer)! - Update Zod to 4.6.5

  Align the published Zod dependencies in Cloudflare configuration and the Vitest plugin with other tools using Zod 4.6.5 so consumers can reuse one installation.

- [#16138](https://github.com/cloudflare/workers-sdk/pull/16138) [`b606624`](https://github.com/cloudflare/workers-sdk/commit/b6066245aaccb0a6bb718ff063df4fa5a54e4215) Thanks [@Derpedyea](https://github.com/Derpedyea)! - Fix declaration emit for configs that use Durable Objects or wrap config helpers

  Projects that generate TypeScript declarations can now export a Worker that declares a Durable Object, wrap helpers such as `bindings.kv()`, and re-export `defineConfig`, `defineContainer`, or `defineWorker`. Helper options types such as `KvBindingOptions` can now be imported by name, and `bindings.json()` values are no longer emitted as `any`.

## 0.24.0

### Minor Changes

- [#16016](https://github.com/cloudflare/workers-sdk/pull/16016) [`f025bbf`](https://github.com/cloudflare/workers-sdk/commit/f025bbfddcdab0193bffffc9fe5a9bf143f2fa65) Thanks [@Ankcorn](https://github.com/Ankcorn)! - Add `bindings.analytics()` as the preferred name for Analytics SQL bindings and deprecate `bindings.analyticsSQL()`.

- [#15998](https://github.com/cloudflare/workers-sdk/pull/15998) [`b75421f`](https://github.com/cloudflare/workers-sdk/commit/b75421fcd5b2d8208cefb38882479773a7387df4) Thanks [@dario-piotrowicz](https://github.com/dario-piotrowicz)! - Add `assets.base_path` support to Workers Assets

  Serve an asset directory from a public URL prefix without changing its on-disk layout:

  ```jsonc
  {
    "assets": {
      "directory": "./public",
      "base_path": "/docs"
    }
  }
  ```

  Wrangler, preview, Miniflare, and generated build configuration preserve the explicitly selected value, while the Asset Worker normalizes it and strips the prefix only for asset lookup. Requests passed to a user Worker, request-facing headers, and redirects retain the public path. Relative pathname inputs are interpreted as root-relative prefixes, URL-shaped values are rejected, and omitting the option preserves existing root-path behavior.

  Authored `_headers` and `_redirects` rules continue to match full public paths. In particular, both the source and destination of an authored `200` asset rewrite must include the configured public prefix; Asset Worker-generated redirects are prefixed automatically.

## 0.23.0

### Minor Changes

- [#15928](https://github.com/cloudflare/workers-sdk/pull/15928) [`7f57b1c`](https://github.com/cloudflare/workers-sdk/commit/7f57b1c60002ae3f077dd9c1e8cc482371065ef4) Thanks [@ichernetsky-cf](https://github.com/ichernetsky-cf)! - Allow `"us"` as a jurisdiction for Container applications

  Container placement constraints now accept `constraints.jurisdiction: "us"` in Wrangler and typed Cloudflare configuration. This makes the US jurisdiction available alongside `"eu"` and `"fedramp"`.

## 0.22.0

### Minor Changes

- [#15685](https://github.com/cloudflare/workers-sdk/pull/15685) [`b9f1cdc`](https://github.com/cloudflare/workers-sdk/commit/b9f1cdc198533687f6b64ce72499a3ca04b2bf85) Thanks [@Ankcorn](https://github.com/Ankcorn)! - Add native support for the Analytics SQL binding

  Declare the zero-configuration binding in `wrangler.json` with `"analytics": { "binding": "ANALYTICS" }`. Wrangler uploads the `analytics` binding type and proxies it to the remote service during local development, so `wrangler dev` can call the binding without `unsafe.bindings`.

- [#15948](https://github.com/cloudflare/workers-sdk/pull/15948) [`a0712e5`](https://github.com/cloudflare/workers-sdk/commit/a0712e578e45908ed5e46235828a434b49cf8f22) Thanks [@akoval-cf](https://github.com/akoval-cf)! - Add beta K2 producer bindings for existing streams

  Configure a stream created through Wrangler, the Dashboard, or the API in `wrangler.json`:

  ```jsonc
  {
    "k2": [
      {
        "binding": "ORDERS",
        "stream": "0123456789abcdef0123456789abcdef"
      }
    ]
  }
  ```

  The binding supports `env.ORDERS.send([{ content: new TextEncoder().encode("order"), headers: { event: "order.created" } }])`. Batches use either all `ArrayBuffer` or all `Uint8Array` content. Check the returned `success` value, handle rejected RPC promises, and retry only when the returned error explicitly allows it. Generated environment types describe this producer contract without requiring a separate application dependency.

  K2 requires an enabled account. Deployment credentials need Worker deployment and K2 configuration-read access. Default Wrangler logins now request the K2 OAuth scopes; existing OAuth users should run `wrangler login` again to grant the new permissions. Development always uses a real K2 stream and may incur usage charges; no local simulator is provided. The `remote` setting can be omitted, `remote: true` suppresses the usage warning, and `remote: false` is rejected. Consumption is not part of this Worker binding.

### Patch Changes

- [#15916](https://github.com/cloudflare/workers-sdk/pull/15916) [`27bc20d`](https://github.com/cloudflare/workers-sdk/commit/27bc20d5b22e7156b59940275bd3d809e269d7ce) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Fix environment types for Worker configurations inferred as unions

  `InferEnv` and generated Worker `Env` types now include every binding and runtime type that the configuration can produce. Bindings that are not always present are optional.

## 0.21.0

### Minor Changes

- [#15951](https://github.com/cloudflare/workers-sdk/pull/15951) [`2a15ae2`](https://github.com/cloudflare/workers-sdk/commit/2a15ae21d210fcd36e485e7492b75198c8d7856c) Thanks [@flakey5](https://github.com/flakey5)! - Support SSH settings for Durable Object-managed Containers in the configuration API

  `defineContainer` now accepts `ssh` and `authorizedKeys` with `schedulingPolicy: "durable-object"`, matching the `ssh` and `authorized_keys` fields that Wrangler already supports for these Containers. Previously the schema rejected them, so they could not be set from `cloudflare.config.ts`.

  ```ts
  defineContainer({
    name: "sandbox",
    schedulingPolicy: "durable-object",
    ssh: { enabled: true },
    authorizedKeys: [{ name: "laptop", publicKey: "ssh-ed25519 AAAA..." }],
  });
  ```

## 0.20.0

### Minor Changes

- [#15877](https://github.com/cloudflare/workers-sdk/pull/15877) [`cde5d99`](https://github.com/cloudflare/workers-sdk/commit/cde5d99651678cde06da6721e194d2e6a21789ff) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Add cross-Worker Workflow bindings to the experimental configuration API

  Workflow bindings can now identify a Workflow by name and reference the Worker and exported `WorkflowEntrypoint` class that define it.

### Patch Changes

- [#15880](https://github.com/cloudflare/workers-sdk/pull/15880) [`77e79b2`](https://github.com/cloudflare/workers-sdk/commit/77e79b2f5f1fa6a8f8ec2b04f8b288edac64bf9f) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Restore configuration field documentation in `define*` helpers

  VS Code now displays JSDoc for fields passed to `defineConfig`, `defineContainer`, and `defineWorker` while retaining their exact inferred config types.

## 0.19.0

### Minor Changes

- [#15874](https://github.com/cloudflare/workers-sdk/pull/15874) [`a34edd4`](https://github.com/cloudflare/workers-sdk/commit/a34edd4939479a5ae58277803178b87d9bd44b33) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Use camelCase for Workflow export retention settings

  The experimental `@cloudflare/config` API now accepts `defaultRetention`, `successRetention`, and `errorRetention`, consistently with its other authored configuration fields. These settings are converted to Wrangler's snake_case configuration shape at the integration boundary.

## 0.18.0

### Minor Changes

- [#15786](https://github.com/cloudflare/workers-sdk/pull/15786) [`bdda4c3`](https://github.com/cloudflare/workers-sdk/commit/bdda4c3b3c028d3d4dab5ea4c5af8040ed7ed1d8) Thanks [@ThomasRubini](https://github.com/ThomasRubini)! - Support UDP connect handlers in local development

  The experimental `connect` configuration now accepts `protocol: "udp"`, with optional `idle_timeout_ms` and `max_pending_bytes` settings. UDP datagrams are delivered to the Worker's `connect()` handler using workerd's value-mode socket streams, and can be tested with `Miniflare#dispatchConnect({ protocol: "udp" })`.

- [#15779](https://github.com/cloudflare/workers-sdk/pull/15779) [`fc3cbaa`](https://github.com/cloudflare/workers-sdk/commit/fc3cbaa4150a3cf30502286452153806bf8800d2) Thanks [@Naapperas](https://github.com/Naapperas)! - Support `workflow` entries in the `exports` configuration map

  A Worker can now declare the Workflows it defines in `exports`, keyed by the `WorkflowEntrypoint` class name:

  ```jsonc
  {
    "exports": {
      "MyWorkflow": {
        "type": "workflow",
        "name": "my-workflow",
        "limits": { "steps": 100 },
        "schedules": "0 * * * *"
      }
    }
  }
  ```

  A `workflow` export accepts the same settings as a `workflows` binding: `limits`, `concurrency`, `schedules`, and `default_retention`. `wrangler deploy` and `wrangler versions upload` send these entries to the upload API by name, and `wrangler deploy` and `wrangler triggers deploy` provision the Workflow with its settings, just as they do for `workflows` bindings owned by the Worker. A Workflow may be declared both as a binding and as an export, as long as both declarations use the same class and do not set the same setting to different values. A binding to another Worker's Workflow cannot share a name with an export. `@cloudflare/config` adds the matching `exports.workflow()` helper. Local development does not yet act on these entries.

## 0.17.0

### Minor Changes

- [#15749](https://github.com/cloudflare/workers-sdk/pull/15749) [`ec5251a`](https://github.com/cloudflare/workers-sdk/commit/ec5251a92f561dbbba77694ac954d85298f44039) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Convert module entrypoints to strings before parsing experimental Worker configuration

  `resolveAndParseConfig()` now converts a `cf-worker` module namespace to its string specifier alongside other authored references. `InputWorkerSchema` consequently accepts only the string form. The new `InputWorkerConfig` type exposes the schema's input type.

## 0.16.0

### Minor Changes

- [#15713](https://github.com/cloudflare/workers-sdk/pull/15713) [`3c75cad`](https://github.com/cloudflare/workers-sdk/commit/3c75cad95ce8dc80973d4aba33a59a406f791e63) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Identify experimental Build Output resource configs by filename and location

  The root remains `config.json`, Worker configs are now `worker.config.json`, and Container configs are now `container.config.json`. Resource configs no longer contain top-level `type` discriminators, while settings and build context are stored together in the root config.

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

## 0.15.0

### Minor Changes

- [#15609](https://github.com/cloudflare/workers-sdk/pull/15609) [`1f070c8`](https://github.com/cloudflare/workers-sdk/commit/1f070c8a5a0b12247071551ed58d19444a427036) Thanks [@emily-shen](https://github.com/emily-shen)! - Support Durable Object-managed Containers in `convertToWranglerConfig()`.

- [#15701](https://github.com/cloudflare/workers-sdk/pull/15701) [`643e5cc`](https://github.com/cloudflare/workers-sdk/commit/643e5ccb9e2ad7d85966af241e001465c0e1b1c6) Thanks [@WillTaylorDev](https://github.com/WillTaylorDev)! - Pass Preview intent to `defineWorker` and upload its resolved configuration

  Preview builds now evaluate programmatic Worker configuration with `ctx.isPreview` set to `true` and record that intent in Build Output. The shared Preview uploader deploys the resolved bindings and settings while preserving configured Preview base values when it creates a Preview.

## 0.14.0

### Minor Changes

- [#15684](https://github.com/cloudflare/workers-sdk/pull/15684) [`6874aa9`](https://github.com/cloudflare/workers-sdk/commit/6874aa978144469927831de59834e8cdc47a5114) Thanks [@Ankcorn](https://github.com/Ankcorn)! - Add support for configuring real-time Issues with `observability.issues.enabled`

  Wrangler now validates and uploads the Issues setting alongside the existing logs and traces observability options. The experimental configuration format supports the equivalent `observability.issues.enabled` option.

## 0.13.0

### Minor Changes

- [#15453](https://github.com/cloudflare/workers-sdk/pull/15453) [`ca71205`](https://github.com/cloudflare/workers-sdk/commit/ca71205bb45d9182e6c748e7097baed67739a891) Thanks [@G4brym](https://github.com/G4brym)! - Remove the gated Web Search binding and Wrangler command

  The unreleased search binding and its experimental command have been removed from Wrangler, Miniflare, and configuration APIs.

## 0.12.0

### Minor Changes

- [#15544](https://github.com/cloudflare/workers-sdk/pull/15544) [`3f42b10`](https://github.com/cloudflare/workers-sdk/commit/3f42b10a40d2b3aae1d8d5142ea0bc3ac58fa954) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Add standalone Container configuration to the experimental config API

  Container applications can now be declared with `defineContainer`, exported alongside Workers, and referenced directly from SQLite Durable Object exports. The new input and output schemas support the camel-cased Container configuration format and require output to use an image reference.

  Support currently only exists in the config package and has not been added to its consumers.

## 0.11.0

### Minor Changes

- [#15511](https://github.com/cloudflare/workers-sdk/pull/15511) [`9c60d14`](https://github.com/cloudflare/workers-sdk/commit/9c60d14c0e4cd9306a58c830023f5b43fe6ed054) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Enable referencing Worker configs directly in cross-Worker bindings

  `defineWorker` and `defineSettings` now return ordinary config objects, functions, or promises. Cross-Worker bindings can use a `defineWorker` result as their `worker`, preserving type inference while resolving and parsing the referenced config only once.

## 0.10.0

### Minor Changes

- [#15379](https://github.com/cloudflare/workers-sdk/pull/15379) [`ea28cc3`](https://github.com/cloudflare/workers-sdk/commit/ea28cc33e5d39031e9bf512e17f3a57cccbd3f46) Thanks [@ibbykhazanchi](https://github.com/ibbykhazanchi)! - Add query string redaction to Workers observability configuration

  Set `observability.redact_query_string` in `wrangler.json` or `observability.redactQueryString` in the experimental `cloudflare.config.ts` format to remove query strings from request URLs in logs and traces.

- [#15388](https://github.com/cloudflare/workers-sdk/pull/15388) [`10d6bfb`](https://github.com/cloudflare/workers-sdk/commit/10d6bfbaf0ab7466892f4d97af1301494ca71e37) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Support partial manifests in the experimental Build Output Specification

  Build output producers now declare whether their module inventory is complete. `readBuildOutput()` resolves partial manifests by discovering `.js`, `.mjs`, and `.map` files while preserving explicit module type overrides.

## 0.9.0

### Minor Changes

- [#15373](https://github.com/cloudflare/workers-sdk/pull/15373) [`3650d29`](https://github.com/cloudflare/workers-sdk/commit/3650d29f1cfcd6db103c25d22819e8fe41d592f3) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Rename Worker target fields from `workerName` to `worker`

  The experimental `@cloudflare/config` and Miniflare configuration APIs now use `worker` consistently for Worker, Durable Object, Workflow, dispatch namespace, and tail consumer targets.

## 0.8.0

### Minor Changes

- [#15326](https://github.com/cloudflare/workers-sdk/pull/15326) [`9fcb1c9`](https://github.com/cloudflare/workers-sdk/commit/9fcb1c9c0a8a0edee04675c4446cd88b34c85b8a) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Rename the settings config schema exports to the input/output convention

  `SettingsSchema` is now `InputSettingsSchema` and `ParsedSettingsConfig` is now `ParsedInputSettingsConfig`.

- [#15326](https://github.com/cloudflare/workers-sdk/pull/15326) [`9fcb1c9`](https://github.com/cloudflare/workers-sdk/commit/9fcb1c9c0a8a0edee04675c4446cd88b34c85b8a) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Record the selected mode in the Build Output Specification top-level `config.json`

  The mode a build was produced in is now written to `.cloudflare/output/v0/config.json` as a `mode` field, alongside the account and compliance settings.

- [#15318](https://github.com/cloudflare/workers-sdk/pull/15318) [`82d11fc`](https://github.com/cloudflare/workers-sdk/commit/82d11fca0c826ef54000e5fbe1dc87db73a5ef9c) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Consolidate development-only binding configuration under `dev`

  This experimental configuration now uses `dev.remote` for remote bindings and `dev.connectionString` for Hyperdrive. Miniflare's v5 binding configuration follows the same shape, and R2's local S3 credentials now share the `dev` object.

- [#15325](https://github.com/cloudflare/workers-sdk/pull/15325) [`7f66836`](https://github.com/cloudflare/workers-sdk/commit/7f668362bd5675afb95c1cb5128fad6aa092a430) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Reject conflicting destination restrictions in send-email bindings

  Send-email bindings now match Wrangler validation by allowing either `destinationAddress` or `allowedDestinationAddresses`, but not both. `allowedSenderAddresses` remains an independent restriction that can accompany either destination mode.

### Patch Changes

- [#15324](https://github.com/cloudflare/workers-sdk/pull/15324) [`ead8f69`](https://github.com/cloudflare/workers-sdk/commit/ead8f69e85efa758dd066b4d1cfc2fec406939dd) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Fix the inferred type of `ConfigExportsSchema` to reserve the `settings` key for settings configuration

  Parsed config exports now expose `settings` as a settings configuration while treating all other exports as Worker configurations. Validation continues to report specific errors when a settings configuration uses the wrong export name or the reserved name contains a Worker configuration, and now explains how to handle unsupported exports.

- [#15297](https://github.com/cloudflare/workers-sdk/pull/15297) [`acb14d0`](https://github.com/cloudflare/workers-sdk/commit/acb14d01d64f21f0f21c247da7c2fcb0557ebb3d) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Fix declaration emit for values returned by `defineSettings`

  Projects can now export a `defineSettings()` result while generating TypeScript declarations without encountering TS4023.

## 0.7.0

### Minor Changes

- [#14995](https://github.com/cloudflare/workers-sdk/pull/14995) [`59872c4`](https://github.com/cloudflare/workers-sdk/commit/59872c41d4417d9b8c2efddb4b35662453efcaae) Thanks [@ThomasRubini](https://github.com/ThomasRubini)! - Add `connect` trigger for raw sockets

  You can now configure a Worker to receive raw socket connections during `wrangler dev`, delivered directly to the Worker's `connect(socket, env, ctx)` handler:

  ```jsonc
  {
    "connect": [{ "protocol": "tcp", "port": 5432 }]
  }
  ```

  Each entry opens a listening socket on `127.0.0.1` (or the given `address`) that forwards incoming connections straight to the Worker, bypassing the local dev HTTP entry point. This requires the `experimental` compatibility flag. Only `"tcp"` is supported at the moment.

  `@cloudflare/config` also supports declaring this trigger via `triggers.connect(...)`, which lowers to the `connect` field above:

  ```ts
  import { defineWorker, triggers } from "@cloudflare/config";

  export default defineWorker({
    triggers: [
      triggers.connect({ protocol: "tcp", port: 5432, address: "127.0.0.1" }),
    ],
  });
  ```

- [#15130](https://github.com/cloudflare/workers-sdk/pull/15130) [`99a1f49`](https://github.com/cloudflare/workers-sdk/commit/99a1f49d7c037a25d4a19a3fe3054337e7201864) Thanks [@emily-shen](https://github.com/emily-shen)! - Add R2 local S3 credentials to the shared config binding shape

  R2 bindings now support `localDev.experimentalS3Credentials`, matching Wrangler's existing local S3 endpoint credentials configuration.

### Patch Changes

- [#15130](https://github.com/cloudflare/workers-sdk/pull/15130) [`99a1f49`](https://github.com/cloudflare/workers-sdk/commit/99a1f49d7c037a25d4a19a3fe3054337e7201864) Thanks [@emily-shen](https://github.com/emily-shen)! - Default local Analytics Engine dataset names in Miniflare

  Analytics Engine dataset bindings without an explicit `name` now fallback to the worker and binding name as a default.

- [#15130](https://github.com/cloudflare/workers-sdk/pull/15130) [`99a1f49`](https://github.com/cloudflare/workers-sdk/commit/99a1f49d7c037a25d4a19a3fe3054337e7201864) Thanks [@emily-shen](https://github.com/emily-shen)! - Remove unsupported `remote` configuration from Workflow bindings

  Workflow bindings no longer accept `remote` in configuration, as remote Workflow bindings have never actually been supported.

## 0.6.0

### Minor Changes

- [#15026](https://github.com/cloudflare/workers-sdk/pull/15026) [`6529f0c`](https://github.com/cloudflare/workers-sdk/commit/6529f0ca5ecda93f67efbaa72a7f9a9f8fd814bf) Thanks [@petebacondarwin](https://github.com/petebacondarwin)! - Add a `container` option to `exports.durableObject()`

  Live Durable Object exports can now attach a container by name, matching the new `container` field in the Wrangler configuration format:

  ```typescript
  import { defineWorker, exports } from "@cloudflare/config";

  export default defineWorker({
    name: "my-worker",
    compatibilityDate: "2026-07-01",
    exports: {
      MyContainerDO: exports.durableObject({
        storage: "sqlite",
        container: "my-container",
      }),
    },
  });
  ```

  Containers are only supported on the SQLite storage engine, so `container` is only offered alongside `storage: "sqlite"`. Passing it with `storage: "legacy-kv"` is a type error rather than something only caught on deploy:

  ```typescript
  exports.durableObject({
    storage: "legacy-kv",
    // Object literal may only specify known properties,
    // and 'container' does not exist in type '{ storage: "legacy-kv" }'
    container: "my-container",
  });
  ```

  This is an experimental feature: containers themselves are not yet configurable from `cloudflare.config.ts`, so the field is only useful once they are.

## 0.5.0

### Minor Changes

- [#14994](https://github.com/cloudflare/workers-sdk/pull/14994) [`2194f88`](https://github.com/cloudflare/workers-sdk/commit/2194f888e53a987ee12c75f1f58f5af287e3c8a3) Thanks [@emily-shen](https://github.com/emily-shen)! - Export binding and export schemas

  `@cloudflare/config` now exports individual binding and export schemas, plus `validateSingletonBindings`, for callers that need to compose the Worker config schema.

## 0.4.0

### Minor Changes

- [#14905](https://github.com/cloudflare/workers-sdk/pull/14905) [`b21eac2`](https://github.com/cloudflare/workers-sdk/commit/b21eac24878f060296915f198fae910268c465ef) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Move build output utils to new `@cloudflare/build-output-utils` package

## 0.3.0

### Minor Changes

- [#14724](https://github.com/cloudflare/workers-sdk/pull/14724) [`a50f73a`](https://github.com/cloudflare/workers-sdk/commit/a50f73a06bb7b078268ce9cebb4d1c16f79a3144) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Add a `settings` export to the experimental `cloudflare.config.ts` config

  Account-level settings (`accountId`, `complianceRegion`) now live in a dedicated, named `settings` export authored via `defineSettings`, rather than on the Worker config. A `cloudflare.config.ts` can export at most one `settings` object; the Worker itself is the `default` export.

  ```ts
  // cloudflare.config.ts
  import { defineSettings, defineWorker } from "wrangler/experimental-config";
  import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

  export const settings = defineSettings({
  	accountId: "<your-account-id>",
  });

  export default defineWorker({
  	name: "my-worker",
  	entrypoint,
  	compatibilityDate: "2026-05-18",
  });
  ```

  This is only used behind the experimental new-config path (`wrangler --experimental-new-config` and the `@cloudflare/vite-plugin` `experimental.newConfig` option).

## 0.2.1

### Patch Changes

- [#14707](https://github.com/cloudflare/workers-sdk/pull/14707) [`b38f494`](https://github.com/cloudflare/workers-sdk/commit/b38f494204e5e08e561b8f198ef928188e554868) Thanks [@emily-shen](https://github.com/emily-shen)! - Update zod to v4

## 0.2.0

### Minor Changes

- [#14689](https://github.com/cloudflare/workers-sdk/pull/14689) [`2cd84d4`](https://github.com/cloudflare/workers-sdk/commit/2cd84d455cfa174ff7264e94e678b6d2eb2a25e4) Thanks [@emily-shen](https://github.com/emily-shen)! - Publish `@cloudflare/config` package

  `@cloudflare/config` is now published as a standalone package. Previously, its exports (`InputWorkerSchema`, `OutputWorkerSchema`, `convertToWranglerConfig`, and related types) were re-exported through `@cloudflare/deploy-helpers`. Consumers should import directly from `@cloudflare/config` instead.

  `@cloudflare/deploy-helpers` no longer re-exports `@cloudflare/config` symbols.
