# @cloudflare/codemods

## 0.13.3

### Patch Changes

- [#17866](https://github.com/cloudflare/workers-sdk/pull/17866) [`acc1aba`](https://github.com/cloudflare/workers-sdk/commit/acc1aba9c1f0515ade1b228ed4c7f6ad8480c539) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-23
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.13.2

### Patch Changes

- [#17786](https://github.com/cloudflare/workers-sdk/pull/17786) [`3bdbd5a`](https://github.com/cloudflare/workers-sdk/commit/3bdbd5ad0e7918c0761dab8abec2fe9f8687bf3a) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-17
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.13.1

### Patch Changes

- [#17661](https://github.com/cloudflare/workers-sdk/pull/17661) [`4b4d0a7`](https://github.com/cloudflare/workers-sdk/commit/4b4d0a7a982c1fc38117d27ec887455faee5a4fb) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-14
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17722](https://github.com/cloudflare/workers-sdk/pull/17722) [`11d699e`](https://github.com/cloudflare/workers-sdk/commit/11d699eaec491c69e668bee768968675916a812f) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-16
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.13.0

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

### Patch Changes

- [#17558](https://github.com/cloudflare/workers-sdk/pull/17558) [`1b0449f`](https://github.com/cloudflare/workers-sdk/commit/1b0449fc169fd894aa01eebba9543ea26720ffeb) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-09
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17633](https://github.com/cloudflare/workers-sdk/pull/17633) [`82b7299`](https://github.com/cloudflare/workers-sdk/commit/82b7299dcbd1f3c7df611b7942919365d010609e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-10
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.12.1

### Patch Changes

- [#17510](https://github.com/cloudflare/workers-sdk/pull/17510) [`6e3a7dc`](https://github.com/cloudflare/workers-sdk/commit/6e3a7dcbf2afc5423def3080cca064da3a8b6d68) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-08
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.12.0

### Minor Changes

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

- [#17463](https://github.com/cloudflare/workers-sdk/pull/17463) [`af3353f`](https://github.com/cloudflare/workers-sdk/commit/af3353ff08733dac87d3e3d97f8452774f7fddd8) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Install the stable Vite plugin v2 when setting up or migrating a project for `cf`

  Automatic configuration and the Wrangler-to-`cf` migration now install `@cloudflare/vite-plugin@^2.0.0` instead of `^2.0.0-rc.0`. The migration now treats an installed 2.0.0 release candidate as outdated and upgrades it to a stable release.

- [#17450](https://github.com/cloudflare/workers-sdk/pull/17450) [`bf8dcea`](https://github.com/cloudflare/workers-sdk/commit/bf8dceaef3712387599766a8d40fbfbde71b4755) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-07

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.11.3

### Patch Changes

- [#17377](https://github.com/cloudflare/workers-sdk/pull/17377) [`ce261ba`](https://github.com/cloudflare/workers-sdk/commit/ce261ba7aa4a615e92368d780ef5dc9f021d6a6e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-02

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17410](https://github.com/cloudflare/workers-sdk/pull/17410) [`cf49002`](https://github.com/cloudflare/workers-sdk/commit/cf49002afb4439475cdc864f589e5a9cddfd3aa1) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-03

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.11.2

### Patch Changes

- [#17334](https://github.com/cloudflare/workers-sdk/pull/17334) [`265616b`](https://github.com/cloudflare/workers-sdk/commit/265616b3d5df034f0ee53faa7a8cb6279e349f6e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-01

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.11.1

### Patch Changes

- [#17284](https://github.com/cloudflare/workers-sdk/pull/17284) [`5b6e6bf`](https://github.com/cloudflare/workers-sdk/commit/5b6e6bf27a5f3e2d5e16c09b7185f906bc55e7b4) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-29

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17238](https://github.com/cloudflare/workers-sdk/pull/17238) [`8ffd9b3`](https://github.com/cloudflare/workers-sdk/commit/8ffd9b3de00260e8620eebfcbab586f5fb90a782) Thanks [@edmundhung](https://github.com/edmundhung)! - Only ask about a Wrangler assets directory that Vite won't deploy

  Migrating to the Vite bundler always left a required TODO for `assets.directory`, although Vite deploys its build output and public folder. The TODO now only appears for another folder, and says how to make Vite deploy it.

## 0.11.0

### Minor Changes

- [#17222](https://github.com/cloudflare/workers-sdk/pull/17222) [`89bc2d5`](https://github.com/cloudflare/workers-sdk/commit/89bc2d562ee0fb30f70e0577e338a8234d503fcb) Thanks [@edmundhung](https://github.com/edmundhung)! - Move the `convertWranglerConfig` entry point to `@cloudflare/autoconfig/wrangler-to-cf`

  Import `convertWranglerConfig` from `@cloudflare/autoconfig/wrangler-to-cf` instead of `@cloudflare/codemods/wrangler-to-cf`. The `wrangler-to-cf` codemod works as before.

## 0.10.0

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

## 0.9.1

### Patch Changes

- [#17070](https://github.com/cloudflare/workers-sdk/pull/17070) [`657179d`](https://github.com/cloudflare/workers-sdk/commit/657179d3d707a244038168675292b288e0a1f4ef) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-23

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.9.0

### Minor Changes

- [#17068](https://github.com/cloudflare/workers-sdk/pull/17068) [`aabe9f5`](https://github.com/cloudflare/workers-sdk/commit/aabe9f5316917832c540dc19df8cfbcfe76753b5) Thanks [@cpojer](https://github.com/cpojer)! - Export the Wrangler config converter from `@cloudflare/codemods/wrangler-to-cf`

  Tools that already hold a parsed Wrangler configuration can now convert it to the cf configuration in memory with `convertWranglerConfig`, instead of writing a `wrangler.json` and running `migrateWranglerToCf` on it. The new entry point loads only the converter, not the codemod runner.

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

## 0.8.2

### Patch Changes

- [#17003](https://github.com/cloudflare/workers-sdk/pull/17003) [`3595295`](https://github.com/cloudflare/workers-sdk/commit/3595295869341f8c6e7ec369e24181e8bb95e20c) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-18

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#14578](https://github.com/cloudflare/workers-sdk/pull/14578) [`6750663`](https://github.com/cloudflare/workers-sdk/commit/67506630c514912ad02d74c44a3b30c959e9a9f3) Thanks [@penalosa](https://github.com/penalosa)! - Fix `Dynamic require` errors when importing packages from ES modules

  Importing these packages in a Node.js ES module could fail with `Dynamic require of "..." is not supported` when a dependency loaded a Node.js built-in. These imports now work without requiring a CommonJS wrapper.

## 0.8.1

### Patch Changes

- [#16974](https://github.com/cloudflare/workers-sdk/pull/16974) [`77b5ca7`](https://github.com/cloudflare/workers-sdk/commit/77b5ca764e55c936137442b918aa32e7bafb8666) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-17

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.8.0

### Minor Changes

- [#16246](https://github.com/cloudflare/workers-sdk/pull/16246) [`349fc4e`](https://github.com/cloudflare/workers-sdk/commit/349fc4e7443aa744cbe129f84f28571bf8625155) Thanks [@leostera](https://github.com/leostera)! - Start local Workflows from Artifacts events

  Declare Artifacts events on `exports.workflow({ name, events })` in `cloudflare.config.ts` to start the owning Workflow locally in `cf`, Vite, and Workers Vitest. Wrangler configurations continue to use `triggers.events`. Native config conversion derives those targets from the Workflow export, and `cf migrate` attaches existing event subscriptions to their matching Workflow exports.

  Local Artifacts namespaces publish the documented `cf.artifacts.*` messages for repository create, import, fork, and delete operations and token creation and revocation. Successful create, import, and fork operations also publish the initial token-created event. Delivery follows the committed mutation, is unordered, and does not fail the repository operation if a destination rejects it. Push, clone, and fetch events are not yet published locally. This feature does not provide local Artifacts-to-queue subscriptions.

### Patch Changes

- [#16907](https://github.com/cloudflare/workers-sdk/pull/16907) [`0bf81ac`](https://github.com/cloudflare/workers-sdk/commit/0bf81ac16041a1f47f5474f7d6f5b0da6160f76b) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Generate the release candidate `@cloudflare/config` field names in `wrangler-to-cf`

  The codemod now writes:

  - `first_party_worker` as `experimental.firstPartyWorker`
  - Pipelines bindings as `bindings.pipeline({ streamId })`
  - K2 bindings as `bindings.k2({ id })`
  - the Analytics SQL binding as `bindings.analyticsSql()`

  A Pipelines binding that uses the deprecated `pipeline` field gets a `STREAM_ID` placeholder and a follow-up asking for the stream ID, because that field names a legacy pipeline, which `@cloudflare/config` doesn't support.

- [#16921](https://github.com/cloudflare/workers-sdk/pull/16921) [`6785363`](https://github.com/cloudflare/workers-sdk/commit/6785363bc2d9b7cda463d8cc71765c4780f8d64d) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Install the Vite plugin release candidate in `wrangler-to-cf`

  The Wrangler-to-cf migration now installs `@cloudflare/vite-plugin@^2.0.0-rc.0` instead of the `beta` dist tag, which no longer receives new releases. It upgrades projects whose plugin is declared as a dist tag or resolves to a version older than the release candidate, since earlier betas don't support the generated configuration. The range also covers the stable v2 releases, so the migration no longer rewrites `package.json` to a dist tag after installing.

- [#16946](https://github.com/cloudflare/workers-sdk/pull/16946) [`e97c9f8`](https://github.com/cloudflare/workers-sdk/commit/e97c9f8bd2cdbd15faf402b146582e49d65dd1a7) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-16

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.7.8

### Patch Changes

- [#16849](https://github.com/cloudflare/workers-sdk/pull/16849) [`3cea40b`](https://github.com/cloudflare/workers-sdk/commit/3cea40b078519222db432b5edf827ddc3e629a2a) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-12

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16886](https://github.com/cloudflare/workers-sdk/pull/16886) [`63eb6da`](https://github.com/cloudflare/workers-sdk/commit/63eb6daa0eda348e1f9e86a506cfd80d104a1e28) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-13

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16864](https://github.com/cloudflare/workers-sdk/pull/16864) [`3b1b408`](https://github.com/cloudflare/workers-sdk/commit/3b1b40832ac323de709001d9cc3823517b988985) Thanks [@MattieTK](https://github.com/MattieTK)! - Fix packages with nested `package.json` files missing from deploy metadata

  Packages such as `hono`, `stripe` and `@modelcontextprotocol/sdk` were silently omitted from the package dependency metadata reported during `wrangler deploy` and `wrangler versions upload`. These packages are now included with their installed versions. Autoconfig and codemods also detect their installed versions correctly.

## 0.7.7

### Patch Changes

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

## 0.7.6

### Patch Changes

- [#16810](https://github.com/cloudflare/workers-sdk/pull/16810) [`cdc970b`](https://github.com/cloudflare/workers-sdk/commit/cdc970b7bd39dcd42af65bdadab7c38ce0b409fb) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-10

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.7.5

### Patch Changes

- [#16746](https://github.com/cloudflare/workers-sdk/pull/16746) [`abf924e`](https://github.com/cloudflare/workers-sdk/commit/abf924ee1820b4af139f21dffc877eaf6122c056) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-06

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16792](https://github.com/cloudflare/workers-sdk/pull/16792) [`de10016`](https://github.com/cloudflare/workers-sdk/commit/de100160f243451355480e8f815d0f7d4b3ec8b9) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-09

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16037](https://github.com/cloudflare/workers-sdk/pull/16037) [`34ba494`](https://github.com/cloudflare/workers-sdk/commit/34ba49426cbc0ae39fb6c62f62659e7898bf9112) Thanks [@NuroDev](https://github.com/NuroDev)! - Infer Durable Object exports from Wrangler migration history in `cf migrate`

  The codemod now preserves SQLite and legacy KV storage, renames, and deletions as export lifecycle declarations, including combined operations within a single migration. Supported Durable Object bindings and explicit exports no longer require manual review. Follow-ups identify local classes without a live export and classes whose storage cannot be determined from migration history. Transfers retain their source and destination details in a blocking follow-up that distinguishes completed transfers from pending transfers requiring coordination with the source Worker.

## 0.7.4

### Patch Changes

- [#16700](https://github.com/cloudflare/workers-sdk/pull/16700) [`dc35efb`](https://github.com/cloudflare/workers-sdk/commit/dc35efbd3cdfe67b3ef972c75b8faae65dfed195) Thanks [@cjol](https://github.com/cjol)! - Bump bundled `brace-expansion` to pick up security fixes

  These packages bundle `brace-expansion` (a dependency of `minimatch`), and the bundled versions were affected by published advisories. The bundles now include `brace-expansion` 2.1.7 (from 2.0.1) and 5.0.12 (from 5.0.5). Normal glob patterns expand as before; only the pathological patterns targeted by the advisories are handled differently.

- [#16700](https://github.com/cloudflare/workers-sdk/pull/16700) [`dc35efb`](https://github.com/cloudflare/workers-sdk/commit/dc35efbd3cdfe67b3ef972c75b8faae65dfed195) Thanks [@cjol](https://github.com/cjol)! - Bump bundled `minimatch` from 5.1.6 to 5.1.9 to pick up security fixes

  These packages bundle `minimatch`, and 5.1.6 is affected by published ReDoS advisories. Version 5.1.9 includes the fixes. 5.1.8 is skipped because it broke recursive `**` matching, which D1's `migrations_pattern` relies on.

- [#16695](https://github.com/cloudflare/workers-sdk/pull/16695) [`b2061f4`](https://github.com/cloudflare/workers-sdk/commit/b2061f40f812d8888b461f68506552b58f8e468b) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-04

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.7.3

### Patch Changes

- [#16670](https://github.com/cloudflare/workers-sdk/pull/16670) [`b14b9dc`](https://github.com/cloudflare/workers-sdk/commit/b14b9dcc360d1e05bb29a87287624603c2c60815) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-03

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.7.2

### Patch Changes

- [#16642](https://github.com/cloudflare/workers-sdk/pull/16642) [`d38cb02`](https://github.com/cloudflare/workers-sdk/commit/d38cb020c1540f61126657d0ae077972c0e23b67) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-02

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.7.1

### Patch Changes

- [#16635](https://github.com/cloudflare/workers-sdk/pull/16635) [`76e18a8`](https://github.com/cloudflare/workers-sdk/commit/76e18a8fb42ac9df45e052c8c2d8747873fb1286) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-01

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.7.0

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

## 0.6.1

### Patch Changes

- [#16403](https://github.com/cloudflare/workers-sdk/pull/16403) [`5f82a56`](https://github.com/cloudflare/workers-sdk/commit/5f82a5699d3e5a58c3218c7c375d780d54cadf4e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-10-22

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#16437](https://github.com/cloudflare/workers-sdk/pull/16437) [`e651d7c`](https://github.com/cloudflare/workers-sdk/commit/e651d7c0dd8e171dcc1820679f9f46601971d876) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-10-23

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

## 0.6.0

### Minor Changes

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

## 0.5.1

### Patch Changes

- [#16240](https://github.com/cloudflare/workers-sdk/pull/16240) [`1a0e1a4`](https://github.com/cloudflare/workers-sdk/commit/1a0e1a4efb17ce6e2e02845e6682bb1748633289) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Explain how to preserve dependency metadata opt-outs when migrating to cf

  Wrangler configurations with `dependencies_instrumentation.enabled` set to `false` now receive a migration follow-up directing them to `CLOUDFLARE_DEPENDENCIES_INSTRUMENTATION=false`. Package exclusion lists remain required follow-up work because the environment variable controls dependency metadata as a whole.

## 0.5.0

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

## 0.4.2

### Patch Changes

- [#16143](https://github.com/cloudflare/workers-sdk/pull/16143) [`271ac8e`](https://github.com/cloudflare/workers-sdk/commit/271ac8e3fe67e350c4c9a5927c2f981ba320f134) Thanks [@cpojer](https://github.com/cpojer)! - Share bundled dependencies between the CLI and library entry points

  Build both entry points together to avoid shipping the same migration implementation and dependencies twice. The CLI command and public library exports remain unchanged.

## 0.4.1

### Patch Changes

- [#16016](https://github.com/cloudflare/workers-sdk/pull/16016) [`f025bbf`](https://github.com/cloudflare/workers-sdk/commit/f025bbfddcdab0193bffffc9fe5a9bf143f2fa65) Thanks [@Ankcorn](https://github.com/Ankcorn)! - Add `bindings.analytics()` as the preferred name for Analytics SQL bindings and deprecate `bindings.analyticsSQL()`.

- [#15991](https://github.com/cloudflare/workers-sdk/pull/15991) [`b4f6054`](https://github.com/cloudflare/workers-sdk/commit/b4f6054d2f5d9f63f5ab9eb544637d75b2346f59) Thanks [@NuroDev](https://github.com/NuroDev)! - Use the default type generation behavior in projects migrated by `cf migrate`.

  Wrangler projects without `dev.generate_types: false` no longer get a `wrangler.config.ts` solely for a redundant type setting. An explicit opt-out still emits `types.generate: false`, and other Wrangler tooling still produces a config when needed.

- [#15946](https://github.com/cloudflare/workers-sdk/pull/15946) [`1d38b36`](https://github.com/cloudflare/workers-sdk/commit/1d38b36bc57705c1417aa7408aa049cb220eb125) Thanks [@NuroDev](https://github.com/NuroDev)! - Upgrade Wrangler dependencies to a version supported by `cf dev` when Wrangler-to-cf migration generates `wrangler.config.ts`.

  Affected projects receive the latest Wrangler release and an updated lockfile through their existing package manager. Compatible workspace links and existing dependency sections are preserved, and `--no-install` and `--dry-run` avoid package installation.

- [#15947](https://github.com/cloudflare/workers-sdk/pull/15947) [`969f760`](https://github.com/cloudflare/workers-sdk/commit/969f7603f03cb68c1cb7df476e3c67c317852132) Thanks [@NuroDev](https://github.com/NuroDev)! - Upgrade the Vite plugin when migrating a Wrangler project to cf with Vite

  Vite migrations now install `@cloudflare/vite-plugin@beta`, keep the `beta` dist tag in `package.json`, and update the project's lockfile when the existing version is unsupported. Compatible installations remain unchanged, and Wrangler migrations do not update the plugin.

- [#15990](https://github.com/cloudflare/workers-sdk/pull/15990) [`22dbde6`](https://github.com/cloudflare/workers-sdk/commit/22dbde63a5726ba5d17c15270db0b11b50122b79) Thanks [@NuroDev](https://github.com/NuroDev)! - Avoid a manual migration TODO when an R2 binding uses the same production and preview bucket name.

  `cf migrate` now requests manual review only when the preview bucket name differs from the production bucket name.

## 0.4.0

### Minor Changes

- [#15927](https://github.com/cloudflare/workers-sdk/pull/15927) [`7a18975`](https://github.com/cloudflare/workers-sdk/commit/7a1897555f2cda3c0b928110808dbfdab819e7d9) Thanks [@oddharsh](https://github.com/oddharsh)! - Migrate Workflow bindings in `cf migrate`

  The `wrangler-to-cf` codemod now converts `workflows` entries to `bindings.workflow(...)` instead of dropping them, and adds an `exports.workflow(...)` entry, with its settings, for each Workflow the Worker defines itself. It also writes `defaultRetention` in camelCase, which the new config requires. `cf migrate` is in beta.

## 0.3.0

### Minor Changes

- [#15685](https://github.com/cloudflare/workers-sdk/pull/15685) [`b9f1cdc`](https://github.com/cloudflare/workers-sdk/commit/b9f1cdc198533687f6b64ce72499a3ca04b2bf85) Thanks [@Ankcorn](https://github.com/Ankcorn)! - Add native support for the Analytics SQL binding

  Declare the zero-configuration binding in `wrangler.json` with `"analytics": { "binding": "ANALYTICS" }`. Wrangler uploads the `analytics` binding type and proxies it to the remote service during local development, so `wrangler dev` can call the binding without `unsafe.bindings`.

- [#15948](https://github.com/cloudflare/workers-sdk/pull/15948) [`a0712e5`](https://github.com/cloudflare/workers-sdk/commit/a0712e578e45908ed5e46235828a434b49cf8f22) Thanks [@akoval-cf](https://github.com/akoval-cf)! - Migrate beta K2 producer bindings in the `wrangler-to-cf` codemod

  `k2` entries in a Wrangler configuration file are converted to `bindings.k2({ stream })`. A `remote` setting is carried over as `dev.remote`.

## 0.2.1

### Patch Changes

- [#15894](https://github.com/cloudflare/workers-sdk/pull/15894) [`bfe108c`](https://github.com/cloudflare/workers-sdk/commit/bfe108cd842f76538047409d48904076515dc3ce) Thanks [@MattieTK](https://github.com/MattieTK)! - Stop blocking Vite migrations on `upload_source_maps`

  The `wrangler-to-cf` codemod previously treated any `upload_source_maps` setting as unsupported Wrangler tooling when the Vite bundler was selected, which added a migration guard to `cloudflare.config.ts`. It now reports non-blocking guidance instead, because `cf deploy` uploads any Worker source maps included in the build output. For `upload_source_maps: true`, the guidance says to enable `build.sourcemap` for the Worker's Vite environment. For `upload_source_maps: false`, it says to keep that setting disabled.

- [#15894](https://github.com/cloudflare/workers-sdk/pull/15894) [`bfe108c`](https://github.com/cloudflare/workers-sdk/commit/bfe108cd842f76538047409d48904076515dc3ce) Thanks [@MattieTK](https://github.com/MattieTK)! - Report an unmigrated Vite assets directory once

  Vite migrations previously reported `assets.directory` both as Wrangler tooling and as a separate assets follow-up. The codemod now reports only the assets-specific follow-up, which includes a documentation link.

## 0.2.0

### Minor Changes

- [#15782](https://github.com/cloudflare/workers-sdk/pull/15782) [`ae21b5e`](https://github.com/cloudflare/workers-sdk/commit/ae21b5e3e183fff028618eed8e8a7b3eb5afb75f) Thanks [@NuroDev](https://github.com/NuroDev)! - Require a clean Git worktree before running codemods

  Codemods now stop before changing files when the target Git worktree contains staged, unstaged, or untracked changes. Pass `--force` to bypass this safety check.

- [#15784](https://github.com/cloudflare/workers-sdk/pull/15784) [`809978d`](https://github.com/cloudflare/workers-sdk/commit/809978dbd1ba4aa9ef3bc62dd7495b88478c5bd8) Thanks [@NuroDev](https://github.com/NuroDev)! - Add a public module entrypoint for programmatic codemod APIs

  The package now exports `runCodemod` with its context and result types for programmatic use.

- [#15851](https://github.com/cloudflare/workers-sdk/pull/15851) [`74a520e`](https://github.com/cloudflare/workers-sdk/commit/74a520ea55c56e8f61764bfdcff1c5aceabcfefd) Thanks [@NuroDev](https://github.com/NuroDev)! - Add a Wrangler-to-cf configuration migration

  The new `wrangler-to-cf` codemod and `migrateWranglerToCf()` API write `cloudflare.config.ts`, preserve supported environments and bindings, and report manual follow-up work without reading secret files. Wrangler-specific tooling can optionally be written to `wrangler.config.ts` for projects that retain Wrangler's bundler.

### Patch Changes

- [#15851](https://github.com/cloudflare/workers-sdk/pull/15851) [`74a520e`](https://github.com/cloudflare/workers-sdk/commit/74a520ea55c56e8f61764bfdcff1c5aceabcfefd) Thanks [@NuroDev](https://github.com/NuroDev)! - Preserve top-level Wrangler tooling settings when migrating named environments

  Named-environment values for top-level-only fields are ignored by Wrangler. The migration now retains top-level settings for every generated mode instead of converting invalid overrides into mode-specific behavior.

- [#15870](https://github.com/cloudflare/workers-sdk/pull/15870) [`8c4b8a3`](https://github.com/cloudflare/workers-sdk/commit/8c4b8a3ee8d2f6cc6df96338ee819d25a10a7394) Thanks [@dario-piotrowicz](https://github.com/dario-piotrowicz)! - Keep Node.js ESM packages working when consumers rebundle them as CommonJS

  Node.js-targeted ESM bundles now provide a real `require` implementation for bundled CommonJS dependencies. This avoids downstream patches for dynamic require calls and keeps the packages usable when a consumer rebundles them to CommonJS.

## 0.1.0

### Minor Changes

- [#14690](https://github.com/cloudflare/workers-sdk/pull/14690) [`d81fae7`](https://github.com/cloudflare/workers-sdk/commit/d81fae7487abee539d985c348dddf39bca3196f7) Thanks [@penalosa](https://github.com/penalosa)! - Add a central CLI for Cloudflare codemods

  Run a codemod by name, e.g. `npx @cloudflare/codemods vitest:v3-to-v4`. The initial migrations cover Vitest v3 to v4 configuration (`vitest:v3-to-v4`) and the `@cloudflare/vitest-pool-workers` to `@cloudflare/vitest-plugin` v1 rename (`vitest:pool-workers-to-vitest-plugin`). The existing Vitest transform now lives in this dedicated package.
