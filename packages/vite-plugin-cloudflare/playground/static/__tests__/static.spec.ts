/// <reference lib="dom" />

import { test } from "vitest";
import { page, viteTestUrl } from "../../__test-utils__";

test("returns the correct home page", async ({ expect }) => {
	const content = await page.textContent("h1");
	expect(content).toBe("Vite + TypeScript");
});

test("transforms images via /cdn-cgi/image/", async ({ expect }) => {
	const response = await fetch(
		`${viteTestUrl}/cdn-cgi/image/width=100,format=webp/image.png`
	);
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toBe("image/webp");
	expect(response.headers.get("cf-resized")).toBe("internal=ok/m");
	const bytes = Array.from(new Uint8Array(await response.arrayBuffer()));
	const width = await page.evaluate(async (imageBytes) => {
		const image = await createImageBitmap(
			new Blob([new Uint8Array(imageBytes)])
		);
		const imageWidth = image.width;
		image.close();
		return imageWidth;
	}, bytes);
	expect(width).toBe(100);
});
