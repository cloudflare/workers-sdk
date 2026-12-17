import { afterAll, beforeAll, describe, test } from "vitest";
import { disposeWithRetry, useDispose } from "../../test-shared";
import {
	createMiniflare,
	sendCmdToWorker,
	TEST_VIDEO_BYTES,
	uploadTestVideo,
} from "./helpers";
import type { StreamVideo as Video } from "@cloudflare/workers-types";
import type { Miniflare } from "miniflare";

describe("Stream clips", () => {
	test("clip creates a new ready video from the source", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const source = await uploadTestVideo(mf);

		const clip = (await sendCmdToWorker(mf, "clip", {
			id: source.id,
			params: { startTimeSeconds: 1.5, endTimeSeconds: 4 },
		})) as Video;

		expect(clip.id).not.toBe(source.id);
		expect(clip.clippedFromId).toBe(source.id);
		expect(clip.duration).toBe(2.5);
		expect(clip.readyToStream).toBe(true);
		expect(clip.status.state).toBe("ready");
		expect(clip.size).toBe(source.size);
		expect(clip.meta).toEqual({});
		expect(clip.customerCode).toBe("placeholder");

		const details = (await sendCmdToWorker(mf, "video.details", {
			id: clip.id,
		})) as Video;
		expect(details.clippedFromId).toBe(source.id);
	});

	test("clip does not copy source settings", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const source = await uploadTestVideo(mf, {
			creator: "source-creator",
			meta: { name: "source" },
			allowedOrigins: ["example.com"],
			requireSignedURLs: true,
		});

		const clip = (await sendCmdToWorker(mf, "clip", {
			id: source.id,
			params: { startTimeSeconds: 0, endTimeSeconds: 1 },
		})) as Video;

		expect(clip.creator).toBeNull();
		expect(clip.meta).toEqual({});
		expect(clip.allowedOrigins).toEqual([]);
		expect(clip.requireSignedURLs).toBeNull();
		expect(clip.publicDetails).toBeNull();
	});

	test("clip stays playable after the source is deleted", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const source = await uploadTestVideo(mf);
		const clip = (await sendCmdToWorker(mf, "clip", {
			id: source.id,
			params: { startTimeSeconds: 0, endTimeSeconds: 1 },
		})) as Video;

		await sendCmdToWorker(mf, "video.delete", { id: source.id });

		const response = await mf.dispatchFetch(
			`http://placeholder/__cf_local/stream/${clip.id}/watch`
		);
		const bytes = new Uint8Array(await response.arrayBuffer());
		expect(response.status).toBe(200);
		expect(bytes).toEqual(TEST_VIDEO_BYTES);
	});

	test("clip of a clip cannot exceed the clip's duration", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const source = await uploadTestVideo(mf);
		const clip = (await sendCmdToWorker(mf, "clip", {
			id: source.id,
			params: { startTimeSeconds: 0, endTimeSeconds: 5 },
		})) as Video;

		await expect(
			sendCmdToWorker(mf, "clip", {
				id: clip.id,
				params: { startTimeSeconds: 0, endTimeSeconds: 6 },
			})
		).rejects.toThrow(
			"clip range must not exceed the duration of the parent media"
		);

		const nested = (await sendCmdToWorker(mf, "clip", {
			id: clip.id,
			params: { startTimeSeconds: 1, endTimeSeconds: 5 },
		})) as Video;
		expect(nested.clippedFromId).toBe(clip.id);
	});

	test("clip of a clip accepts a fractional end matching the clip's duration", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const source = await uploadTestVideo(mf);
		const clip = (await sendCmdToWorker(mf, "clip", {
			id: source.id,
			params: { startTimeSeconds: 0.1, endTimeSeconds: 0.3 },
		})) as Video;
		expect(clip.duration).toBe(0.2);

		const nested = (await sendCmdToWorker(mf, "clip", {
			id: clip.id,
			params: { startTimeSeconds: 0, endTimeSeconds: 0.2 },
		})) as Video;
		expect(nested.clippedFromId).toBe(clip.id);
	});

	describe("validation", () => {
		let mf: Miniflare;
		let source: Video;

		beforeAll(async () => {
			mf = createMiniflare();
			source = await uploadTestVideo(mf);
		});

		afterAll(async () => {
			await disposeWithRetry(mf);
		});

		test("clip of a non-existent video throws", async ({ expect }) => {
			await expect(
				sendCmdToWorker(mf, "clip", {
					id: "00000000-0000-0000-0000-000000000000",
					params: { startTimeSeconds: 0, endTimeSeconds: 1 },
				})
			).rejects.toThrow("Video not found");
		});

		test.for([
			{
				name: "negative start",
				params: { startTimeSeconds: -1, endTimeSeconds: 1 },
				message: "negative input ranges failed validation",
			},
			{
				name: "zero end",
				params: { startTimeSeconds: 0, endTimeSeconds: 0 },
				message: "end time seconds failed validation for being 0",
			},
			{
				name: "start after end",
				params: { startTimeSeconds: 5, endTimeSeconds: 2 },
				message: "start time must be strictly less than the end time",
			},
			{
				name: "non-numeric times",
				params: { startTimeSeconds: "0", endTimeSeconds: 1 },
				message: "startTimeSeconds and endTimeSeconds must be numbers",
			},
			{
				name: "missing params",
				params: undefined,
				message: "startTimeSeconds and endTimeSeconds must be numbers",
			},
		])("clip rejects $name", async ({ params, message }, { expect }) => {
			await expect(
				sendCmdToWorker(mf, "clip", { id: source.id, params })
			).rejects.toThrow(message);
		});
	});
});
