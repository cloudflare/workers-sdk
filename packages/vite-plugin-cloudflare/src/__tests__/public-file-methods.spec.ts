import assert from "node:assert";
import * as fs from "node:fs/promises";
import { cloudflare } from "@cloudflare/vite-plugin";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { createServer } from "vite";
import { test } from "vitest";

runInTempDir();

const svg = `<svg xmlns="http://www.w3.org/2000/svg"><title>Vite</title></svg>`;

test.for([
	{ description: "with assets only", entrypoint: false },
	{ description: "with a Worker", entrypoint: true },
] as const)(
	"serves a public file for GET and HEAD but rejects other methods $description",
	async ({ entrypoint }, { expect }) => {
		await fs.mkdir("public", { recursive: true });
		await fs.writeFile("public/vite.svg", svg);
		await fs.writeFile(
			"cloudflare.config.ts",
			`export default { worker: {
	name: "public-file-methods",
	${entrypoint ? `entrypoint: "./worker.ts",` : ""}
	compatibilityDate: "2024-12-30",
	assets: {},
} };`
		);

		if (entrypoint) {
			await fs.writeFile(
				"worker.ts",
				`export default { fetch(request) {
	return new Response("Worker " + request.method);
} };`
			);
		}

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

			const get = await fetch(new URL("/vite.svg", url));
			expect(get.status).toBe(200);
			expect(await get.text()).toBe(svg);

			const head = await fetch(new URL("/vite.svg", url), { method: "HEAD" });
			expect(head.status).toBe(200);
			expect(await head.text()).toBe("");

			// Deployed Workers and `vite preview` answer these with 405, since the
			// asset worker serves only GET and HEAD.
			for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
				const response = await fetch(new URL("/vite.svg", url), { method });
				expect(response.status, method).toBe(405);
				expect(await response.text(), method).toBe("");
			}

			if (entrypoint) {
				const response = await fetch(new URL("/api", url), { method: "POST" });
				expect(response.status).toBe(200);
				expect(await response.text()).toBe("Worker POST");
			}
		} finally {
			await server.close();
		}
	}
);
