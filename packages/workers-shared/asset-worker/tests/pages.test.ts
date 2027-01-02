import {
	createExecutionContext,
	waitOnExecutionContext,
} from "cloudflare:test";
import { describe, it } from "vitest";
import { mockJaegerBinding } from "../../utils/tracing";
import { AssetConfigSchema } from "../../utils/types";
import { Analytics } from "../src/analytics";
import { normalizeConfiguration } from "../src/configuration";
import { canFetch } from "../src/handler";
import { handlePagesRequest } from "../src/pages";
import type { PagesMetadata } from "../../utils/types";
import type { SharedBindings } from "../src/worker";

const ROOT_404 = ["/index.html", "/about.html", "/404.html"];

/** Serves `path` from a deployment whose files contain their own path. */
async function serve(
	path: string,
	{
		files = ROOT_404,
		pages = {},
		contentType = "text/html",
		host = "example.com",
		wrap = (file) => file,
		...init
	}: RequestInit & {
		files?: string[];
		pages?: PagesMetadata;
		contentType?: string;
		host?: string;
		wrap?: (file: string) => string;
	} = {}
) {
	const ctx = createExecutionContext();
	const response = await handlePagesRequest(
		new Request(`https://${host}${path}`, { redirect: "manual", ...init }),
		{ JAEGER: mockJaegerBinding() } as SharedBindings,
		normalizeConfiguration({ pages }),
		async (pathname) => (files.includes(pathname) ? pathname : null),
		async (eTag) => ({
			readableStream: new Response(wrap(eTag)).body as ReadableStream,
			contentType: contentType || undefined,
			cacheStatus: "HIT",
		}),
		new Analytics(),
		ctx
	);
	const body = await response.text();
	await waitOnExecutionContext(ctx);
	return { response, status: response.status, body };
}

describe("[Asset Worker] `handlePagesRequest`", () => {
	const files = [
		"/index.html",
		"/about.html",
		"/dir/index.html",
		"/both",
		"/both.html",
		"/[slug].html",
		"/a+b.txt",
		"/a/b.txt",
		"/blog/404.html",
		"/404.html",
	];

	it.for([
		["/", "/index.html"],
		["/about", "/about.html"],
		["/dir/", "/dir/index.html"],
		["/both.html", "/both.html"],
		// Served under the spelling that was requested, without a redirect.
		["/[slug]", "/[slug].html"],
		["/%5Bslug%5D", "/[slug].html"],
		["/a+b.txt", "/a+b.txt"],
		["/a%2Fb.txt", "/a/b.txt"],
		["//a//b.txt", "/a/b.txt"],
	] as const)("serves %s", async ([path, file], { expect }) => {
		expect(await serve(path, { files })).toMatchObject({
			status: 200,
			body: file,
		});
	});

	it.for([
		["/index", "/"],
		["/index.html?a=1", "/?a=1"],
		["/about.html", "/about"],
		["/about/", "/about"],
		["/dir", "/dir/"],
		["/dir/index", "/dir/"],
		["/dir/index/", "/dir/"],
		["/[slug].html", "/%5Bslug%5D"],
		// Redirects without checking that the target exists.
		["/missing/index", "/missing/"],
		["/%2F%2Fevil.com/index", "/evil.com/"],
	] as const)("redirects %s", async ([path, location], { expect }) => {
		const { response, status } = await serve(path, { files });
		expect(status).toBe(308);
		expect(response.headers.get("Location")).toBe(location);
	});

	it.for([
		["/missing", "/404.html"],
		["/dir.html", "/404.html"],
		["/%zz", "/404.html"],
		["/blog/missing/page", "/blog/404.html"],
	] as const)("returns a 404 for %s", async ([path, file], { expect }) => {
		expect(await serve(path, { files })).toMatchObject({
			status: 404,
			body: file,
		});
	});

	it("serves /index.html where no 404.html applies", async ({ expect }) => {
		const spa = { files: ["/index.html", "/blog/404.html"] };
		expect((await serve("/missing", spa)).body).toBe("/index.html");
		expect((await serve("/blog/missing", spa)).status).toBe(404);
		const headers = { "CF-Worker": "deprecated-pages=disable-spa-mode" };
		expect((await serve("/missing", { ...spa, headers })).status).toBe(404);
		expect(await serve("/missing", { files: [] })).toMatchObject({
			status: 404,
			body: "",
		});
	});

	it("rejects other methods, even for missing paths", async ({ expect }) => {
		expect((await serve("/missing", { method: "POST" })).status).toBe(405);
	});

	it("validates assets but not the 404 page", async ({ expect }) => {
		const validate = (path: string, eTag: string) =>
			serve(path, { headers: { "If-None-Match": eTag } });
		expect((await validate("/about", '"/about.html"')).status).toBe(304);
		expect((await validate("/about", 'W/"/about.html"')).status).toBe(304);
		expect((await validate("/missing", '"/404.html"')).status).toBe(404);
	});

	it("applies redirects and headers, ignoring repeated slashes", async ({
		expect,
	}) => {
		const pages: PagesMetadata = {
			redirects: {
				version: 1,
				staticRules: { "/old": { status: 301, to: "/about", lineNumber: 1 } },
				rules: { "/proxy/*": { status: 200, to: "/:splat" } },
			},
			headers: { version: 2, rules: { "/proxy/*": { set: { "X-A": "1" } } } },
		};
		const { response } = await serve("//old", { pages });
		expect(response.status).toBe(301);
		expect(response.headers.get("Location")).toBe("/about");

		const proxied = await serve("/proxy//about", { pages });
		expect(proxied.body).toBe("/about.html");
		expect(proxied.response.headers.get("X-A")).toBe("1");
	});

	describe("headers", () => {
		const getHeaders = async (...args: Parameters<typeof serve>) =>
			Object.fromEntries((await serve(...args)).response.headers);

		it("sets the default headers", async ({ expect }) => {
			expect(await getHeaders("/about")).toEqual({
				"access-control-allow-origin": "*",
				"cache-control": "public, max-age=0, must-revalidate",
				"cf-cache-status": "HIT",
				"content-type": "text/html; charset=utf-8",
				etag: '"/about.html"',
				"referrer-policy": "strict-origin-when-cross-origin",
				"x-content-type-options": "nosniff",
			});
			expect(await getHeaders("/about.html")).toEqual({
				"access-control-allow-origin": "*",
				location: "/about",
				"referrer-policy": "strict-origin-when-cross-origin",
			});
		});

		it("lets custom headers replace and remove the defaults", async ({
			expect,
		}) => {
			const rules = {
				"/*": {
					set: { "access-control-allow-origin": "https://a.example" },
					unset: ["referrer-policy"],
				},
			};
			const headers = await getHeaders("/about", {
				pages: { headers: { version: 2, rules } },
			});
			expect(headers["access-control-allow-origin"]).toBe("https://a.example");
			expect(headers).not.toHaveProperty("referrer-policy");
		});

		it("never lets a 404 be stored", async ({ expect }) => {
			const rules = { "/*": { set: { "cache-control": "max-age=500" } } };
			const headers = await getHeaders("/missing", {
				pages: { headers: { version: 2, rules } },
			});
			expect(headers["cache-control"]).toBe("no-store");
			expect(headers).not.toHaveProperty("etag");
		});

		it("completes the content type", async ({ expect }) => {
			const getType = async (contentType?: string) =>
				(await getHeaders("/about", { contentType }))["content-type"];
			expect(await getType("text/css; charset=ascii")).toBe(
				"text/css; charset=ascii"
			);
			expect(await getType("image/png")).toBe("image/png");
			expect(await getType("")).toBe("application/octet-stream");
		});

		it("marks only preview hosts as noindex", async ({ expect }) => {
			const getRobots = async (host: string) =>
				(await getHeaders("/about", { host }))["x-robots-tag"];
			expect(await getRobots("branch.project.pages.dev")).toBe("noindex");
			expect(await getRobots("project.pages.dev")).toBeUndefined();
			expect(await getRobots("a.b.example.com")).toBeUndefined();
		});
	});

	it("adds the analytics script to HTML assets only", async ({ expect }) => {
		const analytics = (path: string, contentType?: string) =>
			serve(path, {
				pages: { analytics: { version: 1, token: "abc" } },
				contentType,
				wrap: (file) => `<body>${file}</body>`,
			});

		const page = await analytics("/about");
		expect(page.body).toContain(`data-cf-beacon='{"token": "abc"}'`);
		expect(page.response.headers.get("X-CF-Pages-Analytics")).toBe("1");
		expect(page.response.headers.get("ETag")).toBe('"/about.html"');

		expect((await analytics("/about", "text/css")).body).not.toContain("abc");
		expect((await analytics("/missing")).body).not.toContain("abc");
	});

	it("limits requests over the limit unless the project fails open", async ({
		expect,
	}) => {
		const headers = { "Cloudflare-Pages-Error-Code": "1046" };
		const getStatus = async (init: Parameters<typeof serve>[1]) =>
			(await serve("/about", init)).status;
		expect(await getStatus({ headers, pages: { failOpen: false } })).toBe(429);
		expect(await getStatus({ headers, pages: { failOpen: true } })).toBe(200);
		expect(await getStatus({ headers })).toBe(200);
		expect(await getStatus({ pages: { failOpen: false } })).toBe(200);
	});

	it("serves assets that a later deployment removed", async ({ expect }) => {
		const host = "preserved.example.com";
		await serve("/app.js", { host, files: ["/app.js"], contentType: "a/b" });

		const { response, body } = await serve("/app.js", { host });
		expect(response.status).toBe(200);
		expect(body).toBe("/app.js");
		expect(response.headers.get("Content-Type")).toBe("a/b");
		expect(response.headers.get("X-Robots-Tag")).toBe("noindex");

		const headers = { "If-None-Match": '"/app.js"' };
		expect((await serve("/app.js", { host, headers })).status).toBe(304);
		expect((await serve("/other.js", { host })).status).toBe(404);
	});

	it("does not preserve the SPA fallback", async ({ expect }) => {
		const host = "spa.example.com";
		await serve("/missing", { host, files: ["/index.html"] });
		expect((await serve("/missing", { host })).status).toBe(404);
	});

	it("adds a Link header from the second response on", async ({ expect }) => {
		const getLink = async (head: string) => {
			const init = {
				host: `${crypto.randomUUID()}.example.com`,
				pages: { deploymentId: "d1" },
				wrap: () => `<head>${head}</head>`,
			};
			const first = await serve("/about", init);
			expect(first.response.headers.get("Link")).toBeNull();
			return (await serve("/about", init)).response.headers.get("Link");
		};

		expect(
			await getLink(
				`<link rel="preload" as="style" href="/a.css"><link rel="preconnect" href="https://b.example">`
			)
		).toBe(
			`</a.css>; rel="preload"; as=style, <https://b.example>; rel="preconnect"`
		);
		expect(
			await getLink(`<base href="/dir/"><link rel="modulepreload" href="a.js">`)
		).toMatch(/^<https:\/\/[^/]+\/dir\/a\.js>; rel="modulepreload"$/);
		expect(
			await getLink(
				`<link rel="stylesheet" href="/a.css"><link rel="preload" href="/b" crossorigin>`
			)
		).toBeNull();
	});

	it("reads the metadata format of old deployments", async ({ expect }) => {
		const { pages } = AssetConfigSchema.parse({
			pages: {
				redirects: { version: 1, rules: { "/o": { status: 302, to: "/" } } },
				headers: { version: 1, rules: { "/*": { "X-A": "1" } } },
			},
		});
		const { response } = await serve("/o", { pages });
		expect(response.status).toBe(302);
		expect(response.headers.get("X-A")).toBe("1");
	});

	it("claims every request that no route sends to a Function", async ({
		expect,
	}) => {
		const claimed = await canFetch(
			new Request("https://example.com/missing", { method: "POST" }),
			{ JAEGER: mockJaegerBinding() } as SharedBindings,
			normalizeConfiguration({ pages: {} }),
			async () => null
		);
		expect(claimed).toBe(true);
	});
});
