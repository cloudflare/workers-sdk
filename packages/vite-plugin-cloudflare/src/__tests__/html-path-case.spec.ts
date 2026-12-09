import assert from "node:assert";
import * as fs from "node:fs/promises";
import { cloudflare } from "@cloudflare/vite-plugin";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { createServer } from "vite";
import { test } from "vitest";

runInTempDir();

test("matches every HTML asset path segment case-sensitively in dev", async ({
	expect,
}) => {
	await fs.mkdir("public/News", { recursive: true });
	await fs.mkdir("Guides");
	await fs.writeFile("public/News/Update.html", "<h1>News update</h1>");
	await fs.writeFile("Guides/Start.html", "<h1>Getting started</h1>");
	await fs.writeFile(
		"cloudflare.config.ts",
		`export default { worker: {
			name: "html-path-case",
			entrypoint: "./worker.ts",
			compatibilityDate: "2024-12-30",
			assets: { htmlHandling: "auto-trailing-slash" },
			env: { ASSETS: { type: "assets" } },
		} };`
	);
	await fs.writeFile(
		"worker.ts",
		`export default { fetch(request, env) {
			const url = new URL(request.url);
			if (url.pathname.startsWith("/binding/")) {
				url.pathname = url.pathname.slice("/binding".length);
				return env.ASSETS.fetch(url);
			}
			return new Response("Worker fallback", { status: 404 });
		} };`
	);

	const server = await createServer({
		configFile: false,
		logLevel: "silent",
		plugins: [
			cloudflare({
				inspectorPort: false,
				persistState: false,
				types: { generate: false },
			}),
		],
	});
	try {
		await server.listen(0);
		const url = server.resolvedUrls?.local[0];
		assert(url);
		for (const prefix of ["", "/binding"]) {
			for (const [pathname, heading] of [
				["/News/Update", "News update"],
				["/Guides/Start", "Getting started"],
			]) {
				const response = await fetch(new URL(`${prefix}${pathname}`, url));
				expect(response.status, `${prefix}${pathname}`).toBe(200);
				expect(await response.text()).toContain(`<h1>${heading}</h1>`);
			}
			for (const pathname of [
				"/news/Update",
				"/News/update",
				"/News/update.html",
				"/guides/Start",
				"/Guides/start",
				"/Guides/start.html",
			]) {
				const response = await fetch(new URL(`${prefix}${pathname}`, url), {
					redirect: "manual",
				});
				await response.text();
				expect(response.status, `${prefix}${pathname}`).toBe(404);
			}
		}
	} finally {
		await server.close();
	}
});
