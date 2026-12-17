import { describe, it } from "vitest";

const LANDING = "https://playground-testing.devprod.cloudflare.dev";
const PREVIEW = "https://random-data.playground-testing.devprod.cloudflare.dev";

describe("Playground landing page", () => {
	it.for(["/", "/playground", "/playground/"])(
		"serves the landing page at %s",
		async (pathname, { expect }) => {
			const response = await fetch(`${LANDING}${pathname}`, {
				redirect: "manual",
			});
			expect(response.status).toBe(200);
			expect(response.headers.getSetCookie()).not.toContainEqual(
				expect.stringMatching(/^user=/)
			);
			const html = await response.text();
			expect(html).toContain("npx cf init");
			expect(html).toContain(
				"https://github.com/cloudflare/developer-platform/issues/219"
			);
		}
	);

	it("serves the bundled copy script", async ({ expect }) => {
		const html = await fetch(`${LANDING}/playground`).then((response) =>
			response.text()
		);
		const script = html.match(/src="(\/playground\/assets\/[^"]+\.js)"/)?.[1];
		expect(script).toBeDefined();
		const response = await fetch(`${LANDING}${script}`, { redirect: "manual" });
		expect(response.status).toBe(200);
		expect(await response.text()).toContain("clipboard");
	});

	it("serves the existing flares asset", async ({ expect }) => {
		const response = await fetch(`${LANDING}/flares.png`, { method: "HEAD" });
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("image/png");
	});
});

describe("Retired Playground previews", () => {
	it.for([
		{ method: "POST", url: `${LANDING}/api/worker` },
		{ method: "POST", url: `${LANDING}/playground/api/worker` },
		{ method: "GET", url: `${PREVIEW}/` },
		{ method: "GET", url: `${PREVIEW}/flares.png` },
		{ method: "GET", url: `${PREVIEW}/.update-preview-token` },
		{ method: "OPTIONS", url: `${PREVIEW}/` },
	])("retires $method $url", async ({ method, url }, { expect }) => {
		const response = await fetch(url, { method, redirect: "manual" });
		expect(response.status).toBe(410);
		expect(response.headers.get("Cache-Control")).toBe("no-store");
		expect(await response.text()).toContain(
			"Playground previews have been retired"
		);
	});
});
