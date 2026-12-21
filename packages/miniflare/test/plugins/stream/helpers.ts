import {
	Miniflare,
	STREAM_COMPAT_DATE,
	STREAM_OBJECT_CLASS_NAME,
	STREAM_PLUGIN_NAME,
} from "miniflare";
import {
	MiniflareDurableObjectControlStub,
	singleModuleManifest,
} from "../../test-shared";
import type {
	StreamUrlUploadParams,
	StreamVideo as Video,
} from "@cloudflare/workers-types";
import type { MiniflareOptions } from "miniflare";
import type http from "node:http";

// Mock image / video bytes
export const TEST_VIDEO_BYTES = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
export const TEST_IMAGE_BYTES = new Uint8Array([255, 216, 255, 224]);
export const FAKE_TIME_START = 1_000_000;

const STREAM_OBJECT_NAME = "stream-data";

export function staticBytesListener(bytes: Uint8Array): http.RequestListener {
	return (_req, res) => {
		res.writeHead(200, { "Content-Type": "application/octet-stream" });
		res.end(Buffer.from(bytes));
	};
}

export function statusListener(
	statusCode: number,
	statusMessage?: string
): http.RequestListener {
	return (_req, res) => {
		res.writeHead(statusCode, statusMessage);
		res.end();
	};
}

export const WORKER_SCRIPT = `
export default {
	async fetch(request, env) {
		try {
			const { op, args } = JSON.parse(await request.text(), (_key, value) =>
				value && typeof value === "object" && "__date" in value
					? new Date(value.__date)
					: value
			);
			const stream = env.STREAM;
			const result = await handleCommand(stream, op, args || {});
			return Response.json({ ok: true, result });
		} catch (err) {
			return Response.json({
				ok: false,
				error: err.message,
				name: err.name,
				code: err.code,
				statusCode: err.statusCode,
			}, { status: 200 });
		}
	}
}

async function handleCommand(stream, op, args) {
	switch (op) {
		case "upload": {
			const resp = await fetch(args.url);
			return stream.upload(resp.body, args.params);
		}
		case "upload.bytes":
			return stream.upload(
				new Blob([new Uint8Array(args.bytes)]).stream(),
				args.params
			);
		case "upload.fromUrl":
			return stream.upload(args.url, args.params);
		case "video.details":
			return stream.video(args.id).details();
		case "video.update": {
			const params =
				args.rawParams !== undefined ? args.rawParams : { ...args.params };
			if (Array.isArray(args.undefinedKeys)) {
				for (const key of args.undefinedKeys) {
					params[key] = undefined;
				}
			}
			return stream.video(args.id).update(params);
		}
		case "video.delete":
			await stream.video(args.id).delete();
			return null;
		case "video.generateToken":
			return stream.video(args.id).generateToken(args.options);
		case "clip":
			return stream.clip(args.id, args.params);
		case "videos.list":
			return stream.videos.list(args.params);
		case "captions.generate":
			return stream.video(args.id).captions.generate(args.language);
		case "captions.list":
			return stream.video(args.id).captions.list(args.language);
		case "captions.get": {
			const file = await stream.video(args.id).captions.get(args.language);
			return new Response(file).text();
		}
		case "captions.delete":
			await stream.video(args.id).captions.delete(args.language);
			return null;
		case "captions.upload": {
			const stream_input = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(args.content ?? "test"));
					controller.close();
				}
			});
			return stream.video(args.id).captions.upload(args.language, stream_input);
		}
		case "downloads.generate":
			return stream.video(args.id).downloads.generate(args.type);
		case "downloads.get":
			return stream.video(args.id).downloads.get();
		case "downloads.delete":
			await stream.video(args.id).downloads.delete(args.type);
			return null;
		case "watermarks.generate": {
			const resp = await fetch(args.url);
			return stream.watermarks.generate(resp.body, args.params || {});
		}
		case "watermarks.generate.fromUrl":
			return stream.watermarks.generate(args.url, args.params || {});
		case "watermarks.generate.fromStream": {
			const stream_input = new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode("test"));
					controller.close();
				}
			});
			return stream.watermarks.generate(stream_input, args.params || {});
		}
		case "watermarks.list":
			return stream.watermarks.list();
		case "watermarks.get":
			return stream.watermarks.get(args.id);
		case "watermarks.delete":
			await stream.watermarks.delete(args.id);
			return null;
		case "createDirectUpload":
			return stream.createDirectUpload(args.params || {});
		case "liveInputs.create":
			return stream.liveInputs.create(args.params);
		case "liveInputs.list":
			return stream.liveInputs.list(args.params);
		case "liveInput.details":
			return stream.liveInput(args.id).details();
		case "liveInput.update": {
			const params =
				args.rawParams !== undefined ? args.rawParams : { ...args.params };
			if (Array.isArray(args.undefinedKeys)) {
				for (const key of args.undefinedKeys) {
					params[key] = undefined;
				}
			}
			return stream.liveInput(args.id).update(params);
		}
		case "liveInput.delete":
			await stream.liveInput(args.id).delete();
			return null;
		case "liveInput.rotateKeys":
			return stream.liveInput(args.id).rotateKeys();
		case "liveInput.outputs.list":
			return stream.liveInput(args.id).outputs.list();
		case "liveInput.outputs.create":
			return stream.liveInput(args.id).outputs.create(args.params);
		case "liveInput.outputs.update":
			return stream.liveInput(args.id).outputs.update(args.outputId, args.params);
		case "liveInput.outputs.delete":
			await stream.liveInput(args.id).outputs.delete(args.outputId);
			return null;
		case "liveInput.videos.list":
			return stream.liveInput(args.id).videos.list(args.params);
		default:
			throw new Error("Unknown op: " + op);
	}
}
`;

export function createMiniflare(
	options: Partial<MiniflareOptions> = {}
): Miniflare {
	return new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: STREAM_COMPAT_DATE,
					compatibilityFlags: ["enhanced_error_serialization"],
					env: { STREAM: { type: "stream" } },
					manifest: singleModuleManifest(WORKER_SCRIPT),
				},
			},
		],
		...options,
	} as MiniflareOptions);
}

export async function getStreamObjectControl(
	mf: Miniflare
): Promise<MiniflareDurableObjectControlStub> {
	const objectNamespace = await mf._getInternalDurableObjectNamespace(
		STREAM_PLUGIN_NAME,
		"stream:object",
		STREAM_OBJECT_CLASS_NAME
	);
	const objectId = objectNamespace.idFromName(STREAM_OBJECT_NAME);
	const objectStub = objectNamespace.get(objectId);
	return new MiniflareDurableObjectControlStub(objectStub);
}

type CmdError = Error & { name: string; code?: number; statusCode?: number };

export async function sendCmdToWorker(
	mf: Miniflare,
	op: string,
	args: Record<string, unknown> = {}
): Promise<unknown> {
	const resp = await mf.dispatchFetch("http://placeholder", {
		method: "POST",
		body: JSON.stringify({ op, args }, function (key, value: unknown) {
			const raw = (this as Record<string, unknown>)[key];
			if (raw instanceof Date) {
				const ms = raw.getTime();
				return { __date: Number.isNaN(ms) ? "NaN" : ms };
			}
			return value;
		}),
		headers: { "Content-Type": "application/json" },
	});
	const data = (await resp.json()) as {
		ok: boolean;
		result: unknown;
		error?: string;
		name?: string;
		code?: number;
		statusCode?: number;
	};
	if (!data.ok) {
		const err: CmdError = new Error(data.error);
		err.name = data.name ?? "Error";
		err.code = data.code;
		err.statusCode = data.statusCode;
		throw err;
	}
	return data.result;
}

export async function uploadTestVideo(
	mf: Miniflare,
	params?: StreamUrlUploadParams
): Promise<Video> {
	return (await sendCmdToWorker(mf, "upload.bytes", {
		bytes: Array.from(TEST_VIDEO_BYTES),
		params,
	})) as Video;
}
