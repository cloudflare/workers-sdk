import fs from "node:fs/promises";
import path from "node:path";
import { Miniflare } from "miniflare";
import { test, vi } from "vitest";
import { singleModuleManifest, useTmp } from "../../test-shared";
import type { MiniflareOptions } from "miniflare";

// https://github.com/cloudflare/workers-sdk/issues/17780

// Uploads a `FixedLengthStream` with `put()` on `/put/...`, or `uploadPart()` on
// `/uploadPart/...`, and responds with the upload's result. On `.../short`, it declares
// one more byte than it writes, so the runtime aborts the upload part way.
const UPLOAD_SCRIPT = `
export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		const { readable, writable } = new FixedLengthStream(65537);
		const writer = writable.getWriter();
		let upload;
		if (url.pathname.startsWith("/uploadPart/")) {
			const multipart = await env.BUCKET.createMultipartUpload("multipart");
			upload = multipart.uploadPart(1, readable);
		} else {
			upload = env.BUCKET.put("key", readable);
		}
		const result = upload.then(
			() => "ok",
			(e) => e.message
		);
		await writer.write(new Uint8Array(65536));
		if (url.pathname.endsWith("/short")) {
			await writer.close().catch(() => {});
		} else {
			await writer.write(new Uint8Array(1));
			await writer.close();
		}
		writer.releaseLock();
		return new Response(await result);
	},
};`;

function uploadOptions(options: Partial<MiniflareOptions>): MiniflareOptions {
	return {
		...options,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					env: { BUCKET: { type: "r2", name: "BUCKET" } },
					manifest: singleModuleManifest(UPLOAD_SCRIPT),
				},
			},
		],
	};
}

/**
 * Makes a short upload, then a complete one, and returns their results and
 * the runtime's `Uncaught (in promise)` logs.
 */
async function uploadShortThenComplete(method: "put" | "uploadPart") {
	const logs: string[] = [];
	const mf = new Miniflare(
		uploadOptions({
			verbose: true,
			handleStructuredLogs: ({ message }) => void logs.push(message),
		})
	);
	try {
		const short = await mf.dispatchFetch(`http://localhost/${method}/short`);
		const shortResult = await short.text();
		const ok = await mf.dispatchFetch(`http://localhost/${method}/ok`);
		const okResult = await ok.text();
		return { shortResult, okResult, logs };
	} finally {
		// Disposing flushes the runtime's remaining log output
		await mf.dispose();
	}
}

test.for(["put", "uploadPart"] as const)(
	"%s: handled short FixedLengthStream upload does not log unhandled rejections",
	async (method, { expect }) => {
		const { shortResult, okResult, logs } =
			await uploadShortThenComplete(method);
		// The failed upload is reported to the Worker, which handles it...
		expect(shortResult).toMatch(/FixedLengthStream/);
		// ...and a complete upload still succeeds
		expect(okResult).toBe("ok");
		// The Worker handled every rejection, so the simulated bucket mustn't
		// have left any unhandled
		const unhandled = logs.filter((log) =>
			log.includes("Uncaught (in promise)")
		);
		expect(unhandled).toEqual([]);
	}
);

test("put, uploadPart: short FixedLengthStream uploads don't leave partial blobs", async ({
	expect,
}) => {
	const tmp = await useTmp();
	const mf = new Miniflare(uploadOptions({ resourcePersistencePath: tmp }));
	async function listBlobs() {
		const files = await fs.readdir(tmp, { recursive: true });
		return files.filter(
			(file) => path.basename(path.dirname(file)) === "blobs"
		);
	}
	try {
		for (const method of ["put", "uploadPart"]) {
			const short = await mf.dispatchFetch(`http://localhost/${method}/short`);
			expect(await short.text()).toMatch(/FixedLengthStream/);
			const ok = await mf.dispatchFetch(`http://localhost/${method}/ok`);
			expect(await ok.text()).toBe("ok");
		}
		// Only the complete uploads' blobs should be kept. Partial blobs are
		// deleted in the background, so wait for that.
		await vi.waitFor(async () => expect(await listBlobs()).toHaveLength(2), {
			timeout: 5_000,
		});
	} finally {
		await mf.dispose();
	}
});
