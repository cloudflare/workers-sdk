import { describe, test } from "vitest";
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
	StreamLiveInputsListWithCountsResponse as LiveInputsListWithCounts,
	StreamLiveInputSummary as LiveInputSummary,
} from "miniflare";

describe("Stream live inputs", () => {
	test("create with defaults returns full StreamLiveInput shape", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);

		const input = (await sendCmdToWorker(mf, "liveInputs.create")) as LiveInput;

		expect(input.id).toBeTruthy();
		expect(input.created).toBeTruthy();
		expect(input.modified).toBe(input.created);
		expect(input.enabled).toBe(true);
		expect(input.keysRotatedAt).toBeNull();
		expect(input.meta).toEqual({});
		expect(input.defaultCreator).toBeNull();
		expect(input.deleteRecordingAfterDays).toBeNull();
		expect(input.preferLowLatency).toBe(false);
		expect(input.recording).toEqual({
			mode: "off",
			timeoutSeconds: 0,
			requireSignedURLs: false,
			allowedOrigins: [],
			hideLiveViewerCount: false,
		});
		expect("captions" in input.recording).toBe(false);
		expect(input.rtmps.url).toBe("rtmps://live.cloudflare.com:443/live/");
		expect(input.rtmps.streamKey).toBeTruthy();
		expect(input.rtmpsPlayback?.url).toBe(
			"rtmps://live.cloudflare.com:443/live/"
		);
		expect(input.rtmpsPlayback?.streamKey).toBeTruthy();
		expect(input.srt?.url).toBe("srt://live.cloudflare.com:778");
		expect(input.srt?.streamId).toBe(input.id);
		expect(input.srt?.passphrase).toBeTruthy();
		expect(input.srtPlayback?.url).toBe("srt://live.cloudflare.com:778");
		expect(input.srtPlayback?.streamId).toBe(`play${input.id}`);
		expect(input.srtPlayback?.passphrase).toBeTruthy();
		expect(input.webRTCPublishUrl).toMatch(/\/webRTC\/publish$/);
		expect(input.webRTCPlaybackUrl).toContain(`/${input.id}/webRTC/play`);
		expect(input.hlsPlaybackUrl).toContain(`/${input.id}/manifest/video.m3u8`);
		expect(input.dashPlaybackUrl).toContain(`/${input.id}/manifest/video.mpd`);
		expect(input.status).toBeNull();

		const raw = input as unknown as Record<string, unknown>;
		expect("uid" in raw).toBe(false);
		expect("playback" in raw).toBe(false);
		expect("webRTC" in raw).toBe(false);
		expect("webRTCPlayback" in raw).toBe(false);
		expect("customHostnames" in raw).toBe(false);

		const details = (await sendCmdToWorker(mf, "liveInput.details", {
			id: input.id,
		})) as LiveInput;
		expect(details).toEqual(input);
	});

	test("create with all params populates settings and enforces preferLowLatency timeoutSeconds override", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);

		const input = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: {
				meta: { name: "My Broadcast" },
				defaultCreator: "creator-1",
				recording: {
					mode: "automatic",
					timeoutSeconds: 30,
					requireSignedURLs: true,
					allowedOrigins: ["example.com", "*.sub.example.com"],
					hideLiveViewerCount: true,
				},
				deleteRecordingAfterDays: 45,
				preferLowLatency: true,
				enabled: false,
			},
		})) as LiveInput;

		expect(input.meta).toEqual({ name: "My Broadcast" });
		expect(input.defaultCreator).toBe("creator-1");
		expect(input.recording).toEqual({
			mode: "automatic",
			timeoutSeconds: 30,
			requireSignedURLs: true,
			allowedOrigins: ["example.com", "*.sub.example.com"],
			hideLiveViewerCount: false,
		});
		expect(input.deleteRecordingAfterDays).toBe(45);
		expect(input.preferLowLatency).toBe(true);
		expect(input.enabled).toBe(false);

		const details = (await sendCmdToWorker(mf, "liveInput.details", {
			id: input.id,
		})) as LiveInput;
		expect(details.recording.timeoutSeconds).toBe(0);

		const nonLowLatency = (await sendCmdToWorker(mf, "liveInput.update", {
			id: input.id,
			params: {
				preferLowLatency: false,
				recording: {
					mode: "automatic",
					timeoutSeconds: 30,
					hideLiveViewerCount: true,
				},
			},
		})) as LiveInput;
		expect(nonLowLatency.preferLowLatency).toBe(false);
		expect(nonLowLatency.recording.timeoutSeconds).toBe(30);
		expect(nonLowLatency.recording.hideLiveViewerCount).toBe(true);

		await expect(
			sendCmdToWorker(mf, "liveInputs.create", {
				params: { defaultCreator: "" },
			})
		).rejects.toThrow("defaultCreator");
		await expect(
			sendCmdToWorker(mf, "liveInputs.create", {
				params: { defaultCreator: "a".repeat(65) },
			})
		).rejects.toThrow("defaultCreator");
		const maxCreator = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { defaultCreator: "a".repeat(64) },
		})) as LiveInput;
		expect(maxCreator.defaultCreator).toBe("a".repeat(64));
	});

	test("create idempotencyKey deduplicates retries, checks before body validation, enforces 255B max, 6h TTL, and 409 after delete", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const object = await getStreamObjectControl(mf);
		await object.enableFakeTimers(FAKE_TIME_START);

		const first = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { idempotencyKey: "idem-key-1", meta: { name: "first" } },
		})) as LiveInput;
		const retry = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: {
				idempotencyKey: "idem-key-1",
				meta: { name: "ignored" },
				deleteRecordingAfterDays: 5,
			},
		})) as LiveInput;
		expect(retry).toEqual(first);

		const maxLenKey = "k".repeat(255);
		const maxLenInput = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { idempotencyKey: maxLenKey },
		})) as LiveInput;
		expect(maxLenInput.id).toBeTruthy();

		// Latin-1 characters (0x80..0xFF) are 1 byte each as HTTP header ByteStrings
		const maxLatin1Key = "é".repeat(255);
		const maxLatin1Input = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { idempotencyKey: maxLatin1Key },
		})) as LiveInput;
		const maxLatin1Retry = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { idempotencyKey: maxLatin1Key },
		})) as LiveInput;
		expect(maxLatin1Retry.id).toBe(maxLatin1Input.id);

		for (const tooLongKey of ["k".repeat(256), "é".repeat(256)]) {
			await expect(
				sendCmdToWorker(mf, "liveInputs.create", {
					params: { idempotencyKey: tooLongKey },
				})
			).rejects.toThrow("idempotencyKey must not exceed 255 bytes");
		}

		const empty1 = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { idempotencyKey: "" },
		})) as LiveInput;
		const empty2 = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { idempotencyKey: "" },
		})) as LiveInput;
		expect(empty1.id).not.toBe(empty2.id);

		for (const badKey of ["bad\nkey", "bad\r\nkey", "bad\0key", "bad-✓-key"]) {
			await expect(
				sendCmdToWorker(mf, "liveInputs.create", {
					params: { idempotencyKey: badKey },
				})
			).rejects.toThrow("invalid idempotencyKey");
		}

		await sendCmdToWorker(mf, "liveInput.delete", { id: first.id });
		await expect(
			sendCmdToWorker(mf, "liveInputs.create", {
				params: { idempotencyKey: "idem-key-1" },
			})
		).rejects.toMatchObject({
			name: "StreamBindingError",
			code: 10077,
			statusCode: 409,
			message:
				"The resource previously created with this Idempotency-Key has been deleted",
		});

		await object.advanceFakeTime(6 * 60 * 60 * 1000);
		const recreated = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { idempotencyKey: "idem-key-1", meta: { name: "recreated" } },
		})) as LiveInput;
		expect(recreated.id).not.toBe(first.id);
		expect(recreated.meta).toEqual({ name: "recreated" });

		const reusedAfterExpiry = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { idempotencyKey: maxLenKey },
		})) as LiveInput;
		expect(reusedAfterExpiry.id).not.toBe(maxLenInput.id);
	});

	test("create and update validate deleteRecordingAfterDays, recording, allowedOrigins, and boolean types", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);

		for (const invalid of [0, 29, 1097, 30.5]) {
			await expect(
				sendCmdToWorker(mf, "liveInputs.create", {
					params: { deleteRecordingAfterDays: invalid },
				})
			).rejects.toThrow("deleteRecordingAfterDays");
		}

		const created = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { deleteRecordingAfterDays: 30 },
		})) as LiveInput;
		expect(created.deleteRecordingAfterDays).toBe(30);

		const maxDays = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { deleteRecordingAfterDays: 1096 },
		})) as LiveInput;
		expect(maxDays.deleteRecordingAfterDays).toBe(1096);

		await expect(
			sendCmdToWorker(mf, "liveInput.update", {
				id: created.id,
				params: { deleteRecordingAfterDays: 29 },
			})
		).rejects.toThrow("deleteRecordingAfterDays");
		await expect(
			sendCmdToWorker(mf, "liveInput.update", {
				id: created.id,
				params: { deleteRecordingAfterDays: 1097 },
			})
		).rejects.toThrow("deleteRecordingAfterDays");

		await expect(
			sendCmdToWorker(mf, "liveInputs.create", {
				params: { recording: null },
			})
		).rejects.toThrow("recording must be an object");
		await expect(
			sendCmdToWorker(mf, "liveInputs.create", {
				params: { recording: { mode: "invalid" } },
			})
		).rejects.toThrow("Invalid recording mode");
		for (const badTimeout of [-1, 1.5, 86_401]) {
			await expect(
				sendCmdToWorker(mf, "liveInputs.create", {
					params: {
						recording: { mode: "automatic", timeoutSeconds: badTimeout },
					},
				})
			).rejects.toThrow("recording.timeoutSeconds");
		}
		const maxTimeout = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { recording: { mode: "automatic", timeoutSeconds: 86_400 } },
		})) as LiveInput;
		expect(maxTimeout.recording.timeoutSeconds).toBe(86_400);

		await expect(
			sendCmdToWorker(mf, "liveInputs.create", {
				params: {
					recording: {
						mode: "automatic",
						allowedOrigins: Array.from(
							{ length: 51 },
							(_, i) => `host${i}.example.com`
						),
					},
				},
			})
		).rejects.toThrow("at most 50 origins");
		for (const badOrigin of [
			"a".repeat(129),
			"https://example.com",
			"example.com/path",
			"example.com?q=1",
			"*.*.example.com",
		]) {
			await expect(
				sendCmdToWorker(mf, "liveInputs.create", {
					params: {
						recording: { mode: "automatic", allowedOrigins: [badOrigin] },
					},
				})
			).rejects.toThrow("allowed origin");
		}

		await expect(
			sendCmdToWorker(mf, "liveInputs.create", {
				params: { enabled: "yes" },
			})
		).rejects.toThrow("enabled must be a boolean");
		await expect(
			sendCmdToWorker(mf, "liveInputs.create", {
				params: { preferLowLatency: 1 },
			})
		).rejects.toThrow("preferLowLatency must be a boolean");
		await expect(
			sendCmdToWorker(mf, "liveInputs.create", {
				params: {
					recording: { mode: "automatic", requireSignedURLs: "true" },
				},
			})
		).rejects.toThrow("recording.requireSignedURLs must be a boolean");
		await expect(
			sendCmdToWorker(mf, "liveInputs.create", {
				params: {
					recording: { mode: "automatic", hideLiveViewerCount: 1 },
				},
			})
		).rejects.toThrow("recording.hideLiveViewerCount must be a boolean");

		await expect(
			sendCmdToWorker(mf, "liveInput.update", {
				id: created.id,
				rawParams: null,
			})
		).rejects.toThrow("Invalid update parameters");
		await expect(
			sendCmdToWorker(mf, "liveInput.update", {
				id: created.id,
				params: { recording: null },
			})
		).rejects.toThrow("recording must be an object");
	});

	test("update preserves omitted and explicit undefined fields, clears with null, and resets omitted recording fields", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const object = await getStreamObjectControl(mf);
		await object.enableFakeTimers(FAKE_TIME_START);

		const created = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: {
				meta: { name: "initial" },
				defaultCreator: "alice",
				deleteRecordingAfterDays: 60,
				preferLowLatency: false,
				enabled: false,
				recording: {
					mode: "automatic",
					timeoutSeconds: 15,
					requireSignedURLs: true,
					allowedOrigins: ["a.example.com"],
					hideLiveViewerCount: true,
				},
			},
		})) as LiveInput;

		await object.advanceFakeTime(5_000);

		const partial = (await sendCmdToWorker(mf, "liveInput.update", {
			id: created.id,
			params: {
				enabled: false,
				meta: { name: "renamed", "cf-internal": "drop", video: "drop" },
			},
			undefinedKeys: ["defaultCreator", "deleteRecordingAfterDays"],
		})) as LiveInput;

		expect(partial.id).toBe(created.id);
		expect(partial.modified).not.toBe(created.modified);
		expect(partial.enabled).toBe(false);
		expect(partial.meta).toEqual({ name: "renamed" });
		expect(partial.defaultCreator).toBe("alice");
		expect(partial.deleteRecordingAfterDays).toBe(60);
		expect(partial.preferLowLatency).toBe(false);
		expect(partial.recording).toEqual(created.recording);

		// Omitting defaultCreator completely also preserves it
		const omittedUpdate = (await sendCmdToWorker(mf, "liveInput.update", {
			id: created.id,
			params: { enabled: true },
		})) as LiveInput;
		expect(omittedUpdate.defaultCreator).toBe("alice");

		// Invalid defaultCreator values on update are rejected
		for (const badCreator of ["", "a".repeat(65)]) {
			await expect(
				sendCmdToWorker(mf, "liveInput.update", {
					id: created.id,
					params: { defaultCreator: badCreator },
				})
			).rejects.toMatchObject({
				name: "BadRequestError",
				code: 10005,
				statusCode: 400,
			});
		}

		await expect(
			sendCmdToWorker(mf, "liveInput.update", {
				id: "00000000-0000-0000-0000-000000000000",
				params: { deleteRecordingAfterDays: 5 },
			})
		).rejects.toMatchObject({
			name: "NotFoundError",
			code: 10003,
			statusCode: 404,
			message: expect.stringContaining("Live input not found"),
		});

		const updatedRecording = (await sendCmdToWorker(mf, "liveInput.update", {
			id: created.id,
			params: {
				recording: { mode: "automatic" },
				deleteRecordingAfterDays: null,
				defaultCreator: null,
			},
		})) as LiveInput;

		expect(updatedRecording.recording).toEqual({
			mode: "automatic",
			timeoutSeconds: 0,
			requireSignedURLs: false,
			allowedOrigins: [],
			hideLiveViewerCount: false,
		});
		expect(updatedRecording.deleteRecordingAfterDays).toBeNull();
		expect(updatedRecording.defaultCreator).toBeNull();
	});

	test("rotateKeys replaces ingest credentials and sets whole-second keysRotatedAt without mutating modified", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const object = await getStreamObjectControl(mf);
		await object.enableFakeTimers(FAKE_TIME_START);

		const created = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: {
				meta: { name: "rotate-me" },
				preferLowLatency: true,
				recording: { mode: "automatic", timeoutSeconds: 45 },
			},
		})) as LiveInput;
		expect(created.keysRotatedAt).toBeNull();

		await object.advanceFakeTime(10_456);
		const rotated = (await sendCmdToWorker(mf, "liveInput.rotateKeys", {
			id: created.id,
		})) as LiveInput;

		expect(rotated.id).toBe(created.id);
		expect(rotated.created).toBe(created.created);
		expect(rotated.modified).toBe(created.modified);
		expect(rotated.keysRotatedAt).toMatch(
			/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/
		);
		expect(rotated.recording.timeoutSeconds).toBe(45);
		expect(rotated.meta).toEqual({ name: "rotate-me" });

		expect(rotated.rtmps.streamKey).not.toBe(created.rtmps.streamKey);
		expect(rotated.rtmpsPlayback?.streamKey).not.toBe(
			created.rtmpsPlayback?.streamKey
		);
		expect(rotated.srt?.passphrase).not.toBe(created.srt?.passphrase);
		expect(rotated.srtPlayback?.passphrase).not.toBe(
			created.srtPlayback?.passphrase
		);
		expect(rotated.webRTCPublishUrl).not.toBe(created.webRTCPublishUrl);

		expect(rotated.srt?.streamId).toBe(created.srt?.streamId);
		expect(rotated.srtPlayback?.streamId).toBe(created.srtPlayback?.streamId);
		expect(rotated.webRTCPlaybackUrl).toBe(created.webRTCPlaybackUrl);
		expect(rotated.hlsPlaybackUrl).toBe(created.hlsPlaybackUrl);
		expect(rotated.dashPlaybackUrl).toBe(created.dashPlaybackUrl);
	});

	test("rejects empty and dot-segment live input ids and missing live inputs", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);

		for (const invalid of ["", ".", ".."]) {
			await expect(
				sendCmdToWorker(mf, "liveInput.details", { id: invalid })
			).rejects.toThrow("invalid live input id");
			await expect(
				sendCmdToWorker(mf, "liveInput.update", { id: invalid, params: {} })
			).rejects.toThrow("invalid live input id");
			await expect(
				sendCmdToWorker(mf, "liveInput.delete", { id: invalid })
			).rejects.toThrow("invalid live input id");
			await expect(
				sendCmdToWorker(mf, "liveInput.rotateKeys", { id: invalid })
			).rejects.toThrow("invalid live input id");
			await expect(
				sendCmdToWorker(mf, "liveInput.outputs.list", { id: invalid })
			).rejects.toThrow("invalid live input id");
			await expect(
				sendCmdToWorker(mf, "liveInput.videos.list", { id: invalid })
			).rejects.toThrow("invalid live input id");
		}

		const missingId = "00000000-0000-0000-0000-000000000000";
		await expect(
			sendCmdToWorker(mf, "liveInput.details", { id: missingId })
		).rejects.toThrow("Live input not found");
		await expect(
			sendCmdToWorker(mf, "liveInput.update", {
				id: missingId,
				params: { enabled: false },
			})
		).rejects.toThrow("Live input not found");
		await expect(
			sendCmdToWorker(mf, "liveInput.delete", { id: missingId })
		).rejects.toThrow("Live input not found");
		await expect(
			sendCmdToWorker(mf, "liveInput.rotateKeys", { id: missingId })
		).rejects.toThrow("Live input not found");
	});

	test("list returns summaries only with ordering, time range filtering, and includeCounts", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const object = await getStreamObjectControl(mf);
		await object.enableFakeTimers(FAKE_TIME_START);

		expect(await sendCmdToWorker(mf, "liveInputs.list")).toEqual([]);
		expect(
			await sendCmdToWorker(mf, "liveInputs.list", {
				params: { includeCounts: true },
			})
		).toEqual({ liveInputs: [], range: 0, total: 0 });

		const li1 = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { meta: { n: "1" } },
		})) as LiveInput;
		await object.advanceFakeTime(10_000);
		const li2 = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: {
				meta: { n: "2" },
				enabled: false,
				deleteRecordingAfterDays: 30,
			},
		})) as LiveInput;
		await object.advanceFakeTime(10_000);
		const li3 = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { meta: { n: "3" } },
		})) as LiveInput;

		const desc = (await sendCmdToWorker(
			mf,
			"liveInputs.list"
		)) as LiveInputSummary[];
		expect(desc.map((x) => x.id)).toEqual([li3.id, li2.id, li1.id]);
		expect(Object.keys(desc[1]).sort()).toEqual([
			"created",
			"deleteRecordingAfterDays",
			"enabled",
			"id",
			"meta",
			"modified",
		]);
		expect(desc[1].enabled).toBe(false);
		expect(desc[1].deleteRecordingAfterDays).toBe(30);

		const asc = (await sendCmdToWorker(mf, "liveInputs.list", {
			params: { asc: true },
		})) as LiveInputSummary[];
		expect(asc.map((x) => x.id)).toEqual([li1.id, li2.id, li3.id]);

		const withCounts = (await sendCmdToWorker(mf, "liveInputs.list", {
			params: {
				after: new Date(FAKE_TIME_START + 5_000).toISOString(),
				limit: 1,
				includeCounts: true,
			},
		})) as LiveInputsListWithCounts;

		expect(withCounts.liveInputs).toHaveLength(1);
		expect(withCounts.liveInputs[0].id).toBe(li3.id);
		expect(withCounts.range).toBe(2);
		expect(withCounts.total).toBe(3);

		const emptyBounds = (await sendCmdToWorker(mf, "liveInputs.list", {
			params: { before: "", after: "" },
		})) as LiveInputSummary[];
		expect(emptyBounds).toHaveLength(3);

		const clamped = (await sendCmdToWorker(mf, "liveInputs.list", {
			params: { limit: 5000 },
		})) as LiveInputSummary[];
		expect(clamped).toHaveLength(3);

		for (const badLimit of [-1, 1.5]) {
			await expect(
				sendCmdToWorker(mf, "liveInputs.list", {
					params: { limit: badLimit },
				})
			).rejects.toThrow("limit must be a non-negative integer");
		}

		for (const badTs of [
			"not-a-date",
			"2026-02-30T00:00:00Z",
			"2026-04-01t12:00:00z",
		]) {
			await expect(
				sendCmdToWorker(mf, "liveInputs.list", {
					params: { before: badTs },
				})
			).rejects.toThrow("Invalid before timestamp");
		}
	});

	test("list compares RFC3339 without milliseconds and with timezone offsets accurately", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const object = await getStreamObjectControl(mf);
		const t500 = Date.UTC(2026, 3, 1, 12, 0, 0, 500);
		await object.enableFakeTimers(t500);

		const liHalfSec = (await sendCmdToWorker(mf, "liveInputs.create", {
			params: { meta: { n: "half-sec" } },
		})) as LiveInput;
		expect(liHalfSec.created).toBe("2026-04-01T12:00:00.500Z");

		const beforeWholeSec = (await sendCmdToWorker(mf, "liveInputs.list", {
			params: { before: "2026-04-01T12:00:00Z" },
		})) as LiveInputSummary[];
		expect(beforeWholeSec).toEqual([]);

		const afterWholeSec = (await sendCmdToWorker(mf, "liveInputs.list", {
			params: { after: "2026-04-01T12:00:00Z" },
		})) as LiveInputSummary[];
		expect(afterWholeSec.map((x) => x.id)).toEqual([liHalfSec.id]);

		const beforeTz = (await sendCmdToWorker(mf, "liveInputs.list", {
			params: { before: "2026-04-01T14:00:00+02:00" },
		})) as LiveInputSummary[];
		expect(beforeTz).toEqual([]);

		const afterTz = (await sendCmdToWorker(mf, "liveInputs.list", {
			params: { after: "2026-04-01T14:00:00+02:00" },
		})) as LiveInputSummary[];
		expect(afterTz.map((x) => x.id)).toEqual([liHalfSec.id]);

		const beforeNano = (await sendCmdToWorker(mf, "liveInputs.list", {
			params: { before: "2026-04-01T12:00:00.500000001Z" },
		})) as LiveInputSummary[];
		expect(beforeNano.map((x) => x.id)).toEqual([liHalfSec.id]);

		const afterNano = (await sendCmdToWorker(mf, "liveInputs.list", {
			params: { after: "2026-04-01T12:00:00.500000001Z" },
		})) as LiveInputSummary[];
		expect(afterNano).toEqual([]);
	});

	test("delete removes live input and outputs without deleting recorded videos", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);
		const { http: videoUrl } = await useServer(
			staticBytesListener(TEST_VIDEO_BYTES)
		);

		const liveInput = (await sendCmdToWorker(
			mf,
			"liveInputs.create"
		)) as LiveInput;
		await sendCmdToWorker(mf, "liveInput.outputs.create", {
			id: liveInput.id,
			params: { url: "rtmp://a.rtmp.youtube.com/live2", streamKey: "yt-key" },
		});

		const video = (await sendCmdToWorker(mf, "upload", {
			url: videoUrl.toString(),
		})) as Video;
		const object = await getStreamObjectControl(mf);
		await object.sqlQuery(
			"UPDATE _mf_stream_videos SET live_input_id = ? WHERE id = ?",
			liveInput.id,
			video.id
		);

		await sendCmdToWorker(mf, "liveInput.delete", { id: liveInput.id });

		await expect(
			sendCmdToWorker(mf, "liveInput.details", { id: liveInput.id })
		).rejects.toThrow("Live input not found");
		await expect(
			sendCmdToWorker(mf, "liveInput.outputs.list", { id: liveInput.id })
		).rejects.toThrow("Live input not found");

		const details = (await sendCmdToWorker(mf, "video.details", {
			id: video.id,
		})) as Video;
		expect(details.id).toBe(video.id);
		expect(details.liveInputId).toBe(liveInput.id);

		const recordings = (await sendCmdToWorker(mf, "liveInput.videos.list", {
			id: liveInput.id,
		})) as Video[];
		expect(recordings.map((v) => v.id)).toEqual([video.id]);
	});
});
