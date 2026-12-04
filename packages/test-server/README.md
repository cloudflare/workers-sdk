# `@cloudflare/test-server`

Runs a project's Build Output in tests.

```ts
import { createTestServer } from "@cloudflare/test-server";
import { bindings } from "cf/config";

const server = createTestServer({
	workers: [
		// The project directory containing the build's `.cloudflare/output`
		{ projectDir: "./", envOverrides: { API_TOKEN: bindings.text("test") } },
	],
});

await server.listen();
const response = await server.fetch("/");

await server.close();
```

See [`fixtures/create-test-server-example`](https://github.com/cloudflare/workers-sdk/tree/main/fixtures/create-test-server-example) for a complete example with Vitest and Playwright.

## Usage

The test server can count what every invocation does: Workers requests and service binding calls, Durable Object requests and WebSocket messages, KV, R2, Queue and Durable Object storage calls, KV keys read, D1 and Durable Object SQLite rows read and written, and Queue messages delivered. It reads the counts from Miniflare's local observability, the same `usage` table that the Local Explorer serves in `wrangler dev` and `vite dev`.

In Vitest, add the `trackUsage()` plugin to the config:

```ts
// vitest.config.ts
import { trackUsage } from "@cloudflare/test-server/vitest";
import { defineConfig } from "vitest/config";

export default defineConfig({ plugins: [trackUsage()] });
```

Every test server in the project then tracks usage, unless it sets `trackUsage: false`. Each test counts from zero, its usage is in its result's `meta.usage`, and after `vitest run` the usage of each test is printed and written to `.cloudflare/test-usage.json`. A test can also assert on its own usage. A meter that counted nothing is left out:

```ts
test("a release writes under 100 rows", async ({ expect }) => {
	await server.fetch("/release", { method: "POST" });
	const usage = await server.getUsage();
	expect(usage.api?.["durable_objects.sql_rows_written"] ?? 0).toBeLessThan(
		100
	);
});
```

`server.reset()` and `server.close()` keep the usage counted so far, so an `afterEach()` reset or a server that a test closes does not lose it. Concurrent tests (`test.concurrent`) share their servers, so they get no usage.

Outside Vitest, pass `trackUsage: true` to `createTestServer()` and use `server.getUsage()` and `await server.clearUsage()`.

This package is experimental and its API may change in minor versions.
