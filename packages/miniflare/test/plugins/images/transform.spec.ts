import { Miniflare } from "miniflare";
import sharp from "sharp";
import { afterAll, beforeAll, describe, test } from "vitest";
import { singleModuleManifest } from "../../test-shared";
import type { MiniflareOptions } from "miniflare";

// A worker that runs env.IMAGES.input(...).transform(...).output(...) with
// the transform/format supplied via query params, mirroring the production
// Images binding transform pattern.
const WORKER_SCRIPT = `
export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (url.pathname === "/info") {
			return Response.json(await env.IMAGES.info(request.body));
		}
		const format = url.searchParams.get("format") || "image/png";
		if (url.pathname === "/chain") {
			const steps = JSON.parse(url.searchParams.get("steps") || "[]");
			let chain = env.IMAGES.input(request.body);
			for (const step of steps) {
				chain = chain.transform(step);
			}
			const result = await chain.output({ format });
			return result.response();
		}
		const transform = JSON.parse(url.searchParams.get("transform") || "{}");
		const result = await env.IMAGES.input(request.body)
			.transform(transform)
			.output({ format });
		return result.response();
	},
};
`;

describe("Images binding local transforms", () => {
	let mf: Miniflare;
	// 200x100, top half white, bottom half red - lets gravity-dependent crops
	// be distinguished by sampling a corner pixel.
	let sourcePng: Buffer;

	beforeAll(async () => {
		const top = await sharp({
			create: {
				width: 200,
				height: 50,
				channels: 3,
				background: { r: 255, g: 255, b: 255 },
			},
		})
			.png()
			.toBuffer();
		const bottom = await sharp({
			create: {
				width: 200,
				height: 50,
				channels: 3,
				background: { r: 255, g: 0, b: 0 },
			},
		})
			.png()
			.toBuffer();

		sourcePng = await sharp({
			create: { width: 200, height: 100, channels: 3, background: "#000000" },
		})
			.composite([
				{ input: top, top: 0, left: 0 },
				{ input: bottom, top: 50, left: 0 },
			])
			.png()
			.toBuffer();

		mf = new Miniflare({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-04-01",
						manifest: singleModuleManifest(WORKER_SCRIPT),
						env: { IMAGES: { type: "images" } },
					},
				},
			],
		} satisfies MiniflareOptions);
	});

	afterAll(() => mf.dispose());

	async function transform(
		transformOpts: Record<string, unknown>,
		format = "image/png",
		source: Buffer = sourcePng
	) {
		const params = new URLSearchParams({
			transform: JSON.stringify(transformOpts),
			format,
		});
		const res = await mf.dispatchFetch(`http://localhost/?${params}`, {
			method: "POST",
			body: source,
		});
		const body = Buffer.from(await res.arrayBuffer());
		return { res, body };
	}

	async function transformChain(
		steps: Record<string, unknown>[],
		format = "image/png",
		source: Buffer = sourcePng
	) {
		const params = new URLSearchParams({
			steps: JSON.stringify(steps),
			format,
		});
		const res = await mf.dispatchFetch(`http://localhost/chain?${params}`, {
			method: "POST",
			body: source,
		});
		const body = Buffer.from(await res.arrayBuffer());
		return { res, body };
	}

	// The 200x100 white-top/red-bottom source as a JPEG tagged with EXIF
	// orientation 6 ("rotate 90 degrees clockwise to display") - the layout phone cameras
	// use for portrait photos. A production-matching transform bakes that
	// rotation in, producing an upright 100x200 image with red on the left
	// (the source's bottom half) and white on the right.
	async function exifRotatedJpeg(expect: import("vitest").ExpectStatic) {
		const source = await sharp(sourcePng)
			.jpeg({ quality: 95 })
			.withMetadata({ orientation: 6 })
			.toBuffer();
		expect((await sharp(source).metadata()).orientation).toBe(6);
		return source;
	}

	async function pixelAt(body: Buffer, x: number, y: number) {
		const { data, info } = await sharp(body)
			.raw()
			.toBuffer({ resolveWithObject: true });
		const offset = (y * info.width + x) * info.channels;
		return {
			r: data[offset],
			g: data[offset + 1],
			b: data[offset + 2],
		};
	}

	test("fit:cover resizes to exact dimensions", async ({ expect }) => {
		const { body } = await transform({ width: 50, height: 50, fit: "cover" });
		const meta = await sharp(body).metadata();
		expect(meta.width).toBe(50);
		expect(meta.height).toBe(50);
	});

	test("fit:contain does not pad with black bars (matches cf.image)", async ({
		expect,
	}) => {
		// Regression test for the removed resolveImagesBindingFit: the binding
		// and cf.image previously diverged here (binding letterboxed fit:"contain"
		// with black bars), but production treats them identically - shrink to
		// fit within the box, preserving aspect ratio, no padding.
		const { body } = await transform({
			width: 50,
			height: 50,
			fit: "contain",
		});
		const meta = await sharp(body).metadata();
		expect(meta.width).toBe(50);
		expect(meta.height).toBe(25);
	});

	test("default fit (unspecified) does not letterbox with black bars", async ({
		expect,
	}) => {
		// Before the fix this hardcoded sharp's fit:"contain" (letterbox to the
		// exact requested box), padding the extra space with black. With a
		// production-matching default the output instead shrinks to fit within
		// the box, preserving aspect ratio, with no padded dimensions at all.
		const { body } = await transform({ width: 50, height: 50 });
		const meta = await sharp(body).metadata();
		expect(meta.width).toBe(50);
		expect(meta.height).toBe(25);
	});

	test("gravity:top crops from the top of the image", async ({ expect }) => {
		// 200x20 (10:1, scale=1 - a pure crop with no resampling) keeps rows
		// 0-19 of the source, solidly inside the white top half. 50x25 (same
		// 2:1 aspect as the source) needs no crop at all and makes gravity a
		// no-op; 100x25 crops but lands the sampled row exactly on the
		// white/red seam, blurring the two colors together via resampling.
		const { body } = await transform({
			width: 200,
			height: 20,
			fit: "cover",
			gravity: "top",
		});
		const { r, g, b } = await pixelAt(body, 0, 0);
		// Top half of the source is white.
		expect([r, g, b]).toEqual([255, 255, 255]);
	});

	test("gravity:bottom crops from the bottom of the image", async ({
		expect,
	}) => {
		// See gravity:top above - 200x20 keeps rows 80-99, solidly inside
		// the red bottom half, avoiding both the no-op (50x25) and the
		// seam-blur (100x25) problems.
		const { body } = await transform({
			width: 200,
			height: 20,
			fit: "cover",
			gravity: "bottom",
		});
		const { r, g, b } = await pixelAt(body, 0, 0);
		// Bottom half of the source is red.
		expect([r, g, b]).toEqual([255, 0, 0]);
	});

	test("fit:pad fills the padded area with the requested background", async ({
		expect,
	}) => {
		const { body } = await transform({
			width: 100,
			height: 100,
			fit: "pad",
			background: "#00ff00",
		});
		const meta = await sharp(body).metadata();
		expect(meta.width).toBe(100);
		expect(meta.height).toBe(100);
		// Top-left corner falls in the padded area for a 200x100 source
		// padded out to a 100x100 square - should be green, not black.
		const { r, g, b } = await pixelAt(body, 0, 0);
		expect([r, g, b]).toEqual([0, 255, 0]);
	});

	test("fit:pad without an explicit background defaults to white", async ({
		expect,
	}) => {
		const { body } = await transform({
			width: 100,
			height: 100,
			fit: "pad",
		});
		const { r, g, b } = await pixelAt(body, 0, 0);
		expect([r, g, b]).toEqual([255, 255, 255]);
	});

	test("EXIF orientation is applied before transforms (matches production)", async ({
		expect,
	}) => {
		// Production auto-orients per EXIF before transforming. Without it the
		// 200x100 source would pass through sideways as 200x100.
		const { body } = await transform(
			{},
			"image/png",
			await exifRotatedJpeg(expect)
		);
		const meta = await sharp(body).metadata();
		expect(meta.width).toBe(100);
		expect(meta.height).toBe(200);

		// After the 90 degrees clockwise rotation the source's red bottom half lands on the
		// left and the white top half on the right. JPEG encoding is lossy, so
		// sample deep inside each half and allow small artifacts.
		const left = await pixelAt(body, 25, 100);
		expect(left.r).toBeGreaterThan(240);
		expect(left.g).toBeLessThan(15);
		expect(left.b).toBeLessThan(15);
		const right = await pixelAt(body, 75, 100);
		expect(right.r).toBeGreaterThan(240);
		expect(right.g).toBeGreaterThan(240);
		expect(right.b).toBeGreaterThan(240);
	});

	test("EXIF orientation composes with resize", async ({ expect }) => {
		// width applies to the upright (100x200) image, not the stored
		// sideways (200x100) pixels.
		const { body } = await transform(
			{ width: 50 },
			"image/png",
			await exifRotatedJpeg(expect)
		);
		const meta = await sharp(body).metadata();
		expect(meta.width).toBe(50);
		expect(meta.height).toBe(100);
	});
	test("trim extracts a region by coordinates or edge insets", async ({
		expect,
	}) => {
		// Top half (0..49) is white, bottom half (50..99) is red.
		const { body: bottomRect } = await transform({
			trim: { left: 20, top: 50, width: 80, height: 50 },
		});
		const bottomMeta = await sharp(bottomRect).metadata();
		expect(bottomMeta.width).toBe(80);
		expect(bottomMeta.height).toBe(50);
		expect(await pixelAt(bottomRect, 40, 25)).toEqual({ r: 255, g: 0, b: 0 });

		// Edge insets: cut 50px off bottom, 40px off left, 60px off right -> 100x50 white region.
		const { body: topInset } = await transform({
			trim: { left: 40, right: 60, bottom: 50 },
		});
		const topMeta = await sharp(topInset).metadata();
		expect(topMeta.width).toBe(100);
		expect(topMeta.height).toBe(50);
		expect(await pixelAt(topInset, 50, 25)).toEqual({
			r: 255,
			g: 255,
			b: 255,
		});

		// right + width and bottom + height positioning.
		const { body: rightBottom } = await transform({
			trim: { right: 10, width: 60, bottom: 0, height: 40 },
		});
		const rightBottomMeta = await sharp(rightBottom).metadata();
		expect(rightBottomMeta.width).toBe(60);
		expect(rightBottomMeta.height).toBe(40);
		expect(await pixelAt(rightBottom, 30, 20)).toEqual({ r: 255, g: 0, b: 0 });
	});

	test("chained transforms execute in pipeline order (resize -> trim -> resize)", async ({
		expect,
	}) => {
		// 1) resize 200x100 -> 100x50 (top 0..24 white, bottom 25..49 red)
		// 2) trim bottom red half in the resized 100x50 coordinate space
		// 3) resize 100x25 -> 40x40 (cover)
		const { body } = await transformChain([
			{ width: 100, height: 50, fit: "contain" },
			{ trim: { left: 0, top: 25, width: 100, height: 25 } },
			{ width: 40, height: 40, fit: "cover" },
		]);
		const meta = await sharp(body).metadata();
		expect(meta.width).toBe(40);
		expect(meta.height).toBe(40);
		expect(await pixelAt(body, 20, 20)).toEqual({ r: 255, g: 0, b: 0 });
	});

	test("EXIF orientation composes with trim", async ({ expect }) => {
		// Upright image is 100x200 with red left half (0..49) and white right half (50..99).
		const { body } = await transform(
			{ trim: { left: 0, top: 0, width: 50, height: 100 } },
			"image/png",
			await exifRotatedJpeg(expect)
		);
		const meta = await sharp(body).metadata();
		expect(meta.width).toBe(50);
		expect(meta.height).toBe(100);
		const center = await pixelAt(body, 25, 50);
		expect(center.r).toBeGreaterThan(240);
		expect(center.g).toBeLessThan(15);
		expect(center.b).toBeLessThan(15);
	});

	test("info reports stored dimensions for an EXIF-rotated image", async ({
		expect,
	}) => {
		const source = await exifRotatedJpeg(expect);
		const response = await mf.dispatchFetch("http://localhost/info", {
			method: "POST",
			body: source,
		});
		expect(await response.json()).toMatchObject({ width: 200, height: 100 });
	});
});
