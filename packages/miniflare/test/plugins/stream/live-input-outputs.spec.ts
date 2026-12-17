import { describe, test } from "vitest";
import { useDispose } from "../../test-shared";
import { createMiniflare, sendCmdToWorker } from "./helpers";
import type {
	StreamLiveInput as LiveInput,
	StreamLiveInputOutput as LiveInputOutput,
} from "miniflare";

describe("Stream live input outputs", () => {
	test("CRUD lifecycle for RTMP, RTMPS, and SRT outputs", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);

		const liveInput = (await sendCmdToWorker(
			mf,
			"liveInputs.create"
		)) as LiveInput;

		expect(
			await sendCmdToWorker(mf, "liveInput.outputs.list", { id: liveInput.id })
		).toEqual([]);

		const rtmp = (await sendCmdToWorker(mf, "liveInput.outputs.create", {
			id: liveInput.id,
			params: {
				url: "rtmp://a.rtmp.youtube.com/live2",
				streamKey: "yt-secret",
			},
		})) as LiveInputOutput;
		expect(rtmp).toEqual({
			id: expect.any(String),
			url: "rtmp://a.rtmp.youtube.com/live2",
			streamKey: "yt-secret",
			enabled: true,
			status: null,
		});

		const srt = (await sendCmdToWorker(mf, "liveInput.outputs.create", {
			id: liveInput.id,
			params: {
				url: "srt://example.com:778?streamid=abc",
				streamKey: "",
				enabled: false,
			},
		})) as LiveInputOutput;
		expect(srt).toEqual({
			id: expect.any(String),
			url: "srt://example.com:778?streamid=abc",
			streamKey: null,
			enabled: false,
			status: null,
		});

		const rtmps = (await sendCmdToWorker(mf, "liveInput.outputs.create", {
			id: liveInput.id,
			params: { url: "rtmps://live.example.com:443/live/" },
		})) as LiveInputOutput;
		expect(rtmps.streamKey).toBeNull();
		expect(rtmps.enabled).toBe(true);

		const listed = (await sendCmdToWorker(mf, "liveInput.outputs.list", {
			id: liveInput.id,
		})) as LiveInputOutput[];
		expect(listed).toHaveLength(3);

		const updated = (await sendCmdToWorker(mf, "liveInput.outputs.update", {
			id: liveInput.id,
			outputId: srt.id,
			params: { enabled: true },
		})) as LiveInputOutput;
		expect(updated).toEqual({ ...srt, enabled: true });

		const disabledByDefault = (await sendCmdToWorker(
			mf,
			"liveInput.outputs.update",
			{
				id: liveInput.id,
				outputId: srt.id,
				params: {},
			}
		)) as LiveInputOutput;
		expect(disabledByDefault.enabled).toBe(false);

		const ivs = (await sendCmdToWorker(mf, "liveInput.outputs.create", {
			id: liveInput.id,
			params: {
				url: "rtmps://fa723fc1b171.global-contribute.live-video.net",
				streamKey: "ivs-key",
			},
		})) as LiveInputOutput;
		expect(ivs.url).toBe(
			"rtmps://fa723fc1b171.global-contribute.live-video.net:443/app"
		);

		await sendCmdToWorker(mf, "liveInput.outputs.delete", {
			id: liveInput.id,
			outputId: rtmp.id,
		});

		const afterDelete = (await sendCmdToWorker(mf, "liveInput.outputs.list", {
			id: liveInput.id,
		})) as LiveInputOutput[];
		expect(afterDelete.map((o) => o.id)).toEqual([srt.id, rtmps.id, ivs.id]);
	});

	test("validates output URLs, outputIds, and ownership isolation", async ({
		expect,
	}) => {
		const mf = createMiniflare();
		useDispose(mf);

		const li1 = (await sendCmdToWorker(mf, "liveInputs.create")) as LiveInput;
		const li2 = (await sendCmdToWorker(mf, "liveInputs.create")) as LiveInput;

		for (const badUrl of ["", "not-a-url"]) {
			await expect(
				sendCmdToWorker(mf, "liveInput.outputs.create", {
					id: li1.id,
					params: { url: badUrl },
				})
			).rejects.toMatchObject({
				name: "BadRequestError",
				code: 10005,
				statusCode: 400,
				message: expect.stringContaining("Invalid URL to stream to"),
			});
		}
		for (const badUrl of [
			"https://example.com/live",
			"http://example.com/live",
			"rtmp:///live",
			"rtmps://",
			"srt://",
		]) {
			await expect(
				sendCmdToWorker(mf, "liveInput.outputs.create", {
					id: li1.id,
					params: { url: badUrl },
				})
			).rejects.toMatchObject({
				name: "InvalidURLError",
				code: 10010,
				statusCode: 400,
			});
		}

		await expect(
			sendCmdToWorker(mf, "liveInput.outputs.create", {
				id: li1.id,
				params: { url: "srt://example.com:778?foo=bar" },
			})
		).rejects.toThrow("invalid query parameters");
		await expect(
			sendCmdToWorker(mf, "liveInput.outputs.create", {
				id: li1.id,
				params: { url: "srt://example.com:778?streamid=abc&extra=1" },
			})
		).rejects.toThrow("invalid query parameters");

		const validSrt = (await sendCmdToWorker(mf, "liveInput.outputs.create", {
			id: li1.id,
			params: {
				url: "srt://example.com:778?streamid=abc&passphrase=secret123",
			},
		})) as LiveInputOutput;
		expect(validSrt.url).toBe(
			"srt://example.com:778?streamid=abc&passphrase=secret123"
		);

		await expect(
			sendCmdToWorker(mf, "liveInput.outputs.create", {
				id: li1.id,
				params: { url: "rtmp://example.com/live", enabled: "yes" },
			})
		).rejects.toThrow("enabled must be a boolean");

		const out1 = (await sendCmdToWorker(mf, "liveInput.outputs.create", {
			id: li1.id,
			params: { url: "rtmp://example.com/live", streamKey: "k1" },
		})) as LiveInputOutput;

		await expect(
			sendCmdToWorker(mf, "liveInput.outputs.update", {
				id: li1.id,
				outputId: out1.id,
				params: { enabled: 1 },
			})
		).rejects.toThrow("enabled must be a boolean");

		const missingId = "00000000-0000-0000-0000-000000000000";
		await expect(
			sendCmdToWorker(mf, "liveInput.outputs.create", {
				id: missingId,
				params: { url: "rtmp://example.com/live" },
			})
		).rejects.toThrow("Live input not found");
		await expect(
			sendCmdToWorker(mf, "liveInput.outputs.update", {
				id: missingId,
				outputId: out1.id,
				params: { enabled: "invalid-type" },
			})
		).rejects.toThrow("Live input not found");
		await expect(
			sendCmdToWorker(mf, "liveInput.outputs.delete", {
				id: missingId,
				outputId: out1.id,
			})
		).rejects.toThrow("Live input not found");

		await expect(
			sendCmdToWorker(mf, "liveInput.outputs.update", {
				id: li2.id,
				outputId: out1.id,
				params: { enabled: false },
			})
		).rejects.toThrow("Live input output not found");
		await expect(
			sendCmdToWorker(mf, "liveInput.outputs.delete", {
				id: li2.id,
				outputId: out1.id,
			})
		).rejects.toThrow("Live input output not found");

		for (const invalid of ["", ".", ".."]) {
			await expect(
				sendCmdToWorker(mf, "liveInput.outputs.update", {
					id: li1.id,
					outputId: invalid,
					params: { enabled: false },
				})
			).rejects.toThrow("invalid outputId");
			await expect(
				sendCmdToWorker(mf, "liveInput.outputs.delete", {
					id: li1.id,
					outputId: invalid,
				})
			).rejects.toThrow("invalid outputId");
		}
	});
});
