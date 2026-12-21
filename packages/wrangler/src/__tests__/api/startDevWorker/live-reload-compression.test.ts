import {
	brotliCompressSync,
	brotliDecompressSync,
	deflateSync,
} from "node:zlib";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { request } from "undici";
import { describe, test, vi } from "vitest";
import { startWorker } from "../../../api/startDevWorker";
import { mockConsoleMethods } from "../../helpers/mock-console";

vi.unmock("child_process");
vi.unmock("undici");

describe("live reload with compressed HTML", () => {
	runInTempDir();
	mockConsoleMethods();

	test("rewrites Brotli HTML and preserves deflate and explicit identity", async ({
		expect,
	}) => {
		const html = "<p>Hello</p>";
		const bodies = {
			br: [...brotliCompressSync(html)],
			deflate: [...deflateSync(html)],
			identity: [...Buffer.from(html)],
		};
		await seed({
			"index.js": `export default { fetch(request) {
				const encoding = new URL(request.url).pathname.slice(1);
				const body = new Uint8Array(${JSON.stringify(bodies)}[encoding]);
				return new Response(body, {
					encodeBody: "manual",
					headers: { "Content-Type": "text/html", "Content-Encoding": encoding },
				});
			} };`,
		});
		const worker = await startWorker({
			entrypoint: "index.js",
			compatibilityDate: "2025-01-01",
			dev: {
				server: { hostname: "127.0.0.1", port: 0 },
				inspector: false,
				liveReload: true,
				persist: false,
			},
		});
		try {
			for (const encoding of ["br", "deflate", "identity"] as const) {
				const response = await request(
					new URL(`/${encoding}`, await worker.url),
					{
						headers: { "Accept-Encoding": "br, gzip, deflate" },
					}
				);
				const body = Buffer.from(await response.body.arrayBuffer());
				expect(response.statusCode).toBe(200);
				expect(response.headers["content-encoding"]).toBe(encoding);
				if (encoding === "deflate") {
					expect(body).toEqual(Buffer.from(bodies.deflate));
				} else {
					const decoded = (
						encoding === "br" ? brotliDecompressSync(body) : body
					).toString();
					expect(decoded).toContain(html);
					expect(decoded).toContain("initLiveReload");
				}
			}
		} finally {
			await worker.dispose();
		}
	});
});
