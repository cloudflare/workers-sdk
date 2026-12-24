import assert from "node:assert";
import { Miniflare, Response } from "miniflare";
import { describe, test } from "vitest";
import { singleModuleManifest, useDispose } from "../../test-shared";
import type { Request } from "miniflare";

// Uploads a body, by default too large for Node to buffer on the socket, then
// makes another request to the same outbound service
const script = `export default {
	async fetch(request) {
		const size = Number(new URL(request.url).searchParams.get("size") ?? 200_000);
		const upload = await fetch("http://upstream.test/upload", {
			method: "POST",
			body: new Uint8Array(size).fill(7),
		});
		await upload.arrayBuffer();
		const next = await fetch("http://upstream.test/next", {
			signal: AbortSignal.timeout(10_000),
		}).then((r) => r.status, String);
		return Response.json({ upload: upload.status, next });
	}
}`;

function useUploadWorker(
	handleUpload: (request: Request) => Promise<Response> | Response
) {
	const seen: string[] = [];
	const mf = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2026-12-01",
					manifest: singleModuleManifest(script),
				},
				dev: {
					outboundService: {
						type: "fetcher",
						handler(request) {
							seen.push(new URL(request.url).pathname);
							if (request.method === "GET") {
								return new Response("ok");
							}
							return handleUpload(request);
						},
					},
				},
			},
		],
	});
	useDispose(mf);
	return { mf, seen };
}

// https://github.com/cloudflare/workers-sdk/issues/17859
describe("function outbound service that does not read a large request body", () => {
	test("does not stall the next request on the same connection", async ({
		expect,
	}) => {
		// Deliberately respond without reading the request body
		const { mf, seen } = useUploadWorker(
			() => new Response(null, { status: 404 })
		);

		const response = await mf.dispatchFetch("http://localhost");
		expect(await response.json()).toEqual({ upload: 404, next: 200 });
		expect(seen).toEqual(["/upload", "/next"]);
	});

	test("does not stall the next request after cancelling the body", async ({
		expect,
	}) => {
		const { mf, seen } = useUploadWorker(async (request) => {
			const reader = request.body?.getReader();
			await reader?.read();
			await reader?.cancel();
			return new Response(null, { status: 413 });
		});

		const response = await mf.dispatchFetch("http://localhost");
		expect(await response.json()).toEqual({ upload: 413, next: 200 });
		expect(seen).toEqual(["/upload", "/next"]);
	});

	test("can still read a body after responding", async ({ expect }) => {
		// A body small enough to have been sent in full before the response, as
		// the Worker may stop sending a body once it has the response
		let captured: Request | undefined;
		const { mf } = useUploadWorker((request) => {
			captured = request;
			return new Response(null, { status: 202 });
		});

		const response = await mf.dispatchFetch("http://localhost/?size=13");
		expect(await response.json()).toEqual({ upload: 202, next: 200 });
		assert(captured !== undefined);
		const body = new Uint8Array(await captured.arrayBuffer());
		expect(Array.from(body)).toEqual(new Array(13).fill(7));
	});
});
