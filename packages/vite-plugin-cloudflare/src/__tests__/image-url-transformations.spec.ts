import assert from "node:assert";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { cloudflare } from "@cloudflare/vite-plugin";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { createServer } from "vite";
import { describe, test } from "vitest";
import type { RawConfig } from "@cloudflare/workers-utils/config";

const image = readFileSync(
	new URL("../../playground/static/public/image.png", import.meta.url)
);

describe.each(["worker", "assets-only"] as const)(
	"%s image URL transformations",
	(type) => {
		runInTempDir();

		async function createDevServer(
			routeConfig: Pick<RawConfig, "route" | "routes"> = {}
		) {
			await seed({
				"wrangler.json": JSON.stringify({
					name: "image-url-transformations",
					...(type === "worker" && { main: "worker.js" }),
					compatibility_date: "2025-05-01",
					assets: {},
					images: {
						url_transformations: {
							enabled: true,
							allowed_origins: ["app.example.com/allowed"],
						},
					},
					...routeConfig,
				}),
				"worker.js": `export default {
					fetch() { return new Response("Worker fallback", { status: 418 }); }
				};`,
				"index.html": "<h1>Image URL transformations</h1>",
				"public/allowed/image.png": image,
				"public/blocked/image.png": image,
			});
			// Miniflare needs the public URL's port before it starts in assets-only mode.
			const portServer = createNetServer().listen(0, "127.0.0.1");
			await once(portServer, "listening");
			const address = portServer.address();
			assert(address && typeof address === "object");
			const closed = once(portServer, "close");
			portServer.close();
			await closed;
			return createServer({
				root: process.cwd(),
				configFile: false,
				logLevel: "silent",
				server: { host: "127.0.0.1", port: address.port, strictPort: true },
				plugins: [
					cloudflare({
						inspectorPort: false,
						persistState: false,
						remoteBindings: false,
					}),
				],
			});
		}

		test.for([
			{
				name: "a route string",
				routeConfig: { route: "app.example.com/*" },
			},
			{
				name: "the first route object",
				routeConfig: {
					routes: [
						{ pattern: "app.example.com/*", zone_name: "example.com" },
						{ pattern: "other.example.com/*", zone_name: "example.com" },
					],
				},
			},
		])(
			"checks local sources against allowed origins using $name",
			async ({ routeConfig }, { expect, onTestFinished }) => {
				const server = await createDevServer(routeConfig);
				onTestFinished(() => server.close());
				await server.listen();
				const url = server.resolvedUrls?.local[0];
				assert(url);

				const allowed = await fetch(
					new URL("/cdn-cgi/image/width=50/allowed/image.png", url)
				);
				const allowedBody = await allowed.arrayBuffer();
				expect(allowed.status, new TextDecoder().decode(allowedBody)).toBe(200);
				expect(allowed.headers.get("cf-resized")).toBe("internal=ok/m");

				const blocked = await fetch(
					new URL("/cdn-cgi/image/width=50/blocked/image.png", url)
				);
				const body = await blocked.text();
				expect(blocked.status).toBe(403);
				expect(body).toContain("ERROR 9401");
			}
		);

		test("allows local sources when no route is configured", async ({
			expect,
			onTestFinished,
		}) => {
			const server = await createDevServer();
			onTestFinished(() => server.close());
			await server.listen();
			const url = server.resolvedUrls?.local[0];
			assert(url);

			const response = await fetch(
				new URL("/cdn-cgi/image/width=50/blocked/image.png", url)
			);
			const body = await response.arrayBuffer();
			expect(response.status, new TextDecoder().decode(body)).toBe(200);
			expect(response.headers.get("cf-resized")).toBe("internal=ok/m");
		});
	}
);
