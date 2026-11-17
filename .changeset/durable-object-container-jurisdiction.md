---
"wrangler": minor
"@cloudflare/workers-utils": minor
"@cloudflare/deploy-helpers": minor
"@cloudflare/containers-shared": minor
"@cloudflare/config": minor
"@cloudflare/vite-plugin": minor
"@cloudflare/vitest-plugin": minor
"@cloudflare/test-server": minor
---

Store experimental Durable Object-managed Container images in jurisdictions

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
