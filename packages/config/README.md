# `@cloudflare/config`

The configuration format for Cloudflare Workers and related products. This is a
release candidate for 1.0.

You rarely need to install this package directly. Projects import the helpers
for writing `cloudflare.config.ts` from `cf/config`, which re-exports this
package's public API. Tools that load and validate the config depend on this
package.

## JSON configuration

Use `cloudflare.config.json` for a project with static configuration values.
The file contains the same flat configuration that a TypeScript config resolves
to, with optional account settings, a `worker`, and a `containers` array.

```json
{
	"$schema": "https://unpkg.com/@cloudflare/config@rc/dist/config-schema.json",
	"worker": {
		"name": "my-worker",
		"compatibilityDate": "2026-11-01",
		"entrypoint": "./src/index.ts",
		"env": {
			"CACHE": { "type": "kv" },
			"API_TOKEN": { "type": "secret" }
		}
	}
}
```

`$schema` is optional and provides editor completion and validation. The file
uses strict JSON. Set `worker.entrypoint` to a path or module specifier, and
refer to other Workers and Container applications by name. A Durable Object's
`container` must match the `name` of an entry in `containers`.

Keep one Cloudflare configuration file per project root. If a tool discovers
both `cloudflare.config.json` and `cloudflare.config.ts` in the same directory,
it reports a conflict. Tools still use the selected mode when loading local
values from `.env.<mode>` and `.dev.vars.<mode>`. Use the TypeScript format for
config functions, imports, and conditional values.

## TypeScript configuration

Example `cloudflare.config.ts`:

```ts
import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig((ctx) => ({
	worker: {
		name: "my-worker",
		compatibilityDate: "2026-11-01",
		entrypoint,
		triggers: [triggers.scheduled({ schedule: "0 * * * *" })],
		env: {
			CACHE: bindings.kv(),
			API_TOKEN: bindings.secret(),
			API_ORIGIN: bindings.text(
				ctx.mode === "production"
					? "https://api.example.com"
					: "https://staging.api.example.com"
			),
		},
		exports: {
			Counter: exports.durableObject({ storage: "sqlite" }),
		},
	},
}));
```
