import fs from "node:fs/promises";
import path from "node:path";
import { Miniflare, STREAM_COMPAT_DATE } from "miniflare";
import { describe, test } from "vitest";
import {
	singleModuleManifest,
	useDispose,
	useServer,
	useTmp,
} from "../../test-shared";
import {
	createMiniflare,
	FAKE_TIME_START,
	getStreamObjectControl,
	sendCmdToWorker,
	staticBytesListener,
	statusListener,
	TEST_IMAGE_BYTES,
	TEST_VIDEO_BYTES,
	uploadTestVideo,
	WORKER_SCRIPT,
} from "./helpers";
import type {
	StreamCaption as Caption,
	StreamDownloadGetResponse as DownloadGetResponse,
	StreamVideo as Video,
	StreamWatermark as Watermark,
} from "@cloudflare/workers-types";
import type { MiniflareOptions } from "miniflare";

describe("Stream videos", () => {
	test("upload and retrieve details", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		expect(video.id).toBeTruthy();
		expect(video.readyToStream).toBe(true);
		expect(video.status.state).toBe("ready");
		expect(video.size).toBe(TEST_VIDEO_BYTES.byteLength);
		expect(video.created).toBeTruthy();
		expect(video.modified).toBeTruthy();
		expect(video.hlsPlaybackUrl).toContain(video.id);
		expect(video.dashPlaybackUrl).toContain(video.id);
		expect(video.preview).toMatch(
			new RegExp(`^http://.*?/__cf_local/stream/${video.id}/watch$`)
		);
		expect(video.customerCode).toBe("placeholder");
		expect(video.hlsPlaybackUrl).toContain(
			`https://customer-${video.customerCode}.cloudflarestream.com/`
		);

		const details = (await sendCmdToWorker(mf, "video.details", {
			id: video.id,
		})) as Video;
		expect(details.id).toBe(video.id);
		expect(details.readyToStream).toBe(true);
		expect(details.customerCode).toBe("placeholder");
	});

	test("upload with params", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
			params: {
				creator: "test-creator",
				meta: { title: "Test Video" },
				requireSignedURLs: true,
				thumbnailTimestampPct: 0.5,
			},
		})) as Video;

		expect(video.creator).toBe("test-creator");
		expect(video.meta).toEqual({ title: "Test Video" });
		expect(video.requireSignedURLs).toBe(true);
		expect(video.thumbnailTimestampPct).toBe(0.5);
	});

	test("upload from URL propagates fetch failures", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(statusListener(500, "Boom"));

		await expect(
			sendCmdToWorker(mf, "upload.fromUrl", {
				url: videoUrl.toString(),
			})
		).rejects.toThrow("Failed to fetch video from URL: 500 Boom");
	});

	test("throw when getting details for non existent video", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "video.details", {
				id: "00000000-0000-0000-0000-000000000000",
			})
		).rejects.toThrow("Video not found");
	});

	test("update video metadata", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		const originalModified = video.modified;

		const updated = (await sendCmdToWorker(mf, "video.update", {
			id: video.id,
			params: {
				creator: "new-creator",
				meta: { description: "Updated" },
			},
		})) as Video;

		expect(updated.id).toBe(video.id);
		expect(updated.creator).toBe("new-creator");
		expect(updated.meta).toEqual({ description: "Updated" });
		expect(updated.modified).not.toBe(originalModified);
	});

	test("throws when updating non existent video", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "video.update", {
				id: "00000000-0000-0000-0000-000000000000",
				params: { creator: "nobody" },
			})
		).rejects.toThrow("Video not found");
	});

	test("delete video", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await sendCmdToWorker(mf, "video.delete", { id: video.id });

		await expect(
			sendCmdToWorker(mf, "video.details", { id: video.id })
		).rejects.toThrow("Video not found");
	});

	test("throws when deleting non existent video", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "video.delete", {
				id: "00000000-0000-0000-0000-000000000000",
			})
		).rejects.toThrow("Video not found");
	});

	test("partial update preserves untouched fields", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
			params: {
				creator: "original-creator",
				meta: { title: "Original" },
				requireSignedURLs: true,
				thumbnailTimestampPct: 0.3,
			},
		})) as Video;

		// Only update creator — all other fields should be preserved
		const updated = (await sendCmdToWorker(mf, "video.update", {
			id: video.id,
			params: { creator: "new-creator" },
		})) as Video;

		expect(updated.creator).toBe("new-creator");
		expect(updated.meta).toEqual({ title: "Original" });
		expect(updated.requireSignedURLs).toBe(true);
		expect(updated.thumbnailTimestampPct).toBe(0.3);
	});

	test("update clears scheduledDeletion with null and leaves creator untouched on null", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const scheduledDeletion = new Date(
			Date.now() + 45 * 24 * 60 * 60 * 1000
		).toISOString();
		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
			params: {
				creator: "keep-on-null",
				scheduledDeletion,
			},
		})) as Video;

		expect(video.creator).toBe("keep-on-null");
		expect(video.scheduledDeletion).toBe(scheduledDeletion);

		const updated = (await sendCmdToWorker(mf, "video.update", {
			id: video.id,
			params: { creator: null, scheduledDeletion: null },
		})) as Video;

		expect(updated.creator).toBe("keep-on-null");
		expect(updated.scheduledDeletion).toBeNull();
	});

	test("update preserves creator and scheduledDeletion when passed explicit undefined over RPC", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const scheduledDeletion = new Date(
			Date.now() + 45 * 24 * 60 * 60 * 1000
		).toISOString();
		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
			params: {
				creator: "keep-me",
				scheduledDeletion,
			},
		})) as Video;

		const updated = (await sendCmdToWorker(mf, "video.update", {
			id: video.id,
			params: { meta: { title: "Updated" } },
			undefinedKeys: ["creator", "scheduledDeletion"],
		})) as Video;

		expect(updated.creator).toBe("keep-me");
		expect(updated.scheduledDeletion).toBe(scheduledDeletion);
		expect(updated.meta).toEqual({ title: "Updated" });

		await expect(
			sendCmdToWorker(mf, "video.update", {
				id: video.id,
				rawParams: null,
			})
		).rejects.toThrow("Invalid update parameters");
	});

	test("validates video fields, strips internal meta keys, and hides expired scheduledDeletion videos", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);
		const object = await getStreamObjectControl(mf);
		await object.enableFakeTimers(FAKE_TIME_START);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
			params: {
				meta: {
					title: "ok",
					"cf-internal": "drop",
					"CF-Upper": "drop",
					video: "drop",
				},
			},
		})) as Video;

		expect(video.readyToStreamAt).toBe(video.created);
		expect(video.input).toEqual({ width: -1, height: -1 });
		expect(video.liveInputId).toBeUndefined();
		expect(video.publicDetails).toEqual({
			title: null,
			share_link: null,
			channel_link: null,
			logo: null,
		});
		expect(video.meta).toEqual({ title: "ok" });

		await expect(
			sendCmdToWorker(mf, "video.update", {
				id: video.id,
				params: { allowedOrigins: ["https://example.com"] },
			})
		).rejects.toThrow("protocol");
		await expect(
			sendCmdToWorker(mf, "video.update", {
				id: video.id,
				params: { creator: "" },
			})
		).rejects.toThrow("creator");
		await expect(
			sendCmdToWorker(mf, "video.update", {
				id: video.id,
				params: { creator: "x".repeat(65) },
			})
		).rejects.toThrow("creator");
		await expect(
			sendCmdToWorker(mf, "video.update", {
				id: video.id,
				params: { thumbnailTimestampPct: 1.5 },
			})
		).rejects.toThrow("thumbnailTimestampPct");
		await expect(
			sendCmdToWorker(mf, "video.update", {
				id: video.id,
				params: { maxDurationSeconds: 0 },
			})
		).rejects.toThrow("maxDurationSeconds");

		const afterMaxDur = (await sendCmdToWorker(mf, "video.update", {
			id: video.id,
			params: {
				maxDurationSeconds: 120,
				meta: { keep: "yes", "cf-secret": "no", video: "no" },
			},
		})) as Video;
		expect(afterMaxDur.maxDurationSeconds).toBeNull();
		expect(afterMaxDur.meta).toEqual({ keep: "yes" });

		const dayMs = 24 * 60 * 60 * 1000;
		await expect(
			sendCmdToWorker(mf, "video.update", {
				id: video.id,
				params: {
					scheduledDeletion: new Date(
						FAKE_TIME_START + 29 * dayMs
					).toISOString(),
				},
			})
		).rejects.toThrow("minimum of 30 days");
		await expect(
			sendCmdToWorker(mf, "video.update", {
				id: video.id,
				params: {
					scheduledDeletion: new Date(
						FAKE_TIME_START + 1097 * dayMs
					).toISOString(),
				},
			})
		).rejects.toThrow("maximum of 1096 days");
		await expect(
			sendCmdToWorker(mf, "video.update", {
				id: video.id,
				params: {
					scheduledDeletion: new Date(FAKE_TIME_START + 45 * dayMs)
						.toISOString()
						.toLowerCase(),
				},
			})
		).rejects.toThrow("not valid RFC3339");

		const validDeletion = new Date(FAKE_TIME_START + 31 * dayMs).toISOString();
		const scheduled = (await sendCmdToWorker(mf, "video.update", {
			id: video.id,
			params: { scheduledDeletion: validDeletion },
		})) as Video;
		expect(scheduled.scheduledDeletion).toBe(validDeletion);

		await object.advanceFakeTime(32 * dayMs);
		await expect(
			sendCmdToWorker(mf, "video.details", { id: video.id })
		).rejects.toMatchObject({
			name: "NotFoundError",
			code: 10003,
			statusCode: 404,
		});
		expect(await sendCmdToWorker(mf, "videos.list")).toEqual([]);
		const watchResp = await fetch(video.preview as string);
		expect(watchResp.status).toBe(404);
	});

	test("normalizes scheduledDeletion timezone offsets and cleans up expired blobs on disk", async ({
		expect,
	}) => {
		const tmp = await useTmp();
		const mf = createMiniflare({ resourcePersistencePath: tmp });
		useDispose(mf);
		const object = await getStreamObjectControl(mf);
		// Fixed instant: 2027-01-01T00:00:00.000Z
		const startMs = Date.parse("2027-01-01T00:00:00.000Z");
		await object.enableFakeTimers(startMs);

		const posOffsetVideo = await uploadTestVideo(mf, {
			// 2027-02-01T03:00:00+02:00 === 2027-02-01T01:00:00.000Z
			scheduledDeletion: "2027-02-01T03:00:00+02:00",
		});
		expect(posOffsetVideo.scheduledDeletion).toBe("2027-02-01T01:00:00.000Z");

		const negOffsetVideo = await uploadTestVideo(mf, {
			// 2027-02-01T00:00:00-05:00 === 2027-02-01T05:00:00.000Z
			scheduledDeletion: "2027-02-01T00:00:00-05:00",
		});
		expect(negOffsetVideo.scheduledDeletion).toBe("2027-02-01T05:00:00.000Z");

		const wholeSecVideo = await uploadTestVideo(mf, {
			// Whole-second Z timestamp without milliseconds
			scheduledDeletion: "2027-02-01T02:00:00Z",
		});
		expect(wholeSecVideo.scheduledDeletion).toBe("2027-02-01T02:00:00.000Z");

		// Upload a caption onto posOffsetVideo so both video + caption blobs exist
		await sendCmdToWorker(mf, "captions.upload", {
			id: posOffsetVideo.id,
			language: "en",
			content: "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHi\n",
		});

		const blobsDir = path.join(tmp, "stream", "stream-data", "blobs");
		const blobsBefore = await fs.readdir(blobsDir);
		// 3 video blobs + 1 caption blob = 4 blobs
		expect(blobsBefore).toHaveLength(4);

		// 1ms before posOffsetVideo deadline (00:59:59.999Z): still active
		await object.advanceFakeTime(
			Date.parse("2027-02-01T00:59:59.999Z") - startMs
		);
		const stillActive = (await sendCmdToWorker(mf, "video.details", {
			id: posOffsetVideo.id,
		})) as Video;
		expect(stillActive.id).toBe(posOffsetVideo.id);

		// Exact deadline equality (01:00:00.000Z): posOffsetVideo expires;
		// explicit delete returns NotFoundError and physically purges its video + caption blobs
		await object.advanceFakeTime(1);
		await expect(
			sendCmdToWorker(mf, "video.delete", { id: posOffsetVideo.id })
		).rejects.toMatchObject({
			name: "NotFoundError",
			code: 10003,
			statusCode: 404,
		});
		const blobsAfterFirstExpiry = await fs.readdir(blobsDir);
		expect(blobsAfterFirstExpiry).toHaveLength(2);

		// 02:00:00.000Z: wholeSecVideo expires, negOffsetVideo (05:00Z) still active
		await object.advanceFakeTime(60 * 60 * 1000);
		const remaining = (await sendCmdToWorker(mf, "videos.list")) as Video[];
		expect(remaining.map((v) => v.id)).toEqual([negOffsetVideo.id]);
		const blobsAfterSecondExpiry = await fs.readdir(blobsDir);
		expect(blobsAfterSecondExpiry).toHaveLength(1);

		// 05:00:00.000Z: negOffsetVideo expires too
		await object.advanceFakeTime(3 * 60 * 60 * 1000);
		expect(await sendCmdToWorker(mf, "videos.list")).toEqual([]);
		const blobsAfterAllExpired = await fs.readdir(blobsDir);
		expect(blobsAfterAllExpired).toHaveLength(0);
	});

	test("normalizes legacy persisted scheduledDeletion timestamps on startup without premature deletion", async ({
		expect,
	}) => {
		const tmp = await useTmp();

		// Seed a persisted database containing legacy non-UTC and unparseable values
		const mf1 = createMiniflare({ resourcePersistencePath: tmp });
		const object1 = await getStreamObjectControl(mf1);
		const offsetVideo = await uploadTestVideo(mf1);
		const unparseableVideo = await uploadTestVideo(mf1);
		await object1.sqlQuery(
			"UPDATE _mf_stream_videos SET scheduled_deletion = ? WHERE id = ?",
			"2027-02-01T00:00:00-05:00",
			offsetVideo.id
		);
		await object1.sqlQuery(
			"UPDATE _mf_stream_videos SET scheduled_deletion = ? WHERE id = ?",
			"0000-not-a-timestamp",
			unparseableVideo.id
		);
		await mf1.dispose();

		// Reopen against the persisted DB; startup should normalize the offset row to 05:00Z
		const mf2 = createMiniflare({ resourcePersistencePath: tmp });
		useDispose(mf2);
		const object2 = await getStreamObjectControl(mf2);
		const beforeDeadlineMs = Date.parse("2027-02-01T01:30:00.000Z");
		await object2.enableFakeTimers(beforeDeadlineMs);

		const blobsDir = path.join(tmp, "stream", "stream-data", "blobs");

		// At 01:30Z (before 05:00Z), listing and playback must retain both videos and their blobs
		const listed = (await sendCmdToWorker(mf2, "videos.list")) as Video[];
		expect(listed.map((v) => v.id).sort()).toEqual(
			[offsetVideo.id, unparseableVideo.id].sort()
		);
		const restoredOffset = listed.find((v) => v.id === offsetVideo.id);
		expect(restoredOffset?.scheduledDeletion).toBe("2027-02-01T05:00:00.000Z");
		const watchResp = await fetch(restoredOffset?.preview as string);
		expect(watchResp.status).toBe(200);
		expect(await fs.readdir(blobsDir)).toHaveLength(2);

		// At 05:00Z (exact UTC deadline), offsetVideo expires and purges its blob,
		// while unparseable legacy value is not mistakenly treated as expired
		await object2.advanceFakeTime(
			Date.parse("2027-02-01T05:00:00.000Z") - beforeDeadlineMs
		);
		const afterDeadline = (await sendCmdToWorker(
			mf2,
			"videos.list"
		)) as Video[];
		expect(afterDeadline.map((v) => v.id)).toEqual([unparseableVideo.id]);
		expect(await fs.readdir(blobsDir)).toHaveLength(1);
	});
});

describe("Stream videos list", () => {
	test("list empty", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		const videos = (await sendCmdToWorker(mf, "videos.list")) as Video[];
		expect(videos).toEqual([]);
	});

	test("list all videos", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		await sendCmdToWorker(mf, "upload", { url: videoUrl.toString() });
		await sendCmdToWorker(mf, "upload", { url: videoUrl.toString() });
		await sendCmdToWorker(mf, "upload", { url: videoUrl.toString() });

		const videos = (await sendCmdToWorker(mf, "videos.list")) as Video[];
		expect(videos).toHaveLength(3);
		for (const v of videos) {
			expect(v.id).toBeTruthy();
		}
	});

	test("list with limit", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		for (let i = 0; i < 5; i++) {
			await sendCmdToWorker(mf, "upload", { url: videoUrl.toString() });
		}

		const limited = (await sendCmdToWorker(mf, "videos.list", {
			params: { limit: 2 },
		})) as Video[];
		expect(limited).toHaveLength(2);
	});

	test("list rejects invalid before comparison operator", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "videos.list", {
				params: { before: new Date().toISOString(), beforeComp: "wat" },
			})
		).rejects.toThrow("Invalid comparison operator: wat");
	});

	test("list rejects invalid after comparison operator", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "videos.list", {
				params: { after: new Date().toISOString(), afterComp: "wat" },
			})
		).rejects.toThrow("Invalid comparison operator: wat");
	});

	test("list ordered by created descending", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);
		const object = await getStreamObjectControl(mf);
		await object.enableFakeTimers(FAKE_TIME_START);

		const v1 = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await object.advanceFakeTime(5);
		const v2 = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await object.advanceFakeTime(5);
		const v3 = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		const videos = (await sendCmdToWorker(mf, "videos.list")) as Video[];
		// Newest first
		expect(videos[0].id).toBe(v3.id);
		expect(videos[1].id).toBe(v2.id);
		expect(videos[2].id).toBe(v1.id);
	});

	test("list filters by before date (default lt operator)", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);
		const object = await getStreamObjectControl(mf);
		await object.enableFakeTimers(FAKE_TIME_START);

		const v1 = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await object.advanceFakeTime(10_000);
		await sendCmdToWorker(mf, "upload", { url: videoUrl.toString() });

		// Filter to only videos created before a cutoff that excludes v2
		const cutoff = new Date(FAKE_TIME_START + 5_000).toISOString();
		const filtered = (await sendCmdToWorker(mf, "videos.list", {
			params: { before: cutoff },
		})) as Video[];

		expect(filtered).toHaveLength(1);
		expect(filtered[0].id).toBe(v1.id);
	});

	test("list filters by after date (default gte operator)", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);
		const object = await getStreamObjectControl(mf);
		await object.enableFakeTimers(FAKE_TIME_START);

		await sendCmdToWorker(mf, "upload", { url: videoUrl.toString() });
		await object.advanceFakeTime(10_000);
		const v2 = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		// Filter to only videos created at or after a cutoff that excludes v1
		const cutoff = new Date(FAKE_TIME_START + 5_000).toISOString();
		const filtered = (await sendCmdToWorker(mf, "videos.list", {
			params: { after: cutoff },
		})) as Video[];

		expect(filtered).toHaveLength(1);
		expect(filtered[0].id).toBe(v2.id);
	});

	test("list filters with combined before and after bounds", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);
		const object = await getStreamObjectControl(mf);
		await object.enableFakeTimers(FAKE_TIME_START);

		await sendCmdToWorker(mf, "upload", { url: videoUrl.toString() }); // t=0
		await object.advanceFakeTime(10_000);
		const v2 = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video; // t=10s
		await object.advanceFakeTime(10_000);
		await sendCmdToWorker(mf, "upload", { url: videoUrl.toString() }); // t=20s

		const after = new Date(FAKE_TIME_START + 5_000).toISOString();
		const before = new Date(FAKE_TIME_START + 15_000).toISOString();
		const filtered = (await sendCmdToWorker(mf, "videos.list", {
			params: { after, before },
		})) as Video[];

		expect(filtered).toHaveLength(1);
		expect(filtered[0].id).toBe(v2.id);
	});

	test("list with non-default comparison operators (gt, lte)", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);
		const object = await getStreamObjectControl(mf);
		await object.enableFakeTimers(FAKE_TIME_START);

		const v1 = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video; // t=0
		await object.advanceFakeTime(10_000);
		const v2 = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video; // t=10s

		// afterComp=gt with v1's exact created time should NOT include v1
		const afterGtResult = (await sendCmdToWorker(mf, "videos.list", {
			params: { after: v1.created, afterComp: "gt" },
		})) as Video[];
		expect(afterGtResult.map((v) => v.id)).not.toContain(v1.id);
		expect(afterGtResult.map((v) => v.id)).toContain(v2.id);

		// beforeComp=lte with v1's exact created time should include v1
		const beforeLteResult = (await sendCmdToWorker(mf, "videos.list", {
			params: { before: v1.created, beforeComp: "lte" },
		})) as Video[];
		expect(beforeLteResult.map((v) => v.id)).toContain(v1.id);
		expect(beforeLteResult.map((v) => v.id)).not.toContain(v2.id);
	});
});

describe("Stream video serving", () => {
	test("serve video via /__cf_local/stream/:id/watch", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		// Fetch the video via the preview URL path and consume body immediately
		const resp = await mf.dispatchFetch(
			`http://placeholder/__cf_local/stream/${video.id}/watch`
		);
		const bytes = new Uint8Array(await resp.arrayBuffer());
		expect(resp.status).toBe(200);
		expect(bytes).toEqual(TEST_VIDEO_BYTES);
	});

	test("serve video returns 404 for unknown video", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		const resp = await mf.dispatchFetch(
			"http://placeholder/__cf_local/stream/00000000-0000-0000-0000-000000000000/watch"
		);
		await resp.arrayBuffer(); // consume body to avoid dispatchFetch error
		expect(resp.status).toBe(404);
	});

	test("preview URL from upload is directly fetchable over HTTP", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		expect(video.preview).toBeDefined();
		const resp = await fetch(video.preview as string);
		expect(resp.status).toBe(200);
		const bytes = new Uint8Array(await resp.arrayBuffer());
		expect(bytes).toEqual(TEST_VIDEO_BYTES);
	});
});

describe("Stream reloads", () => {
	test("keeps in-memory data across setOptions reloads", async ({ expect }) => {
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);
		const opts = {
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: STREAM_COMPAT_DATE,
						env: { STREAM: { type: "stream" } },
						manifest: singleModuleManifest(WORKER_SCRIPT),
					},
				},
			],
		} satisfies MiniflareOptions;
		const mf = new Miniflare(opts);
		useDispose(mf);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		await mf.setOptions({
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: STREAM_COMPAT_DATE,
						env: { STREAM: { type: "stream" } },
						manifest: singleModuleManifest(
							`${WORKER_SCRIPT}\n// reload stream worker`
						),
					},
				},
			],
		});

		const details = (await sendCmdToWorker(mf, "video.details", {
			id: video.id,
		})) as Video;
		expect(details.id).toBe(video.id);

		const videos = (await sendCmdToWorker(mf, "videos.list")) as Video[];
		expect(videos).toHaveLength(1);
		expect(videos[0].id).toBe(video.id);
	});

	test("keeps persisted data across setOptions reloads", async ({ expect }) => {
		const tmp = await useTmp();
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);
		const opts = {
			resourcePersistencePath: tmp,
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: STREAM_COMPAT_DATE,
						env: { STREAM: { type: "stream" } },
						manifest: singleModuleManifest(WORKER_SCRIPT),
					},
				},
			],
		} satisfies MiniflareOptions;
		const mf = new Miniflare(opts);
		useDispose(mf);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		await mf.setOptions({
			resourcePersistencePath: tmp,
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: STREAM_COMPAT_DATE,
						env: { STREAM: { type: "stream" } },
						manifest: singleModuleManifest(
							`${WORKER_SCRIPT}\n// reload persisted stream worker`
						),
					},
				},
			],
		});

		const details = (await sendCmdToWorker(mf, "video.details", {
			id: video.id,
		})) as Video;
		expect(details.id).toBe(video.id);
		expect(details.size).toBe(TEST_VIDEO_BYTES.byteLength);
	});
});

describe("Stream captions", () => {
	test("generate caption", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		const caption = (await sendCmdToWorker(mf, "captions.generate", {
			id: video.id,
			language: "en",
		})) as Caption;

		expect(caption.language).toBe("en");
		expect(caption.generated).toBe(true);
		expect(caption.status).toBe("ready");
		expect(caption.label).toBeTruthy();
	});

	test("list captions", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await sendCmdToWorker(mf, "captions.generate", {
			id: video.id,
			language: "en",
		});
		await sendCmdToWorker(mf, "captions.generate", {
			id: video.id,
			language: "fr",
		});

		const captions = (await sendCmdToWorker(mf, "captions.list", {
			id: video.id,
		})) as Caption[];
		expect(captions).toHaveLength(2);
		const languages = captions.map((c) => c.language);
		expect(languages).toContain("en");
		expect(languages).toContain("fr");
	});

	test("list captions filtered by language", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await sendCmdToWorker(mf, "captions.generate", {
			id: video.id,
			language: "en",
		});
		await sendCmdToWorker(mf, "captions.generate", {
			id: video.id,
			language: "fr",
		});

		const enOnly = (await sendCmdToWorker(mf, "captions.list", {
			id: video.id,
			language: "en",
		})) as Caption[];
		expect(enOnly).toHaveLength(1);
		expect(enOnly[0].language).toBe("en");
	});

	test("list captions empty language filter", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await sendCmdToWorker(mf, "captions.generate", {
			id: video.id,
			language: "en",
		});

		const deOnly = (await sendCmdToWorker(mf, "captions.list", {
			id: video.id,
			language: "de",
		})) as Caption[];
		expect(deOnly).toHaveLength(0);
	});

	test("delete caption", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await sendCmdToWorker(mf, "captions.generate", {
			id: video.id,
			language: "en",
		});
		await sendCmdToWorker(mf, "captions.delete", {
			id: video.id,
			language: "en",
		});

		const remaining = (await sendCmdToWorker(mf, "captions.list", {
			id: video.id,
		})) as Caption[];
		expect(remaining).toHaveLength(0);
	});

	test("throws when deleting non existent caption", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		await expect(
			sendCmdToWorker(mf, "captions.delete", { id: video.id, language: "zh" })
		).rejects.toThrow("Caption not found");
	});

	test("throws when getting caption for non existent video", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "captions.generate", {
				id: "00000000-0000-0000-0000-000000000000",
				language: "en",
			})
		).rejects.toThrow("Video not found");
	});

	test("caption upload via ReadableStream", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		const caption = (await sendCmdToWorker(mf, "captions.upload", {
			id: video.id,
			language: "en",
		})) as Caption;

		expect(caption.language).toBe("en");
		expect(caption.generated).toBe(false);
		expect(caption.status).toBe("ready");
	});

	test("get returns an uploaded caption file", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const video = await uploadTestVideo(mf);
		const content = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n";
		await sendCmdToWorker(mf, "captions.upload", {
			id: video.id,
			language: "en",
			content,
		});

		const file = await sendCmdToWorker(mf, "captions.get", {
			id: video.id,
			language: "en",
		});

		expect(file).toBe(content);
	});

	test("get returns a placeholder file for a generated caption", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const video = await uploadTestVideo(mf);
		await sendCmdToWorker(mf, "captions.generate", {
			id: video.id,
			language: "fr",
		});

		const file = await sendCmdToWorker(mf, "captions.get", {
			id: video.id,
			language: "fr",
		});

		expect(file).toMatch(/^WEBVTT\n/);
	});

	test("get throws for a missing caption", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const video = await uploadTestVideo(mf);

		await expect(
			sendCmdToWorker(mf, "captions.get", { id: video.id, language: "de" })
		).rejects.toThrow("Caption not found");
	});

	test("get throws for an invalid language tag", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const video = await uploadTestVideo(mf);

		await expect(
			sendCmdToWorker(mf, "captions.get", { id: video.id, language: "$$" })
		).rejects.toThrow("Invalid BCP 47 language tag");

		await expect(
			sendCmdToWorker(mf, "captions.get", { id: video.id })
		).rejects.toThrow("Invalid BCP 47 language tag");
	});

	test("list and delete throw for an invalid language tag", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const video = await uploadTestVideo(mf);

		await expect(
			sendCmdToWorker(mf, "captions.list", { id: video.id, language: "$$" })
		).rejects.toThrow("Invalid BCP 47 language tag");

		await expect(
			sendCmdToWorker(mf, "captions.delete", { id: video.id, language: "$$" })
		).rejects.toThrow("Invalid BCP 47 language tag");
	});

	test("get checks the video exists before the language tag", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "captions.get", {
				id: "00000000-0000-0000-0000-000000000000",
				language: "$$",
			})
		).rejects.toThrow("Video not found");
	});

	test("caption upload throws for non-existent video", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "captions.upload", {
				id: "00000000-0000-0000-0000-000000000000",
				language: "en",
			})
		).rejects.toThrow("Video not found");
	});

	test("upload caption is idempotent (upsert)", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		// Upload the same caption twice
		await sendCmdToWorker(mf, "captions.upload", {
			id: video.id,
			language: "en",
		});
		await sendCmdToWorker(mf, "captions.upload", {
			id: video.id,
			language: "en",
		});

		// Should still only have one caption, not two
		const captions = (await sendCmdToWorker(mf, "captions.list", {
			id: video.id,
		})) as Caption[];
		expect(captions.filter((c) => c.language === "en")).toHaveLength(1);
	});

	test("generate caption is idempotent (upsert)", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		// Generate the same caption twice
		await sendCmdToWorker(mf, "captions.generate", {
			id: video.id,
			language: "en",
		});
		await sendCmdToWorker(mf, "captions.generate", {
			id: video.id,
			language: "en",
		});

		// Should still only have one caption, not two
		const captions = (await sendCmdToWorker(mf, "captions.list", {
			id: video.id,
		})) as Caption[];
		expect(captions.filter((c) => c.language === "en")).toHaveLength(1);
	});

	test("list captions throws for non-existent video", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "captions.list", {
				id: "00000000-0000-0000-0000-000000000000",
			})
		).rejects.toThrow("Video not found");
	});

	test("delete caption throws for non-existent video", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "captions.delete", {
				id: "00000000-0000-0000-0000-000000000000",
				language: "en",
			})
		).rejects.toThrow("Caption not found");
	});
});

describe("Stream watermarks", () => {
	test("create watermark from URL", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: imageUrl } = await useServer(
			staticBytesListener(TEST_IMAGE_BYTES)
		);

		const watermark = (await sendCmdToWorker(mf, "watermarks.generate", {
			url: imageUrl.toString(),
			params: { name: "test-watermark" },
		})) as Watermark;

		expect(watermark.id).toBeTruthy();
		expect(watermark.name).toBe("test-watermark");
		expect(watermark.size).toBe(TEST_IMAGE_BYTES.byteLength);
		expect(watermark.created).toBeTruthy();

		expect(watermark.opacity).toBe(1.0);
		expect(watermark.padding).toBe(0.05);
		expect(watermark.scale).toBe(0.15);
		expect(watermark.position).toBe("upperRight");
	});

	test("create watermark with custom params", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: imageUrl } = await useServer(
			staticBytesListener(TEST_IMAGE_BYTES)
		);

		const watermark = (await sendCmdToWorker(mf, "watermarks.generate", {
			url: imageUrl.toString(),
			params: {
				name: "custom",
				opacity: 0.5,
				padding: 0.1,
				scale: 0.3,
				position: "center",
			},
		})) as Watermark;

		expect(watermark.opacity).toBe(0.5);
		expect(watermark.padding).toBe(0.1);
		expect(watermark.scale).toBe(0.3);
		expect(watermark.position).toBe("center");
	});

	test("create watermark from URL propagates fetch failures", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: imageUrl } = await useServer(statusListener(404, "Missing"));

		await expect(
			sendCmdToWorker(mf, "watermarks.generate.fromUrl", {
				url: imageUrl.toString(),
				params: { name: "missing" },
			})
		).rejects.toThrow("Failed to fetch watermark from URL: 404 Missing");
	});

	test("create watermark from ReadableStream", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		const watermark = (await sendCmdToWorker(
			mf,
			"watermarks.generate.fromStream",
			{
				params: { name: "from-stream" },
			}
		)) as Watermark;
		expect(watermark.name).toBe("from-stream");
	});

	test("list watermarks", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: imageUrl } = await useServer(
			staticBytesListener(TEST_IMAGE_BYTES)
		);

		await sendCmdToWorker(mf, "watermarks.generate", {
			url: imageUrl.toString(),
			params: { name: "wm1" },
		});
		await sendCmdToWorker(mf, "watermarks.generate", {
			url: imageUrl.toString(),
			params: { name: "wm2" },
		});

		const list = (await sendCmdToWorker(mf, "watermarks.list")) as Watermark[];
		expect(list).toHaveLength(2);
		const names = list.map((w) => w.name);
		expect(names).toContain("wm1");
		expect(names).toContain("wm2");
	});

	test("get watermark", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: imageUrl } = await useServer(
			staticBytesListener(TEST_IMAGE_BYTES)
		);

		const created = (await sendCmdToWorker(mf, "watermarks.generate", {
			url: imageUrl.toString(),
			params: { name: "get-test" },
		})) as Watermark;
		const fetched = (await sendCmdToWorker(mf, "watermarks.get", {
			id: created.id,
		})) as Watermark;

		expect(fetched.id).toBe(created.id);
		expect(fetched.name).toBe("get-test");
	});

	test("get non-existent watermark throws", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "watermarks.get", {
				id: "00000000-0000-0000-0000-000000000000",
			})
		).rejects.toThrow("Watermark not found");
	});

	test("delete watermark", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: imageUrl } = await useServer(
			staticBytesListener(TEST_IMAGE_BYTES)
		);

		const watermark = (await sendCmdToWorker(mf, "watermarks.generate", {
			url: imageUrl.toString(),
			params: { name: "delete-me" },
		})) as Watermark;
		await sendCmdToWorker(mf, "watermarks.delete", { id: watermark.id });

		const list = (await sendCmdToWorker(mf, "watermarks.list")) as Watermark[];
		expect(list).toHaveLength(0);
	});

	test("throws when deleting non existent watermark", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "watermarks.delete", {
				id: "00000000-0000-0000-0000-000000000000",
			})
		).rejects.toThrow("Watermark not found");
	});

	test("opacity out of range throws", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: imageUrl } = await useServer(
			staticBytesListener(TEST_IMAGE_BYTES)
		);

		await expect(
			sendCmdToWorker(mf, "watermarks.generate", {
				url: imageUrl.toString(),
				params: { opacity: 2.0 },
			})
		).rejects.toThrow("opacity must be between 0.0 and 1.0");
	});

	test("padding out of range throws", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: imageUrl } = await useServer(
			staticBytesListener(TEST_IMAGE_BYTES)
		);

		await expect(
			sendCmdToWorker(mf, "watermarks.generate", {
				url: imageUrl.toString(),
				params: { padding: -0.1 },
			})
		).rejects.toThrow("padding must be between 0.0 and 1.0");
	});

	test("scale out of range throws", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: imageUrl } = await useServer(
			staticBytesListener(TEST_IMAGE_BYTES)
		);

		await expect(
			sendCmdToWorker(mf, "watermarks.generate", {
				url: imageUrl.toString(),
				params: { scale: 1.1 },
			})
		).rejects.toThrow("scale must be between 0.0 and 1.0");
	});

	test("boundary values 0.0 and 1.0 are accepted for range params", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: imageUrl } = await useServer(
			staticBytesListener(TEST_IMAGE_BYTES)
		);

		// 0.0 and 1.0 are valid boundary values — should not throw
		const watermark = (await sendCmdToWorker(mf, "watermarks.generate", {
			url: imageUrl.toString(),
			params: { opacity: 0.0, padding: 1.0, scale: 0.0 },
		})) as Watermark;

		expect(watermark.id).toBeTruthy();
		expect(watermark.opacity).toBe(0.0);
		expect(watermark.padding).toBe(1.0);
		expect(watermark.scale).toBe(0.0);
	});

	test("watermark created with empty name stores empty string", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: imageUrl } = await useServer(
			staticBytesListener(TEST_IMAGE_BYTES)
		);

		const watermark = (await sendCmdToWorker(mf, "watermarks.generate", {
			url: imageUrl.toString(),
			params: {},
		})) as Watermark;

		expect(watermark.name).toBe("");
	});

	test("create watermark from ReadableStream stores correct size", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: imageUrl } = await useServer(
			staticBytesListener(TEST_IMAGE_BYTES)
		);

		// The "watermarks.generate" op fetches the URL and passes resp.body (ReadableStream)
		const watermark = (await sendCmdToWorker(mf, "watermarks.generate", {
			url: imageUrl.toString(),
			params: { name: "stream-wm" },
		})) as Watermark;

		expect(watermark.size).toBe(TEST_IMAGE_BYTES.byteLength);
		// downloadedFrom is null when created from a stream (not a URL)
		expect(watermark.downloadedFrom).toBeNull();
	});
});

describe("Stream downloads", () => {
	test("generate default download", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		const result = (await sendCmdToWorker(mf, "downloads.generate", {
			id: video.id,
		})) as DownloadGetResponse;

		expect(result.default).toBeDefined();
		expect(result.default?.status).toBe("ready");
		expect(result.default?.percentComplete).toBe(100);
	});

	test("generate audio download", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		const result = (await sendCmdToWorker(mf, "downloads.generate", {
			id: video.id,
			type: "audio",
		})) as DownloadGetResponse;

		expect(result.audio).toBeDefined();
		expect(result.audio?.status).toBe("ready");
	});

	test("get downloads", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await sendCmdToWorker(mf, "downloads.generate", {
			id: video.id,
			type: "default",
		});
		await sendCmdToWorker(mf, "downloads.generate", {
			id: video.id,
			type: "audio",
		});

		const result = (await sendCmdToWorker(mf, "downloads.get", {
			id: video.id,
		})) as DownloadGetResponse;
		expect(result.default).toBeDefined();
		expect(result.audio).toBeDefined();
	});

	test("get downloads when none exist returns empty object", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		const result = (await sendCmdToWorker(mf, "downloads.get", {
			id: video.id,
		})) as DownloadGetResponse;

		expect(result.default).toBeUndefined();
		expect(result.audio).toBeUndefined();
	});

	test("delete download", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await sendCmdToWorker(mf, "downloads.generate", {
			id: video.id,
			type: "default",
		});
		await sendCmdToWorker(mf, "downloads.delete", {
			id: video.id,
			type: "default",
		});

		const result = (await sendCmdToWorker(mf, "downloads.get", {
			id: video.id,
		})) as DownloadGetResponse;
		expect(result.default).toBeUndefined();
	});

	test("throws when deleting non existent download", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		await expect(
			sendCmdToWorker(mf, "downloads.delete", { id: video.id, type: "default" })
		).rejects.toThrow("Download not found");
	});

	test("throws on download of non existent video", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "downloads.generate", {
				id: "00000000-0000-0000-0000-000000000000",
			})
		).rejects.toThrow("Video not found");
	});

	test("get downloads for non existent video throws", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "downloads.get", {
				id: "00000000-0000-0000-0000-000000000000",
			})
		).rejects.toThrow("Video not found");
	});

	test("generate download is idempotent (upsert)", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		// Generate the same download twice
		await sendCmdToWorker(mf, "downloads.generate", {
			id: video.id,
			type: "default",
		});
		await sendCmdToWorker(mf, "downloads.generate", {
			id: video.id,
			type: "default",
		});

		// Should still only have one default download entry
		const result = (await sendCmdToWorker(mf, "downloads.get", {
			id: video.id,
		})) as DownloadGetResponse;
		expect(result.default).toBeDefined();
		expect(result.default?.status).toBe("ready");
		// audio should not be present
		expect(result.audio).toBeUndefined();
	});

	test("delete download throws for non-existent video", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(
			sendCmdToWorker(mf, "downloads.delete", {
				id: "00000000-0000-0000-0000-000000000000",
				type: "default",
			})
		).rejects.toThrow("Download not found");
	});
});

describe("Stream unsupported binding operations", () => {
	test("createDirectUpload is not supported", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);

		await expect(sendCmdToWorker(mf, "createDirectUpload")).rejects.toThrow(
			"createDirectUpload is not supported in local mode"
		);
	});
});

describe("Stream deletes clean up properly", () => {
	test("deleting video cleans up captions and downloads", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		const id = video.id;

		// Create associated data
		await sendCmdToWorker(mf, "captions.generate", { id, language: "en" });
		await sendCmdToWorker(mf, "downloads.generate", { id, type: "default" });

		// Delete the video
		await sendCmdToWorker(mf, "video.delete", { id });

		// Video is gone
		await expect(sendCmdToWorker(mf, "video.details", { id })).rejects.toThrow(
			"Video not found"
		);

		// Captions are gone (via FK cascade)
		await expect(sendCmdToWorker(mf, "captions.list", { id })).rejects.toThrow(
			"Video not found"
		);

		// Downloads are gone (via explicit delete + cascade)
		await expect(sendCmdToWorker(mf, "downloads.get", { id })).rejects.toThrow(
			"Video not found"
		);
	});

	test("deleting video cleans up its blob from storage", async ({ expect }) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await sendCmdToWorker(mf, "video.delete", { id: video.id });

		// Upload a new video to ensure storage is still functional
		const video2 = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		expect(video2.id).not.toBe(video.id);
		const details = (await sendCmdToWorker(mf, "video.details", {
			id: video2.id,
		})) as Video;
		expect(details.size).toBe(TEST_VIDEO_BYTES.byteLength);
	});

	test("deleting one video does not affect another video's captions and downloads", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const videoA = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		const videoB = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		// Add captions and downloads to both
		await sendCmdToWorker(mf, "captions.generate", {
			id: videoA.id,
			language: "en",
		});
		await sendCmdToWorker(mf, "captions.generate", {
			id: videoB.id,
			language: "en",
		});
		await sendCmdToWorker(mf, "downloads.generate", {
			id: videoA.id,
			type: "default",
		});
		await sendCmdToWorker(mf, "downloads.generate", {
			id: videoB.id,
			type: "default",
		});

		// Delete only video A
		await sendCmdToWorker(mf, "video.delete", { id: videoA.id });

		// videoB's captions and downloads should be unaffected
		const captionsB = (await sendCmdToWorker(mf, "captions.list", {
			id: videoB.id,
		})) as Caption[];
		expect(captionsB).toHaveLength(1);
		expect(captionsB[0].language).toBe("en");

		const downloadsB = (await sendCmdToWorker(mf, "downloads.get", {
			id: videoB.id,
		})) as DownloadGetResponse;
		expect(downloadsB.default).toBeDefined();
	});
});

describe("Stream publicUrl", () => {
	test("preview URLs use publicUrl when set", async ({ expect }) => {
		const mf = createMiniflare({
			publicUrl: "http://my-proxy.example.com:8080",
		});
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		expect(video.preview).toBe(
			`http://my-proxy.example.com:8080/__cf_local/stream/${video.id}/watch`
		);
	});

	test("preview URLs use runtime entry URL when publicUrl is not set", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		// Without publicUrl, the preview URL should use the runtime entry URL
		// (http://127.0.0.1:<port>) rather than any external proxy URL
		expect(video.preview).toMatch(
			new RegExp(
				`^http://127\\.0\\.0\\.1:\\d+/__cf_local/stream/${video.id}/watch$`
			)
		);
	});

	test("preview URLs update when publicUrl is changed via setter", async ({
		expect,
	}) => {
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);
		const mf = createMiniflare({
			publicUrl: "http://first-proxy.example.com:3000",
		});
		useDispose(mf);

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		expect(video.preview).toMatch(/^http:\/\/first-proxy\.example\.com:3000\//);

		// Update publicUrl via the lightweight setter (no workerd restart)
		mf.publicUrl = "http://second-proxy.example.com:4000";

		const details = (await sendCmdToWorker(mf, "video.details", {
			id: video.id,
		})) as Video;
		expect(details.preview).toMatch(
			/^http:\/\/second-proxy\.example\.com:4000\//
		);
	});
});
