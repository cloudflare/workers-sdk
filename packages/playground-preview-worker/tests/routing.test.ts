import { it, vi } from "vitest";
import worker from "../src/index";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));

const origin = "https://playground.devprod.cloudflare.dev";

it.for([
	["GET", "/"],
	["GET", "/playground"],
	["GET", "/playground/"],
	["HEAD", "/playground"],
] as const)(
	"serves the landing page for %s %s",
	async ([method, path], { expect }) => {
		const request = new Request(`${origin}${path}?ref=docs`, { method });
		const asset = new Response();
		const fetch = vi.fn<Fetcher["fetch"]>().mockResolvedValue(asset);

		expect(await worker.fetch(request, { ASSETS: { fetch } })).toBe(asset);
		expect(fetch).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ url: `${origin}/index.html?ref=docs`, method })
		);
	}
);

it.for([
	["GET", "https://example.cloudflarepreviews.com/playground/assets/app.css"],
	["POST", `${origin}/playground`],
	["GET", `${origin}/.update-preview-token`],
	["GET", `${origin}/api/preview`],
	["GET", `${origin}/playground/api/preview`],
] as const)("returns 410 for %s %s", async ([method, url], { expect }) => {
	const fetch = vi.fn<Fetcher["fetch"]>();
	const response = await worker.fetch(new Request(url, { method }), {
		ASSETS: { fetch },
	});

	expect(response.status).toBe(410);
	expect(response.headers.get("Cache-Control")).toBe("no-store");
	expect(fetch).not.toHaveBeenCalled();
});

it.for(["GET", "HEAD"])(
	"restores the public proxy's stripped asset prefix for %s requests",
	async (method, { expect }) => {
		const request = new Request(`${origin}/assets/app.css?ref=docs`, {
			method,
		});
		const asset = new Response();
		const fetch = vi.fn<Fetcher["fetch"]>().mockResolvedValue(asset);

		expect(await worker.fetch(request, { ASSETS: { fetch } })).toBe(asset);
		expect(fetch).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				url: `${origin}/playground/assets/app.css?ref=docs`,
				method,
			})
		);
	}
);

it("forwards asset requests unchanged", async ({ expect }) => {
	const request = new Request(`${origin}/playground/assets/app.css`);
	const asset = new Response("body {}");
	const fetch = vi.fn<Fetcher["fetch"]>().mockResolvedValue(asset);

	expect(await worker.fetch(request, { ASSETS: { fetch } })).toBe(asset);
	expect(fetch).toHaveBeenCalledExactlyOnceWith(request);
});
