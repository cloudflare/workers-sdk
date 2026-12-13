import assert from "node:assert";
import { once } from "node:events";
import * as fs from "node:fs";
import http from "node:http";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { removeDirSync } from "@cloudflare/workers-utils";
import { createServer } from "vite";
import { test } from "vitest";
import type { AddressInfo } from "node:net";

const fixturesPath = fileURLToPath(new URL("./fixtures", import.meta.url));

test("leaves non-GET/HEAD requests for public files to `server.proxy` in dev", async ({
	expect,
}) => {
	const upstream = http.createServer((req, res) => {
		res.end(`proxied ${req.method}`);
	});
	upstream.listen(0);
	await once(upstream, "listening");
	const { port } = upstream.address() as AddressInfo;

	const root = fs.mkdtempSync(path.join(fixturesPath, "public-proxy-"));
	fs.mkdirSync(path.join(root, "public"));
	fs.writeFileSync(path.join(root, "public", "file.txt"), "public file");
	fs.writeFileSync(
		path.join(root, "cloudflare.config.ts"),
		`
		import { defineConfig } from "@cloudflare/config";
		export default defineConfig({ worker: {
			name: "public-proxy",
			entrypoint: "./index.ts",
			compatibilityDate: "2024-12-30",
			assets: {},
		} });
	`
	);
	fs.writeFileSync(
		path.join(root, "index.ts"),
		`export default { fetch() { return new Response("from worker"); } };`
	);

	const server = await createServer({
		root,
		configFile: false,
		logLevel: "silent",
		server: { proxy: { "/file.txt": `http://localhost:${port}` } },
		plugins: [cloudflare({ inspectorPort: false, persistState: false })],
	});
	try {
		await server.listen(0);
		const serverUrl = server.resolvedUrls?.local[0];
		assert(serverUrl);

		const response = await fetch(new URL("/file.txt", serverUrl), {
			method: "POST",
		});
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("proxied POST");
	} finally {
		await server.close();
		upstream.close();
		removeDirSync(root);
	}
});
