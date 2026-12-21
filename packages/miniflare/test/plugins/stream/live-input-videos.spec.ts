import { describe, expectTypeOf, test } from "vitest";
import { useDispose, useServer } from "../../test-shared";
import {
	createMiniflare,
	FAKE_TIME_START,
	getStreamObjectControl,
	sendCmdToWorker,
	staticBytesListener,
	TEST_VIDEO_BYTES,
} from "./helpers";
import type { StreamVideo as Video } from "@cloudflare/workers-types";
import type {
	StreamLiveInput as LiveInput,
	StreamLiveInputOutput as LiveInputOutput,
	StreamLiveInputSummary as LiveInputSummary,
} from "miniflare";

describe("Stream live input videos", () => {
	test("lists videos recorded from a live input with pagination", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);
		const object = await getStreamObjectControl(mf);
		await object.enableFakeTimers(FAKE_TIME_START);

		const li1 = (await sendCmdToWorker(mf, "liveInputs.create")) as LiveInput;
		const li2 = (await sendCmdToWorker(mf, "liveInputs.create")) as LiveInput;

		expect(
			await sendCmdToWorker(mf, "liveInput.videos.list", { id: li1.id })
		).toEqual([]);

		const v1 = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await object.advanceFakeTime(10_000);
		const v2 = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await object.advanceFakeTime(10_000);
		const v3 = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		await object.advanceFakeTime(10_000);
		const vOther = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;

		await object.sqlQuery(
			"UPDATE _mf_stream_videos SET live_input_id = ? WHERE id IN (?, ?, ?)",
			li1.id,
			v1.id,
			v2.id,
			v3.id
		);
		await object.sqlQuery(
			"UPDATE _mf_stream_videos SET live_input_id = ? WHERE id = ?",
			li2.id,
			vOther.id
		);

		const li1Videos = (await sendCmdToWorker(mf, "liveInput.videos.list", {
			id: li1.id,
		})) as Video[];
		expect(li1Videos.map((v) => v.id)).toEqual([v3.id, v2.id, v1.id]);

		const filtered = (await sendCmdToWorker(mf, "liveInput.videos.list", {
			id: li1.id,
			params: {
				after: new Date(FAKE_TIME_START + 5_000).toISOString(),
				before: new Date(FAKE_TIME_START + 15_000).toISOString(),
			},
		})) as Video[];
		expect(filtered.map((v) => v.id)).toEqual([v2.id]);

		const limited = (await sendCmdToWorker(mf, "liveInput.videos.list", {
			id: li1.id,
			params: { limit: 2 },
		})) as Video[];
		expect(limited.map((v) => v.id)).toEqual([v3.id, v2.id]);

		const li2Videos = (await sendCmdToWorker(mf, "liveInput.videos.list", {
			id: li2.id,
		})) as Video[];
		expect(li2Videos.map((v) => v.id)).toEqual([vOther.id]);

		const afterGt = (await sendCmdToWorker(mf, "liveInput.videos.list", {
			id: li1.id,
			params: { after: v1.created, afterComp: "gt" },
		})) as Video[];
		expect(afterGt.map((v) => v.id)).toEqual([v3.id, v2.id]);

		await expect(
			sendCmdToWorker(mf, "liveInput.videos.list", {
				id: li1.id,
				params: { beforeComp: "bad" },
			})
		).rejects.toThrow("Invalid comparison operator");

		await expect(
			sendCmdToWorker(mf, "liveInput.videos.list", {
				id: li1.id,
				params: { limit: 1001 },
			})
		).rejects.toThrow("1000");
		await expect(
			sendCmdToWorker(mf, "videos.list", {
				params: { limit: 1001 },
			})
		).rejects.toThrow("1000");

		await expect(
			sendCmdToWorker(mf, "videos.list", {
				params: { beforeComp: "wat" },
			})
		).rejects.toThrow("Invalid comparison operator: wat");
		await expect(
			sendCmdToWorker(mf, "videos.list", {
				params: { afterComp: "wat" },
			})
		).rejects.toThrow("Invalid comparison operator: wat");

		await expect(
			sendCmdToWorker(mf, "videos.list", {
				params: { before: "not-a-timestamp" },
			})
		).rejects.toThrow("Invalid before timestamp");
		const allWithEmpty = (await sendCmdToWorker(mf, "videos.list", {
			params: { before: "", after: "" },
		})) as Video[];
		expect(allWithEmpty).toHaveLength(4);
	});

	test("videos.list caps at 1000 by default while unfiltered liveInputs.list returns > 1000 rows", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const object = await getStreamObjectControl(mf);

		const total = 1005;
		const defaultRecording = JSON.stringify({
			mode: "off",
			timeoutSeconds: 0,
			requireSignedURLs: false,
			allowedOrigins: [],
			hideLiveViewerCount: false,
		});
		const videoPlaceholders: string[] = [];
		const videoValues: (string | number)[] = [];
		const liPlaceholders: string[] = [];
		const liValues: (string | number)[] = [];
		for (let i = 0; i < total; i++) {
			const ts = new Date(FAKE_TIME_START + i * 1000).toISOString();
			videoPlaceholders.push("(?, ?, ?)");
			videoValues.push(`vid-${i}`, ts, ts);
			liPlaceholders.push("(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
			liValues.push(
				`li-${i}`,
				ts,
				ts,
				defaultRecording,
				`rk-${i}`,
				`rpk-${i}`,
				`li-${i}`,
				`sp-${i}`,
				`playli-${i}`,
				`spp-${i}`,
				`wp-${i}`
			);
		}
		const chunkSize = 8;
		for (let i = 0; i < total; i += chunkSize) {
			const vSlice = videoPlaceholders.slice(i, i + chunkSize);
			const vVals = videoValues.slice(i * 3, (i + vSlice.length) * 3);
			await object.sqlQuery(
				`INSERT INTO _mf_stream_videos (id, created, modified) VALUES ${vSlice.join(",")}`,
				...vVals
			);
			const lSlice = liPlaceholders.slice(i, i + chunkSize);
			const lVals = liValues.slice(i * 11, (i + lSlice.length) * 11);
			await object.sqlQuery(
				`INSERT INTO _mf_stream_live_inputs (id, created, modified, recording, rtmps_stream_key, rtmps_playback_stream_key, srt_stream_id, srt_passphrase, srt_playback_stream_id, srt_playback_passphrase, webrtc_publish_key) VALUES ${lSlice.join(",")}`,
				...lVals
			);
		}

		const defaultVideos = (await sendCmdToWorker(mf, "videos.list")) as Video[];
		expect(defaultVideos).toHaveLength(1000);

		const allLiveInputs = (await sendCmdToWorker(
			mf,
			"liveInputs.list"
		)) as LiveInputSummary[];
		expect(allLiveInputs).toHaveLength(total);

		const pagedVideos = (await sendCmdToWorker(mf, "videos.list", {
			params: { after: new Date(FAKE_TIME_START - 1000).toISOString() },
		})) as Video[];
		expect(pagedVideos).toHaveLength(1000);

		const pagedLiveInputs = (await sendCmdToWorker(mf, "liveInputs.list", {
			params: { asc: true },
		})) as LiveInputSummary[];
		expect(pagedLiveInputs).toHaveLength(1000);
	});

	test("rejects invalid meta on live input create/update, non-string output streamKey, and prunes expired idempotency keys", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const object = await getStreamObjectControl(mf);
		await object.enableFakeTimers(FAKE_TIME_START);

		for (const badMeta of [null, 123, ["a"], { count: 42 }]) {
			await expect(
				sendCmdToWorker(mf, "liveInputs.create", {
					params: { meta: badMeta },
				})
			).rejects.toThrow("meta");
		}

		const created = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { idempotencyKey: "expiring-key", meta: { name: "ok" } },
		})) as LiveInput;

		for (const badMeta of [null, 123, { count: 42 }]) {
			await expect(
				sendCmdToWorker(mf, "liveInput.update", {
					id: created.id,
					params: { meta: badMeta },
				})
			).rejects.toThrow("meta");
		}

		await expect(
			sendCmdToWorker(mf, "liveInput.outputs.create", {
				id: created.id,
				params: { url: "rtmp://example.com/live", streamKey: 12345 },
			})
		).rejects.toThrow("streamKey must be a string");

		await object.advanceFakeTime(6 * 60 * 60 * 1000);
		await sendCmdToWorker(mf, "liveInputs.create", {
			params: { idempotencyKey: "fresh-key" },
		});
		const remainingKeys = (await object.sqlQuery(
			"SELECT idempotency_key FROM _mf_stream_live_input_idempotency_keys"
		)) as { idempotency_key: string }[];
		expect(remainingKeys.map((r) => r.idempotency_key)).toEqual(["fresh-key"]);
	});

	test("exposes liveInputs and liveInput through Node getStreamBinding()", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);

		const created = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { meta: { name: "node-api" } },
		})) as LiveInput;

		const stream = await mf.getStreamBinding("STREAM");
		expectTypeOf(stream.liveInputs.create).returns.toEqualTypeOf<
			Promise<LiveInput>
		>();
		expectTypeOf(stream.liveInput).returns.toExtend<{
			id: string;
			details(): Promise<LiveInput>;
			outputs: { list(): Promise<LiveInputOutput[]> };
			videos: { list(): Promise<Video[]> };
		}>();

		const handle = await stream.liveInput(created.id);
		expect((await handle.details()).id).toBe(created.id);
	});
});
