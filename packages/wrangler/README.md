<h1 align="center"> ⛅️ wrangler </h1>
<section align="center" id="shieldio-badges">
<a href="https://www.npmjs.com/package/wrangler"><img alt="npm"  src="https://img.shields.io/npm/dw/wrangler?style=flat-square"></a>
<img alt="GitHub contributors" src="https://img.shields.io/github/contributors/cloudflare/workers-sdk?style=flat-square">
<img alt="GitHub commit activity (branch)" src="https://img.shields.io/github/commit-activity/w/cloudflare/workers-sdk/main?style=flat-square">
<a href="https://discord.cloudflare.com"><img alt="Discord" src="https://img.shields.io/discord/595317990191398933?color=%23F48120&style=flat-square"></a>
</section>

`wrangler` is a command line tool for building [Cloudflare Workers](https://workers.cloudflare.com/).

## Quick Start

To create a standalone Worker, [set up the Cloudflare CLI](https://developers.cloudflare.com/cf/get-started/first-worker/) and run:

```bash
cf init my-worker
```

For framework-based apps, see the [Workers framework guides](https://developers.cloudflare.com/workers/framework-guides/).

To import an existing Worker from the dashboard, run `npx wrangler@latest init --from-dash <worker>`.

<details><summary>Wrangler System Requirements</summary>

We support running the Wrangler CLI with the [Current, Active, and Maintenance](https://nodejs.org/en/about/previous-releases) versions of Node.js. Your Worker will always be executed in `workerd`, the open source Cloudflare Workers runtime.

Wrangler is only supported on macOS 13.5+, Windows 11, and Linux distros that support glib 2.35. This follows [`workerd`'s OS support policy](https://github.com/cloudflare/workerd?tab=readme-ov-file#running-workerd).

</details>

## TypeScript compatibility

If you import Wrangler's Node.js API (for example, `getPlatformProxy`), use
TypeScript 5.8.3 or newer with `target: "ES2022"` or newer. Use `module` and
`moduleResolution` set to `NodeNext` when running directly in Node.js (ESM or
CommonJS), or use `module: "ESNext"` and `moduleResolution: "Bundler"` for a
bundled ESM project. `module: "Node16"` is not supported.

With `skipLibCheck: false`, install `@types/node` and include the `DOM` library
in your `tsconfig.json` (for example, `lib: ["ES2022", "DOM"]`). Wrangler's
declarations reference web API types even when your project runs in Node.js.
These settings apply to the project importing Wrangler, not to the Worker it
runs or deploys.

## Documentation

For the latest Wrangler documentation, [click here](https://developers.cloudflare.com/workers/wrangler/).

To read more about Workers in general:

- [Getting Started](https://developers.cloudflare.com/workers/get-started/guide/)
- [How Workers works](https://developers.cloudflare.com/workers/reference/how-workers-works/)
- [Observability](https://developers.cloudflare.com/workers/observability/)
- [Platform](https://developers.cloudflare.com/workers/platform/)

## Configuration

Wrangler is configured via a `wrangler.jsonc` (recommended), `wrangler.json` or `wrangler.toml` file in the project root. A basic configuration looks like this:

```jsonc
{
	"$schema": "node_modules/wrangler/config-schema.json",
	"name": "my-worker",
	"main": "./src/index.ts",
	"compatibility_date": "YYYY-MM-DD",
}
```

For more detailed information about configuration, refer to the [documentation](https://developers.cloudflare.com/workers/wrangler/configuration/).

## Commands

The `wrangler` CLI offers various commands, the most popular being:

- `wrangler dev` to start a local development server, with live reloading and devtools.

- `wrangler deploy` to deploy a Worker to the Cloudflare's global network.

There are many more commands and options available, for a full list refer to the [official Cloudflare documentation](https://developers.cloudflare.com/workers/wrangler/commands/).
