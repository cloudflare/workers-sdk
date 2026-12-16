import assert from "node:assert";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { createServer as createHttpServer, get } from "node:http";
import { createServer as createNetServer } from "node:net";
import { buffer } from "node:stream/consumers";
import { cloudflare } from "@cloudflare/vite-plugin";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { createServer } from "vite";
import { afterEach, beforeEach, describe, test, vi } from "vitest";
import type { RawConfig } from "@cloudflare/workers-utils/config";
import type { IncomingMessage } from "node:http";

const image = readFileSync(
	new URL("../../playground/static/public/image.png", import.meta.url)
);

const images = {
	url_transformations: {
		enabled: true,
		allowed_origins: ["app.example.com/allowed"],
	},
};

describe.each(["worker", "assets-only"] as const)(
	"%s image URL transformations",
	(type) => {
		runInTempDir();
		afterEach(() => vi.unstubAllEnvs());
		beforeEach(async () => {
			// Vite cannot load the Worker entry from Windows 8.3 short temp paths.
			if (process.platform === "win32") {
				const root = await realpath(process.cwd());
				process.chdir(root);
				vi.stubEnv("PWD", root);
			}
		});

		async function createDevServer(
			routeConfig: Pick<RawConfig, "env" | "route" | "routes"> = {},
			middlewareMode = false
		) {
			await seed({
				"wrangler.json": JSON.stringify({
					name: "image-url-transformations",
					...(type === "worker" && { main: "worker.js" }),
					compatibility_date: "2025-05-01",
					assets: {},
					images,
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
				server: {
					host: "127.0.0.1",
					port: address.port,
					strictPort: true,
					middlewareMode,
				},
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
			{
				name: "an environment's routes over an inherited route",
				routeConfig: {
					route: "other.example.com/*",
					env: { staging: { images, routes: ["app.example.com/*"] } },
				},
				cloudflareEnv: "staging",
			},
		])(
			"allows same-host local sources alongside allowed origins using $name",
			async ({ cloudflareEnv, routeConfig }, { expect, onTestFinished }) => {
				if (cloudflareEnv) {
					vi.stubEnv("CLOUDFLARE_ENV", cloudflareEnv);
				}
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

				// The Worker's own zone is always allowed, even when it isn't listed in allowed_origins
				const sameHost = await fetch(
					new URL("/cdn-cgi/image/width=50/blocked/image.png", url)
				);
				const sameHostBody = await sameHost.arrayBuffer();
				expect(sameHost.status, new TextDecoder().decode(sameHostBody)).toBe(
					200
				);
				expect(sameHost.headers.get("cf-resized")).toBe("internal=ok/m");

				// Other origins are still checked against allowed_origins
				const otherOrigin = await fetch(
					new URL(
						"/cdn-cgi/image/width=50/https://other.example.net/image.png",
						url
					)
				);
				const otherOriginBody = await otherOrigin.text();
				expect(otherOrigin.status).toBe(403);
				expect(otherOriginBody).toContain("ERROR 9401");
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

		test("fetches middleware image sources from the parent listener regardless of request headers", async ({
			expect,
			onTestFinished,
		}) => {
			const vite = await createDevServer({ route: "app.example.com/*" }, true);
			onTestFinished(() => vite.close());
			let wrongServerRequests = 0;
			const wrongServer = createHttpServer((_req, res) => {
				wrongServerRequests++;
				res.writeHead(418).end("Wrong image source server");
			}).listen(vite.config.server.port, "127.0.0.1");
			onTestFinished(
				() => new Promise<void>((resolve) => wrongServer.close(() => resolve()))
			);
			await once(wrongServer, "listening");
			const parent = createHttpServer(vite.middlewares).listen(0, "127.0.0.1");
			onTestFinished(
				() => new Promise<void>((resolve) => parent.close(() => resolve()))
			);
			await once(parent, "listening");
			const address = parent.address();
			assert(address && typeof address === "object");
			expect(address.port).not.toBe(vite.config.server.port);
			const url = `http://127.0.0.1:${address.port}`;
			const source = await fetch(`${url}/allowed/image.png`);
			expect(source.status).toBe(200);
			expect(Buffer.from(await source.arrayBuffer())).toEqual(image);

			for (const headers of [
				{},
				{
					Host: `localhost:${vite.config.server.port}`,
					"X-Forwarded-Host": `localhost:${vite.config.server.port}`,
					"X-Forwarded-Proto": "https",
				},
			]) {
				const response = await new Promise<IncomingMessage>(
					(resolve, reject) => {
						get(
							`${url}/cdn-cgi/image/width=50/allowed/image.png`,
							{ headers },
							resolve
						).on("error", reject);
					}
				);
				const body = await buffer(response);
				expect(response.statusCode, body.toString()).toBe(200);
				expect(response.headers["cf-resized"]).toBe("internal=ok/m");
			}
			expect(wrongServerRequests).toBe(0);
		});
	}
);
