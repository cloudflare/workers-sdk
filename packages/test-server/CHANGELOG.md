# @cloudflare/test-server

## 0.3.3

### Patch Changes

- [#17866](https://github.com/cloudflare/workers-sdk/pull/17866) [`acc1aba`](https://github.com/cloudflare/workers-sdk/commit/acc1aba9c1f0515ade1b228ed4c7f6ad8480c539) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-23
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.
- Updated dependencies [[`acc1aba`](https://github.com/cloudflare/workers-sdk/commit/acc1aba9c1f0515ade1b228ed4c7f6ad8480c539), [`acc1aba`](https://github.com/cloudflare/workers-sdk/commit/acc1aba9c1f0515ade1b228ed4c7f6ad8480c539), [`22d6e6d`](https://github.com/cloudflare/workers-sdk/commit/22d6e6d40ff236ef345adfe232043c8ee93735d5), [`9ef6f5f`](https://github.com/cloudflare/workers-sdk/commit/9ef6f5f5aa3176c5ce3800724f1affce6029d5cc), [`f6b0459`](https://github.com/cloudflare/workers-sdk/commit/f6b0459f8873115869248c14c3f6e3ddee627322)]:
  - @cloudflare/build-output-utils@1.0.6
  - @cloudflare/config@1.3.2
  - miniflare@5.20261223.0

## 0.3.2

### Patch Changes

- Updated dependencies [[`2a8bb63`](https://github.com/cloudflare/workers-sdk/commit/2a8bb63ff119373b3be0990eede89b595deff059), [`af7b95e`](https://github.com/cloudflare/workers-sdk/commit/af7b95e2f22e876811c3cdde9c618131ecc2e93b), [`b185b05`](https://github.com/cloudflare/workers-sdk/commit/b185b05af71e1b4d8fbcc635d6c668251b4c8a64)]:
  - miniflare@5.20261217.1

## 0.3.1

### Patch Changes

- [#17786](https://github.com/cloudflare/workers-sdk/pull/17786) [`3bdbd5a`](https://github.com/cloudflare/workers-sdk/commit/3bdbd5ad0e7918c0761dab8abec2fe9f8687bf3a) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-17
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.
- Updated dependencies [[`3bdbd5a`](https://github.com/cloudflare/workers-sdk/commit/3bdbd5ad0e7918c0761dab8abec2fe9f8687bf3a), [`3bdbd5a`](https://github.com/cloudflare/workers-sdk/commit/3bdbd5ad0e7918c0761dab8abec2fe9f8687bf3a), [`f11045e`](https://github.com/cloudflare/workers-sdk/commit/f11045e23de2710f9dcd5ac5c33cca600585d3b4), [`8bad1d5`](https://github.com/cloudflare/workers-sdk/commit/8bad1d5d2c47e824095dc6121e0224e6aa922ea0)]:
  - @cloudflare/build-output-utils@1.0.5
  - @cloudflare/config@1.3.1
  - miniflare@5.20261217.0

## 0.3.0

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
- Updated dependencies [[`dd77839`](https://github.com/cloudflare/workers-sdk/commit/dd7783998bb70dd441e461d7392c9d20fb330fe6), [`4b4d0a7`](https://github.com/cloudflare/workers-sdk/commit/4b4d0a7a982c1fc38117d27ec887455faee5a4fb), [`11d699e`](https://github.com/cloudflare/workers-sdk/commit/11d699eaec491c69e668bee768968675916a812f), [`4b4d0a7`](https://github.com/cloudflare/workers-sdk/commit/4b4d0a7a982c1fc38117d27ec887455faee5a4fb), [`11d699e`](https://github.com/cloudflare/workers-sdk/commit/11d699eaec491c69e668bee768968675916a812f), [`001bb80`](https://github.com/cloudflare/workers-sdk/commit/001bb80346cae919ac6925ff865cf93bb2d67ca9), [`f168f9c`](https://github.com/cloudflare/workers-sdk/commit/f168f9c54498731558f945451ebd1e103cb15609)]:
  - miniflare@5.20261216.0
  - @cloudflare/build-output-utils@1.0.4
  - @cloudflare/config@1.3.0

## 0.2.1

### Patch Changes

- Updated dependencies [[`298cfd5`](https://github.com/cloudflare/workers-sdk/commit/298cfd5e1d238393a38f61d1cee311608aa3fe89)]:
  - miniflare@5.20261210.1
  - @cloudflare/build-output-utils@1.0.3
  - @cloudflare/config@1.2.0

## 0.2.0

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

- [#17254](https://github.com/cloudflare/workers-sdk/pull/17254) [`6a72be1`](https://github.com/cloudflare/workers-sdk/commit/6a72be19f9b32850d88b8243188d0e5379500012) Thanks [@edmundhung](https://github.com/edmundhung)! - Add a `containers` option to run tests without Docker
  
  Builds with Containers needed Docker to run in a test server. Turn off all local Containers with:
  
  ```ts
  createTestServer({ containers: false, workers });
  ```
  
  Durable Objects that use a Container, including those of test-only Workers, still run, but `ctx.container` is `undefined`.

- [#17523](https://github.com/cloudflare/workers-sdk/pull/17523) [`3cd2bc4`](https://github.com/cloudflare/workers-sdk/commit/3cd2bc42f4608b86cea4142324bdf2fa4808b56b) Thanks [@edmundhung](https://github.com/edmundhung)! - Add a `remoteBindings` option to `createTestServer()` to disable remote bindings
  
  ```ts
  const server = createTestServer({
  	workers: [{ projectDir: "./" }],
  	remoteBindings: false,
  });
  ```
  
  This lets you test application logic without Cloudflare credentials. Bindings that run locally, such as KV, D1 and R2, use local storage instead of their remote resources, and calls to bindings that only run remotely, such as AI and Vectorize, throw an error.

### Patch Changes

- [#17558](https://github.com/cloudflare/workers-sdk/pull/17558) [`1b0449f`](https://github.com/cloudflare/workers-sdk/commit/1b0449fc169fd894aa01eebba9543ea26720ffeb) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-09
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17633](https://github.com/cloudflare/workers-sdk/pull/17633) [`82b7299`](https://github.com/cloudflare/workers-sdk/commit/82b7299dcbd1f3c7df611b7942919365d010609e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-10
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17527](https://github.com/cloudflare/workers-sdk/pull/17527) [`04803f8`](https://github.com/cloudflare/workers-sdk/commit/04803f8075b4d1ea1e1f274c0ec015e69e05bd6e) Thanks [@workers-devprod](https://github.com/workers-devprod)! - Only treat a 302 to an `https://<team>.cloudflareaccess.com` URL as a Cloudflare Access redirect
  
  Cloudflare Access detection checked whether the redirect's `Location` header merely contained `cloudflareaccess.com`, so lookalike hosts such as `team.cloudflareaccess.com.example.test`, or unrelated URLs mentioning the Access domain in their path or query string, were mistaken for Access. The `Location` is now parsed and its hostname must be a Cloudflare Access team domain served over HTTPS.
- Updated dependencies [[`a21ab10`](https://github.com/cloudflare/workers-sdk/commit/a21ab10a8d3d64c2df48b01b91d052769e0191a2), [`1cbe847`](https://github.com/cloudflare/workers-sdk/commit/1cbe8475d29f83c91099b04ff8fafa5cfa5aa5b8), [`1b0449f`](https://github.com/cloudflare/workers-sdk/commit/1b0449fc169fd894aa01eebba9543ea26720ffeb), [`82b7299`](https://github.com/cloudflare/workers-sdk/commit/82b7299dcbd1f3c7df611b7942919365d010609e), [`1b0449f`](https://github.com/cloudflare/workers-sdk/commit/1b0449fc169fd894aa01eebba9543ea26720ffeb), [`82b7299`](https://github.com/cloudflare/workers-sdk/commit/82b7299dcbd1f3c7df611b7942919365d010609e), [`34a38a1`](https://github.com/cloudflare/workers-sdk/commit/34a38a170c889d7bc648210bfd332a4026f4208d), [`f0ba42b`](https://github.com/cloudflare/workers-sdk/commit/f0ba42b0c409f1dd9945e3d96662c9973059b652), [`32ed580`](https://github.com/cloudflare/workers-sdk/commit/32ed5807cbe95f13311b3d40a304e144a13aad51), [`ace5dc3`](https://github.com/cloudflare/workers-sdk/commit/ace5dc390318466bcf08ca82666ac564a7f034c9), [`377d49e`](https://github.com/cloudflare/workers-sdk/commit/377d49e5f847086c32d39e9eaf47349225db12ff), [`b259da3`](https://github.com/cloudflare/workers-sdk/commit/b259da316c1869eadbc88efc5b5fab2c8fb110f8), [`32ed580`](https://github.com/cloudflare/workers-sdk/commit/32ed5807cbe95f13311b3d40a304e144a13aad51), [`4bdaacb`](https://github.com/cloudflare/workers-sdk/commit/4bdaacb4b8dd9ed85df1b3b2ff3653758be82178), [`af31bb3`](https://github.com/cloudflare/workers-sdk/commit/af31bb339e1f9fbe12581160fcde973991ff8f36)]:
  - miniflare@5.20261210.0
  - @cloudflare/config@1.2.0
  - @cloudflare/build-output-utils@1.0.3

## 0.1.8

### Patch Changes

- Updated dependencies [[`f67517f`](https://github.com/cloudflare/workers-sdk/commit/f67517f110001c5d0273666b3da446a1e7e86956), [`26dd075`](https://github.com/cloudflare/workers-sdk/commit/26dd0757009600601694c8ab999c5ce9f15a8e6a), [`4b495b6`](https://github.com/cloudflare/workers-sdk/commit/4b495b6e1eb8fcee930aae8cd59ab17843249e0c), [`a0027ad`](https://github.com/cloudflare/workers-sdk/commit/a0027ad45c2d51af34bb2397abe30c56bc7db30e)]:
  - miniflare@5.20261208.1
  - @cloudflare/config@1.1.1
  - @cloudflare/build-output-utils@1.0.2

## 0.1.7

### Patch Changes

- [#17510](https://github.com/cloudflare/workers-sdk/pull/17510) [`6e3a7dc`](https://github.com/cloudflare/workers-sdk/commit/6e3a7dcbf2afc5423def3080cca064da3a8b6d68) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-08
  
  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.
- Updated dependencies [[`6e3a7dc`](https://github.com/cloudflare/workers-sdk/commit/6e3a7dcbf2afc5423def3080cca064da3a8b6d68), [`6e3a7dc`](https://github.com/cloudflare/workers-sdk/commit/6e3a7dcbf2afc5423def3080cca064da3a8b6d68), [`5a5662a`](https://github.com/cloudflare/workers-sdk/commit/5a5662ada4f6d7c169aa2e0cee6bded00e604ef5), [`224c67b`](https://github.com/cloudflare/workers-sdk/commit/224c67ba0878b2208585ed590757426872aca3b3), [`74757e2`](https://github.com/cloudflare/workers-sdk/commit/74757e2953110351b5f5fe5f804dd3bcfa40b116), [`5a5662a`](https://github.com/cloudflare/workers-sdk/commit/5a5662ada4f6d7c169aa2e0cee6bded00e604ef5), [`4f21146`](https://github.com/cloudflare/workers-sdk/commit/4f21146bb1ba4c1c52bb64e143e35e8beab04f3f)]:
  - @cloudflare/build-output-utils@1.0.1
  - @cloudflare/config@1.1.0
  - miniflare@5.20261208.0

## 0.1.6

### Patch Changes

- Updated dependencies [[`005ac6c`](https://github.com/cloudflare/workers-sdk/commit/005ac6c40803225bc94aca8536af6d3006d49c2a)]:
  - miniflare@5.20261207.1

## 0.1.5

### Patch Changes

- [#17450](https://github.com/cloudflare/workers-sdk/pull/17450) [`bf8dcea`](https://github.com/cloudflare/workers-sdk/commit/bf8dceaef3712387599766a8d40fbfbde71b4755) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-07

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`af3353f`](https://github.com/cloudflare/workers-sdk/commit/af3353ff08733dac87d3e3d97f8452774f7fddd8), [`ed127d7`](https://github.com/cloudflare/workers-sdk/commit/ed127d78a4d22c11b066b7f71588f8dc5def5e89), [`af3353f`](https://github.com/cloudflare/workers-sdk/commit/af3353ff08733dac87d3e3d97f8452774f7fddd8), [`af3353f`](https://github.com/cloudflare/workers-sdk/commit/af3353ff08733dac87d3e3d97f8452774f7fddd8), [`bf8dcea`](https://github.com/cloudflare/workers-sdk/commit/bf8dceaef3712387599766a8d40fbfbde71b4755), [`bf8dcea`](https://github.com/cloudflare/workers-sdk/commit/bf8dceaef3712387599766a8d40fbfbde71b4755), [`a75bf21`](https://github.com/cloudflare/workers-sdk/commit/a75bf21d06ad552d06d1cf2c64ca6cf6812da0ce), [`da14a8d`](https://github.com/cloudflare/workers-sdk/commit/da14a8d0343f780d4ba9444e4a8ab0a12e57ff8e), [`af3353f`](https://github.com/cloudflare/workers-sdk/commit/af3353ff08733dac87d3e3d97f8452774f7fddd8), [`d45921e`](https://github.com/cloudflare/workers-sdk/commit/d45921eaec0e2c2723422f5d796d6f981483ecc5)]:
  - @cloudflare/build-output-utils@1.0.0
  - @cloudflare/config@1.0.0
  - miniflare@5.20261207.0

## 0.1.4

### Patch Changes

- [#17377](https://github.com/cloudflare/workers-sdk/pull/17377) [`ce261ba`](https://github.com/cloudflare/workers-sdk/commit/ce261ba7aa4a615e92368d780ef5dc9f021d6a6e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-02

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17410](https://github.com/cloudflare/workers-sdk/pull/17410) [`cf49002`](https://github.com/cloudflare/workers-sdk/commit/cf49002afb4439475cdc864f589e5a9cddfd3aa1) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-03

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- [#17291](https://github.com/cloudflare/workers-sdk/pull/17291) [`ce6552d`](https://github.com/cloudflare/workers-sdk/commit/ce6552d5b710806745f8cf7b93d21d2b91773088) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Prefer `CLOUDFLARE_COMPLIANCE_REGION` to the configured `complianceRegion` in the Cloudflare Vite and Vitest plugins, `@cloudflare/test-server` and `cf dev`

  When `CLOUDFLARE_COMPLIANCE_REGION` and the `complianceRegion` in `cloudflare.config.ts` differed, remote bindings, tunnels and Containers failed with an error saying the region was set to different values. Other `cf` commands use the environment variable. It now takes precedence there too, including when `vite preview` or `@cloudflare/test-server` runs a build that recorded a different region.

  Remote bindings sessions now authenticate in the same region they run in, and restart when it changes. That includes sessions started through Wrangler's API without `auth`.

  `wrangler` commands, and Vitest plugin projects that use a Wrangler configuration file, still report an error when the regions differ.

- [#17291](https://github.com/cloudflare/workers-sdk/pull/17291) [`ce6552d`](https://github.com/cloudflare/workers-sdk/commit/ce6552d5b710806745f8cf7b93d21d2b91773088) Thanks [@jamesopstad](https://github.com/jamesopstad)! - Prefer `CLOUDFLARE_ACCOUNT_ID` to the configured `accountId` for Cloudflare-managed registry images in the Vite plugin and `@cloudflare/test-server`

  When pulling Container images from the Cloudflare-managed registry, `vite dev`, `vite preview` and `@cloudflare/test-server` used the `accountId` in `cloudflare.config.ts` even when `CLOUDFLARE_ACCOUNT_ID` was set to a different account. `CLOUDFLARE_ACCOUNT_ID` now takes precedence, as it does for remote bindings and tunnels.

- Updated dependencies [[`13ea184`](https://github.com/cloudflare/workers-sdk/commit/13ea184589d4138f33e1d64fc0843ce84f2cfeec), [`ce261ba`](https://github.com/cloudflare/workers-sdk/commit/ce261ba7aa4a615e92368d780ef5dc9f021d6a6e), [`cf49002`](https://github.com/cloudflare/workers-sdk/commit/cf49002afb4439475cdc864f589e5a9cddfd3aa1), [`ce261ba`](https://github.com/cloudflare/workers-sdk/commit/ce261ba7aa4a615e92368d780ef5dc9f021d6a6e), [`cf49002`](https://github.com/cloudflare/workers-sdk/commit/cf49002afb4439475cdc864f589e5a9cddfd3aa1), [`b6987df`](https://github.com/cloudflare/workers-sdk/commit/b6987dfeec47edfc7c730760888ff87eb16a7c61), [`45aebc1`](https://github.com/cloudflare/workers-sdk/commit/45aebc14319cfc40ae8d3601c9ee13334532af2a), [`55ea5b9`](https://github.com/cloudflare/workers-sdk/commit/55ea5b9d8598997bb2058f62f1ead78b81dc5529)]:
  - @cloudflare/config@1.0.0-rc.8
  - @cloudflare/build-output-utils@1.0.0-rc.9
  - miniflare@5.20261203.0-beta

## 0.1.3

### Patch Changes

- [#17334](https://github.com/cloudflare/workers-sdk/pull/17334) [`265616b`](https://github.com/cloudflare/workers-sdk/commit/265616b3d5df034f0ee53faa7a8cb6279e349f6e) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-12-01

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`8a8df5c`](https://github.com/cloudflare/workers-sdk/commit/8a8df5cef5b970d6299ba147e63fe09df5117f92), [`265616b`](https://github.com/cloudflare/workers-sdk/commit/265616b3d5df034f0ee53faa7a8cb6279e349f6e), [`265616b`](https://github.com/cloudflare/workers-sdk/commit/265616b3d5df034f0ee53faa7a8cb6279e349f6e), [`77a77a1`](https://github.com/cloudflare/workers-sdk/commit/77a77a1200a53127f49ac37aaa5cd95f9f15cd36), [`1f95502`](https://github.com/cloudflare/workers-sdk/commit/1f955020e26e3ec7934d49587b8df21c0544bd62), [`1f95502`](https://github.com/cloudflare/workers-sdk/commit/1f955020e26e3ec7934d49587b8df21c0544bd62), [`9df88dc`](https://github.com/cloudflare/workers-sdk/commit/9df88dc2d2ef5351070b5b0cedb06f5c0121bb13)]:
  - miniflare@5.20261201.0-beta
  - @cloudflare/build-output-utils@1.0.0-rc.8
  - @cloudflare/config@1.0.0-rc.7

## 0.1.2

### Patch Changes

- [#17284](https://github.com/cloudflare/workers-sdk/pull/17284) [`5b6e6bf`](https://github.com/cloudflare/workers-sdk/commit/5b6e6bf27a5f3e2d5e16c09b7185f906bc55e7b4) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-29

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`7d57524`](https://github.com/cloudflare/workers-sdk/commit/7d57524dd15a711a4ad7ce24e631a61c6af2ba2a), [`97bb683`](https://github.com/cloudflare/workers-sdk/commit/97bb68318cda32718fc89d38072d1860d22afcdb), [`5b6e6bf`](https://github.com/cloudflare/workers-sdk/commit/5b6e6bf27a5f3e2d5e16c09b7185f906bc55e7b4), [`5b6e6bf`](https://github.com/cloudflare/workers-sdk/commit/5b6e6bf27a5f3e2d5e16c09b7185f906bc55e7b4), [`7d57524`](https://github.com/cloudflare/workers-sdk/commit/7d57524dd15a711a4ad7ce24e631a61c6af2ba2a), [`97bb683`](https://github.com/cloudflare/workers-sdk/commit/97bb68318cda32718fc89d38072d1860d22afcdb), [`a332568`](https://github.com/cloudflare/workers-sdk/commit/a33256830dc008a2b20195d9c08c95a46fa60eb7)]:
  - miniflare@5.20261129.0-beta
  - @cloudflare/config@1.0.0-rc.6
  - @cloudflare/build-output-utils@1.0.0-rc.7

## 0.1.1

### Patch Changes

- Updated dependencies [[`7072797`](https://github.com/cloudflare/workers-sdk/commit/7072797d13393c4f431c7c797f851f67442bd2ee), [`7217f26`](https://github.com/cloudflare/workers-sdk/commit/7217f26757df9e8f03b4212c40e9edab0c7b4f1d)]:
  - @cloudflare/build-output-utils@1.0.0-rc.6
  - miniflare@5.20261127.1-beta
  - @cloudflare/config@1.0.0-rc.5

## 0.1.0

### Minor Changes

- [#16798](https://github.com/cloudflare/workers-sdk/pull/16798) [`4b10c0f`](https://github.com/cloudflare/workers-sdk/commit/4b10c0f5a1d390095bac55c028f7df1929854747) Thanks [@edmundhung](https://github.com/edmundhung)! - Add `@cloudflare/test-server` for testing a project's production build

  Like Wrangler's `createTestHarness()`, `createTestServer()` runs your Workers in tests, but from the Build Output that `cf build` writes, so your tests exercise what you deploy. Remote bindings use the same credentials as cf.

  ```ts
  const server = createTestServer({ workers: [{ projectDir: "./" }] });
  await server.listen();
  const response = await server.fetch("/");
  ```

  This package is experimental and its API may change in minor versions.

### Patch Changes

- [#17220](https://github.com/cloudflare/workers-sdk/pull/17220) [`b89dfcf`](https://github.com/cloudflare/workers-sdk/commit/b89dfcf23a473860649138dd5641141d7569cca6) Thanks [@dependabot](https://github.com/apps/dependabot)! - Update `DEFAULT_COMPAT_DATE` to 2026-11-27

  Use the bundled workerd release's compatibility date by default when scaffolding new projects or when no compatibility date is configured.

- Updated dependencies [[`07d2051`](https://github.com/cloudflare/workers-sdk/commit/07d205105ff2667cbfe3babd52aa0ae38187cf80), [`b645124`](https://github.com/cloudflare/workers-sdk/commit/b6451243417e541f61f239c6275b20c59927b497), [`8d3e953`](https://github.com/cloudflare/workers-sdk/commit/8d3e9538d67c46cab48201c97e2fcdff7edf451f), [`b89dfcf`](https://github.com/cloudflare/workers-sdk/commit/b89dfcf23a473860649138dd5641141d7569cca6), [`b645124`](https://github.com/cloudflare/workers-sdk/commit/b6451243417e541f61f239c6275b20c59927b497), [`8d3e953`](https://github.com/cloudflare/workers-sdk/commit/8d3e9538d67c46cab48201c97e2fcdff7edf451f), [`b89dfcf`](https://github.com/cloudflare/workers-sdk/commit/b89dfcf23a473860649138dd5641141d7569cca6), [`b645124`](https://github.com/cloudflare/workers-sdk/commit/b6451243417e541f61f239c6275b20c59927b497), [`927f070`](https://github.com/cloudflare/workers-sdk/commit/927f070ee0589a2567a76f2000dcff60b1b3d2eb), [`43da328`](https://github.com/cloudflare/workers-sdk/commit/43da3289c5f715c03143d31fde6dc46b4d90b28b), [`e46c7c6`](https://github.com/cloudflare/workers-sdk/commit/e46c7c6a4c9c797f5d8f40827c9f2e4ef8e3fd6c)]:
  - miniflare@5.20261127.0-beta
  - @cloudflare/build-output-utils@1.0.0-rc.5
  - @cloudflare/config@1.0.0-rc.5
