import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { removeDirSync } from "@cloudflare/workers-utils";
import { createBuilder, createServer, preview } from "vite";
import { test } from "vitest";

const fixturesPath = fileURLToPath(new URL("./fixtures", import.meta.url));

// https://github.com/cloudflare/workers-sdk/issues/17611
// The asset worker only serves GET and HEAD, so `vite preview` and deployed
// Workers answer other methods for a static asset with a 405.
test.for(["dev", "preview"] as const)(
	"answers non-GET/HEAD requests to public files with 405 in %s",
	async (mode, { expect }) => {
		const root = fs.mkdtempSync(path.join(fixturesPath, "public-methods-"));
		fs.mkdirSync(path.join(root, "public"));
		fs.writeFileSync(path.join(root, "public", "file.txt"), "public file");
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			`
			import { defineConfig } from "@cloudflare/config";
			export default defineConfig({ worker: {
				name: "public-methods",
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
		const config = {
			root,
			configFile: false as const,
			logLevel: "silent" as const,
			plugins: [cloudflare({ inspectorPort: false, persistState: false })],
		};
		let server: { close(): Promise<void> } | undefined;
		try {
			let serverUrl: string | undefined;
			if (mode === "dev") {
				const dev = await createServer(config);
				server = dev;
				await dev.listen(0);
				serverUrl = dev.resolvedUrls?.local[0];
			} else {
				await (await createBuilder(config)).buildApp();
				const previewServer = await preview({
					...config,
					preview: { port: 0 },
				});
				server = previewServer;
				serverUrl = previewServer.resolvedUrls?.local[0];
			}
			assert(serverUrl);

			const getResponse = await fetch(new URL("/file.txt", serverUrl));
			expect(getResponse.status).toBe(200);
			expect(await getResponse.text()).toBe("public file");

			for (const method of ["POST", "PUT", "DELETE"]) {
				const response = await fetch(new URL("/file.txt", serverUrl), {
					method,
				});
				expect(response.status, method).toBe(405);
				expect(await response.text(), method).toBe("");
			}
		} finally {
			await server?.close();
			removeDirSync(root);
		}
	}
);
