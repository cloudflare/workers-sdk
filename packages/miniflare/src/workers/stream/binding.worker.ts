import { RpcTarget, WorkerEntrypoint } from "cloudflare:workers";
import { getPublicUrl } from "miniflare:shared";
import { BadRequestError, InvalidURLError } from "./errors";
import {
	rowToStreamCaption,
	rowToStreamDownload,
	rowToStreamLiveInput,
	rowToStreamLiveInputOutput,
	rowToStreamLiveInputSummary,
	rowToStreamVideo,
	rowToStreamWatermark,
} from "./schemas";
import type { StreamObject } from "./object.worker";
import type { VideoRow } from "./schemas";
import type {
	StreamBinding as StreamBindingInterface,
	StreamLiveInput,
	StreamLiveInputCreateParams,
	StreamLiveInputHandle,
	StreamLiveInputOutput,
	StreamLiveInputOutputCreateParams,
	StreamLiveInputOutputs,
	StreamLiveInputOutputUpdateParams,
	StreamLiveInputs,
	StreamLiveInputsListParams,
	StreamLiveInputsListWithCountsResponse,
	StreamLiveInputSummary,
	StreamLiveInputUpdateParams,
	StreamLiveInputVideos,
} from "./types";

interface Env {
	store: DurableObjectNamespace<StreamObject>;
	MINIFLARE_LOOPBACK: Fetcher;
}

function getStub(env: Env): DurableObjectStub<StreamObject> {
	const id = env.store.idFromName("stream-data");
	return env.store.get(id);
}

async function toStreamVideo(env: Env, row: VideoRow): Promise<StreamVideo> {
	const entryUrl = await getPublicUrl(env.MINIFLARE_LOOPBACK);
	return rowToStreamVideo(row, entryUrl);
}

function rowsToDownloadResponse(
	rows: { type: StreamDownloadType; download: StreamDownload }[]
): StreamDownloadGetResponse {
	const result: StreamDownloadGetResponse = {};
	for (const { type, download } of rows) {
		result[type] = download;
	}
	return result;
}

export class StreamBinding
	extends WorkerEntrypoint<Env>
	implements StreamBindingInterface
{
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const match = url.pathname.match(/^\/__cf_local\/stream\/([^/]+)\/watch$/);
		if (!match) {
			return new Response("Not found", { status: 404 });
		}

		const videoId = match[1];
		const stub = getStub(this.env);

		// Get video blob from Durable Object
		const result = await stub.getVideoBlob(videoId);
		if (result === null) {
			return new Response("Video not found", { status: 404 });
		}

		return new Response(result.stream, {
			headers: {
				"Content-Type": "video/mp4",
				"Content-Length": result.size.toString(),
			},
		});
	}

	async upload(
		urlOrBody: string | ReadableStream<Uint8Array>,
		params?: StreamUrlUploadParams
	): Promise<StreamVideo> {
		let body: ReadableStream<Uint8Array>;
		if (typeof urlOrBody === "string") {
			const response = await fetch(urlOrBody);
			if (!response.ok || response.body === null) {
				throw new InvalidURLError(
					`Failed to fetch video from URL: ${response.status} ${response.statusText}`
				);
			}
			body = response.body;
		} else {
			body = urlOrBody;
		}
		const stub = getStub(this.env);
		const row = await stub.createVideo(body, params ?? {});
		return toStreamVideo(this.env, row);
	}

	// Not supported in local mode yet
	async createDirectUpload(
		_params: StreamDirectUploadCreateParams
	): Promise<StreamDirectUpload> {
		throw new BadRequestError(
			"createDirectUpload is not supported in local mode"
		);
	}

	/**
	 * Creates a new video from a time range of an existing video.
	 *
	 * Local mode cannot trim video, so the clip plays back the full source file.
	 *
	 * @param videoId The source video to clip from.
	 * @param params The time range to clip.
	 * @returns The newly created clip.
	 */
	async clip(videoId: string, params: StreamClipParams): Promise<StreamVideo> {
		const stub = getStub(this.env);
		const row = await stub.clipVideo(videoId, params);
		return toStreamVideo(this.env, row);
	}

	video(id: string): StreamVideoHandle {
		return new StreamVideoHandleImpl(this.env, id);
	}

	get videos(): StreamVideos {
		return new StreamVideosImpl(this.env);
	}

	get watermarks(): StreamWatermarks {
		return new StreamWatermarksImpl(this.env);
	}

	get liveInputs(): StreamLiveInputs {
		return new StreamLiveInputsImpl(this.env);
	}

	liveInput(id: string): StreamLiveInputHandle {
		return new StreamLiveInputHandleImpl(this.env, id);
	}
}

class StreamScopedCaptionsImpl
	extends RpcTarget
	implements StreamScopedCaptions
{
	readonly #env: Env;
	readonly #videoId: string;

	constructor(env: Env, videoId: string) {
		super();
		this.#env = env;
		this.#videoId = videoId;
	}

	async upload(
		language: string,
		input: ReadableStream
	): Promise<StreamCaption> {
		const stub = getStub(this.#env);
		const row = await stub.uploadCaption(this.#videoId, language, input);
		return rowToStreamCaption(row);
	}

	async generate(language: string): Promise<StreamCaption> {
		const stub = getStub(this.#env);
		const row = await stub.generateCaption(this.#videoId, language);
		return rowToStreamCaption(row);
	}

	async list(language?: string): Promise<StreamCaption[]> {
		const stub = getStub(this.#env);
		const rows = await stub.listCaptions(this.#videoId, language);
		return rows.map(rowToStreamCaption);
	}

	async get(language: string): Promise<ReadableStream> {
		const stub = getStub(this.#env);
		return stub.getCaptionFile(this.#videoId, language);
	}

	async delete(language: string): Promise<void> {
		const stub = getStub(this.#env);
		await stub.deleteCaption(this.#videoId, language);
	}
}

class StreamScopedDownloadsImpl
	extends RpcTarget
	implements StreamScopedDownloads
{
	readonly #env: Env;
	readonly #videoId: string;

	constructor(env: Env, videoId: string) {
		super();
		this.#env = env;
		this.#videoId = videoId;
	}

	async generate(
		downloadType: StreamDownloadType = "default"
	): Promise<StreamDownloadGetResponse> {
		const stub = getStub(this.#env);
		const rows = await stub.generateDownload(this.#videoId, downloadType);
		return rowsToDownloadResponse(rows.map(rowToStreamDownload));
	}

	async get(): Promise<StreamDownloadGetResponse> {
		const stub = getStub(this.#env);
		const rows = await stub.listDownloads(this.#videoId);
		return rowsToDownloadResponse(rows.map(rowToStreamDownload));
	}

	async delete(downloadType: StreamDownloadType = "default"): Promise<void> {
		const stub = getStub(this.#env);
		await stub.deleteDownload(this.#videoId, downloadType);
	}
}

class StreamVideoHandleImpl extends RpcTarget implements StreamVideoHandle {
	readonly id: string;
	readonly #env: Env;

	constructor(env: Env, id: string) {
		super();
		this.#env = env;
		this.id = id;
	}

	async details(): Promise<StreamVideo> {
		const stub = getStub(this.#env);
		const row = await stub.getVideo(this.id);
		return toStreamVideo(this.#env, row);
	}

	async update(params: StreamUpdateVideoParams): Promise<StreamVideo> {
		const stub = getStub(this.#env);
		const row = await stub.updateVideo(this.id, params);
		return toStreamVideo(this.#env, row);
	}

	async delete(): Promise<void> {
		const stub = getStub(this.#env);
		await stub.deleteVideo(this.id);
	}

	async generateToken(options?: StreamSignedTokenOptions): Promise<string> {
		const stub = getStub(this.#env);
		return stub.generateToken(this.id, options);
	}

	get downloads(): StreamScopedDownloads {
		return new StreamScopedDownloadsImpl(this.#env, this.id);
	}

	get captions(): StreamScopedCaptions {
		return new StreamScopedCaptionsImpl(this.#env, this.id);
	}
}

class StreamVideosImpl extends RpcTarget implements StreamVideos {
	readonly #env: Env;

	constructor(env: Env) {
		super();
		this.#env = env;
	}

	async list(params?: StreamVideosListParams): Promise<StreamVideo[]> {
		const stub = getStub(this.#env);
		const rows = await stub.listVideos(params);
		const entryUrl = await getPublicUrl(this.#env.MINIFLARE_LOOPBACK);
		return rows.map((row) => rowToStreamVideo(row, entryUrl));
	}
}

class StreamWatermarksImpl extends RpcTarget implements StreamWatermarks {
	readonly #env: Env;

	constructor(env: Env) {
		super();
		this.#env = env;
	}

	async generate(
		streamOrUrl: ReadableStream | string,
		params: StreamWatermarkCreateParams
	): Promise<StreamWatermark> {
		if (
			params.opacity !== undefined &&
			(params.opacity < 0 || params.opacity > 1)
		) {
			throw new BadRequestError("opacity must be between 0.0 and 1.0");
		}
		if (
			params.padding !== undefined &&
			(params.padding < 0 || params.padding > 1)
		) {
			throw new BadRequestError("padding must be between 0.0 and 1.0");
		}
		if (params.scale !== undefined && (params.scale < 0 || params.scale > 1)) {
			throw new BadRequestError("scale must be between 0.0 and 1.0");
		}
		const stub = getStub(this.#env);
		if (typeof streamOrUrl === "string") {
			const row = await stub.createWatermarkFromUrl(streamOrUrl, params);
			return rowToStreamWatermark(row);
		}
		// ReadableStream — pre-fetched data passed directly
		const buffer = await new Response(streamOrUrl).arrayBuffer();
		const row = await stub.createWatermarkFromBody(buffer, null, params);
		return rowToStreamWatermark(row);
	}

	async list(): Promise<StreamWatermark[]> {
		const stub = getStub(this.#env);
		const rows = await stub.listWatermarks();
		return rows.map(rowToStreamWatermark);
	}

	async get(watermarkId: string): Promise<StreamWatermark> {
		const stub = getStub(this.#env);
		const row = await stub.getWatermark(watermarkId);
		return rowToStreamWatermark(row);
	}

	async delete(watermarkId: string): Promise<void> {
		const stub = getStub(this.#env);
		await stub.deleteWatermark(watermarkId);
	}
}

class StreamLiveInputsImpl extends RpcTarget implements StreamLiveInputs {
	readonly #env: Env;

	constructor(env: Env) {
		super();
		this.#env = env;
	}

	async create(params?: StreamLiveInputCreateParams): Promise<StreamLiveInput> {
		const stub = getStub(this.#env);
		const row = await stub.createLiveInput(params);
		return rowToStreamLiveInput(row, { applyLowLatencyTimeoutOverride: false });
	}

	async list(
		params: StreamLiveInputsListParams & { includeCounts: true }
	): Promise<StreamLiveInputsListWithCountsResponse>;
	async list(
		params?: StreamLiveInputsListParams & { includeCounts?: false }
	): Promise<StreamLiveInputSummary[]>;
	async list(
		params?: StreamLiveInputsListParams & { includeCounts?: boolean }
	): Promise<
		StreamLiveInputSummary[] | StreamLiveInputsListWithCountsResponse
	> {
		const stub = getStub(this.#env);
		const result = await stub.listLiveInputs(params);
		const liveInputs = result.rows.map(rowToStreamLiveInputSummary);
		if (result.counts !== undefined) {
			return {
				liveInputs,
				total: result.counts.total,
				range: result.counts.range,
			};
		}
		return liveInputs;
	}
}

class StreamScopedLiveInputOutputsImpl
	extends RpcTarget
	implements StreamLiveInputOutputs
{
	readonly #env: Env;
	readonly #liveInputId: string;

	constructor(env: Env, liveInputId: string) {
		super();
		this.#env = env;
		this.#liveInputId = liveInputId;
	}

	async list(): Promise<StreamLiveInputOutput[]> {
		const stub = getStub(this.#env);
		const rows = await stub.listLiveInputOutputs(this.#liveInputId);
		return rows.map(rowToStreamLiveInputOutput);
	}

	async create(
		params: StreamLiveInputOutputCreateParams
	): Promise<StreamLiveInputOutput> {
		const stub = getStub(this.#env);
		const row = await stub.createLiveInputOutput(this.#liveInputId, params);
		return rowToStreamLiveInputOutput(row);
	}

	async update(
		outputId: string,
		params: StreamLiveInputOutputUpdateParams
	): Promise<StreamLiveInputOutput> {
		const stub = getStub(this.#env);
		const row = await stub.updateLiveInputOutput(
			this.#liveInputId,
			outputId,
			params
		);
		return rowToStreamLiveInputOutput(row);
	}

	async delete(outputId: string): Promise<void> {
		const stub = getStub(this.#env);
		await stub.deleteLiveInputOutput(this.#liveInputId, outputId);
	}
}

class StreamScopedLiveInputVideosImpl
	extends RpcTarget
	implements StreamLiveInputVideos
{
	readonly #env: Env;
	readonly #liveInputId: string;

	constructor(env: Env, liveInputId: string) {
		super();
		this.#env = env;
		this.#liveInputId = liveInputId;
	}

	async list(params?: StreamVideosListParams): Promise<StreamVideo[]> {
		const stub = getStub(this.#env);
		const rows = await stub.listLiveInputVideos(this.#liveInputId, params);
		const entryUrl = await getPublicUrl(this.#env.MINIFLARE_LOOPBACK);
		return rows.map((row) => rowToStreamVideo(row, entryUrl));
	}
}

class StreamLiveInputHandleImpl
	extends RpcTarget
	implements StreamLiveInputHandle
{
	readonly id: string;
	readonly #env: Env;

	constructor(env: Env, id: string) {
		super();
		this.#env = env;
		this.id = id;
	}

	async details(): Promise<StreamLiveInput> {
		const stub = getStub(this.#env);
		const row = await stub.getLiveInput(this.id);
		return rowToStreamLiveInput(row);
	}

	async update(params: StreamLiveInputUpdateParams): Promise<StreamLiveInput> {
		const stub = getStub(this.#env);
		const row = await stub.updateLiveInput(this.id, params);
		return rowToStreamLiveInput(row);
	}

	async delete(): Promise<void> {
		const stub = getStub(this.#env);
		await stub.deleteLiveInput(this.id);
	}

	async rotateKeys(): Promise<StreamLiveInput> {
		const stub = getStub(this.#env);
		const row = await stub.rotateLiveInputKeys(this.id);
		return rowToStreamLiveInput(row, { applyLowLatencyTimeoutOverride: false });
	}

	get outputs(): StreamLiveInputOutputs {
		return new StreamScopedLiveInputOutputsImpl(this.#env, this.id);
	}

	get videos(): StreamLiveInputVideos {
		return new StreamScopedLiveInputVideosImpl(this.#env, this.id);
	}
}
