import fs from "node:fs/promises";
import path from "node:path";
import { brotliCompressSync } from "node:zlib";
import { Miniflare } from "miniflare";
import { test } from "vitest";
import { singleModuleManifest, useDispose, useTmp } from "../../test-shared";
import type { MiniflareOptions } from "miniflare";

const WORKER_SCRIPT = `export default {
	async fetch(request, env) {
		return new Response("from user worker");
	}
}`;

function makeOptions(directory: string): MiniflareOptions {
	return {
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-01-01",
					manifest: singleModuleManifest(WORKER_SCRIPT),
					assets: { directory },
				},
			},
		],
	};
}

async function fetchWithHeadersFile(headersFile: string, assetPath = "/") {
	const tmp = await useTmp();
	const assetName = assetPath === "/" ? "index.html" : assetPath.slice(1);
	await fs.writeFile(path.join(tmp, assetName), "hi");
	await fs.writeFile(path.join(tmp, "_headers"), headersFile);

	const mf = new Miniflare(makeOptions(tmp));
	useDispose(mf);

	const res = await mf.dispatchFetch(`http://example.com${assetPath}`);
	await res.arrayBuffer();
	return res;
}

test("_headers applies the headers of every rule matching a request", async ({
	expect,
}) => {
	const res = await fetchWithHeadersFile(
		[
			"/*",
			"  X-Frame-Options: DENY",
			"  X-Content-Type-Options: nosniff",
			"",
			"/",
			"  Cache-Control: public, max-age=3600",
			"",
		].join("\n")
	);

	expect(res.status).toBe(200);
	expect(res.headers.get("x-frame-options")).toBe("DENY");
	expect(res.headers.get("x-content-type-options")).toBe("nosniff");
	expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
});

// https://github.com/cloudflare/workers-sdk/issues/17139
test("_headers applies the headers of every block when the same path appears twice", async ({
	expect,
}) => {
	const res = await fetchWithHeadersFile(
		[
			"/*",
			"  X-Frame-Options: DENY",
			"  X-Content-Type-Options: nosniff",
			"",
			"/*",
			"  Cache-Control: public, max-age=3600",
			"",
		].join("\n")
	);

	expect(res.status).toBe(200);
	expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
	expect(res.headers.get("x-frame-options")).toBe("DENY");
	expect(res.headers.get("x-content-type-options")).toBe("nosniff");
});

test("_headers applies unsets before all assignments for a repeated path", async ({
	expect,
}) => {
	const res = await fetchWithHeadersFile(
		[
			"/*",
			"  X-Merge: one",
			"  X-Keep: original",
			"",
			"/*",
			"  ! X-Merge",
			"  ! X-Keep",
			"  ! Content-Type",
			"  x-merge: two",
			"",
		].join("\n")
	);

	expect(res.status).toBe(200);
	expect(res.headers.get("x-merge")).toBe("one, two");
	expect(res.headers.get("x-keep")).toBe("original");
	expect(res.headers.has("content-type")).toBe(false);
});

test("_headers combines repeated Set-Cookie assignments like production", async ({
	expect,
}) => {
	const res = await fetchWithHeadersFile(
		[
			"/*",
			"  Set-Cookie: first=1; Path=/",
			"",
			"/*",
			"  set-cookie: second=2; Path=/",
			"",
		].join("\n")
	);

	expect(res.headers.getSetCookie()).toEqual([
		"first=1; Path=/, second=2; Path=/",
	]);
});

test.for([
	{ assetPath: "/", repeatedPath: "/*", interveningPath: "/" },
	{ assetPath: "/foo.txt", repeatedPath: "/foo.txt", interveningPath: "/*" },
])(
	"_headers applies distinct matching paths in production key order for $assetPath",
	async ({ assetPath, repeatedPath, interveningPath }, { expect }) => {
		const res = await fetchWithHeadersFile(
			[
				repeatedPath,
				"  X-Merge: first",
				"  X-Order: first",
				"",
				interveningPath,
				"  ! X-Merge",
				"  X-Merge: middle",
				"  X-Order: middle",
				"  X-Removed: middle",
				"",
				repeatedPath,
				"  X-Merge: last",
				"  X-Order: last",
				"  ! X-Removed",
				"",
			].join("\n"),
			assetPath
		);

		expect(res.status).toBe(200);
		expect(res.headers.get("x-merge")).toBe("middle, first, last");
		expect(res.headers.get("x-order")).toBe("middle, first, last");
		expect(res.headers.has("x-removed")).toBe(false);
	}
);

// https://github.com/cloudflare/workers-sdk/issues/17879
test("_headers Content-Encoding serves a precompressed asset without compressing it again", async ({
	expect,
}) => {
	const original = "console.log('precompressed asset');\n".repeat(20);
	const tmp = await useTmp();
	await fs.writeFile(path.join(tmp, "script.js"), brotliCompressSync(original));
	await fs.writeFile(
		path.join(tmp, "_headers"),
		["/*", "  Content-Encoding: br", "  Cache-Control: no-transform", ""].join(
			"\n"
		)
	);

	const mf = new Miniflare(makeOptions(tmp));
	useDispose(mf);

	// The response is decoded once, according to its single `Content-Encoding: br`
	// header, so the body must be the original file.
	const res = await mf.dispatchFetch("http://example.com/script.js", {
		headers: { "Accept-Encoding": "br" },
	});
	expect(res.status).toBe(200);
	expect(await res.text()).toBe(original);
});
