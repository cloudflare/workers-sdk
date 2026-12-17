import { describe, it } from "vitest";

const LANDING = "https://playground-testing.devprod.cloudflare.dev";
const PREVIEW = "https://random-data.playground-testing.devprod.cloudflare.dev";

describe("Retired Playground preview Worker", () => {
	it("does not set a session cookie on the landing page", async ({
		expect,
	}) => {
		const response = await fetch(LANDING, { redirect: "manual" });
		expect(response.status).not.toBe(410);
		expect(response.headers.getSetCookie()).not.toContainEqual(
			expect.stringMatching(/^user=/)
		);
		await response.body?.cancel();
	});

	it.for([
		{ method: "POST", url: `${LANDING}/api/worker` },
		{ method: "POST", url: `${LANDING}/playground/api/worker` },
		{ method: "GET", url: `${PREVIEW}/` },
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
