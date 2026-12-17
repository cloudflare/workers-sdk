import { DurableObject } from "cloudflare:workers";
import {
	all,
	BlobStore,
	createTypedSql,
	get,
	isTypedValue,
	SharedBindings,
	Timers,
} from "miniflare:shared";
import { BadRequestError, InvalidURLError, NotFoundError } from "./errors";
import { LiveInputStore } from "./live-inputs";
import { SQL_SCHEMA } from "./schemas";
import { createStreamStatements } from "./sql";
import { buildLocalSignedToken } from "./token";
import {
	buildCreatedListQuery,
	buildTimeRangeConditions,
	resolveVideosListLimit,
	validatePathSegment,
} from "./validation";
import type {
	CaptionRow,
	DownloadRow,
	LiveInputOutputRow,
	LiveInputRow,
	LiveInputSummaryRow,
	VideoRow,
	WatermarkRow,
} from "./schemas";
import type {
	StreamLiveInputCreateParams,
	StreamLiveInputOutputCreateParams,
	StreamLiveInputOutputUpdateParams,
	StreamLiveInputsListParams,
	StreamLiveInputUpdateParams,
} from "./types";
import type {
	BlobId,
	MiniflareDurableObjectCf,
	TypedSql,
} from "miniflare:shared";

const BLOB_NAMESPACE = "stream-data";

const LOCAL_GENERATED_CAPTION_VTT = `WEBVTT

00:00:00.000 --> 00:00:05.000
Generated captions are not available in local development.
`;

function validateLanguageTag(language: unknown): asserts language is string {
	if (typeof language === "string") {
		try {
			Intl.getCanonicalLocales(language);
			return;
		} catch {}
	}

	throw new BadRequestError(`Invalid BCP 47 language tag: ${language}`);
}

interface Env {
	MINIFLARE_BLOBS?: Fetcher;
	[SharedBindings.MAYBE_JSON_ENABLE_CONTROL_ENDPOINTS]?: boolean;
}

export class StreamObject extends DurableObject<Env> {
	readonly timers = new Timers();
	readonly #blob: BlobStore;
	readonly #db: TypedSql;
	readonly #stmts: ReturnType<typeof createStreamStatements>;
	readonly #liveInputs: LiveInputStore;

	#now() {
		return new Date(this.timers.now()).toISOString();
	}

	constructor(state: DurableObjectState, env: Env) {
		super(state, env);
		const db = createTypedSql(state.storage);
		db.exec("PRAGMA foreign_keys = ON");
		db.exec(SQL_SCHEMA);
		this.#db = db;
		this.#stmts = createStreamStatements(db, () => this.#now());
		this.#liveInputs = new LiveInputStore(db, this.timers);
		this.#blob = new BlobStore(env.MINIFLARE_BLOBS as Fetcher, BLOB_NAMESPACE);
	}

	async createVideo(
		body: ReadableStream<Uint8Array> | null,
		params: StreamUrlUploadParams
	): Promise<VideoRow> {
		const id = crypto.randomUUID();
		const now = this.#now();

		let blobId: BlobId | null = null;
		let size = 0;

		if (body !== null) {
			// Count bytes while streaming through to blob storage
			const { readable, writable } = new TransformStream<
				Uint8Array,
				Uint8Array
			>({
				transform(chunk, controller) {
					size += chunk.byteLength;
					controller.enqueue(chunk);
				},
			});
			[blobId] = await Promise.all([
				this.#blob.put(readable),
				body.pipeTo(writable),
			]);
		}

		return this.#stmts.insertVideo({
			id,
			creator: params.creator ?? null,
			meta: JSON.stringify(params.meta ?? {}),
			allowed_origins: JSON.stringify(params.allowedOrigins ?? []),
			require_signed_urls: params.requireSignedURLs ? 1 : 0,
			scheduled_deletion: params.scheduledDeletion ?? null,
			thumbnail_timestamp_pct: params.thumbnailTimestampPct ?? 0,
			created: now,
			modified: now,
			uploaded: body !== null ? now : null,
			status_state: body !== null ? "ready" : "pendingupload",
			ready_to_stream: body !== null ? 1 : 0,
			size,
			duration: -1,
			input_width: 0,
			input_height: 0,
			clipped_from_id: null,
			blob_id: blobId,
		});
	}

	/**
	 * Creates a new video from a time range of an existing video.
	 *
	 * Local mode cannot trim video, so the clip stores a copy of the full source file.
	 *
	 * @param videoId The source video to clip from.
	 * @param params The time range to clip.
	 * @returns The newly created clip.
	 */
	async clipVideo(
		videoId: string,
		params: StreamClipParams | undefined
	): Promise<VideoRow> {
		// Params come from user code over RPC, so the declared type isn't guaranteed
		const start = params?.startTimeSeconds;
		const end = params?.endTimeSeconds;
		if (
			typeof start !== "number" ||
			typeof end !== "number" ||
			!Number.isFinite(start) ||
			!Number.isFinite(end)
		) {
			throw new BadRequestError(
				"startTimeSeconds and endTimeSeconds must be numbers"
			);
		}

		const source = get(this.#stmts.getVideo({ id: videoId }));
		if (source === undefined) {
			throw new NotFoundError(`Video not found: ${videoId}`);
		}

		// Matches the production clipping API's validation order and messages
		if (source.live_input_id !== null) {
			throw new BadRequestError(
				"to clip recordings of live streams, please refer to our live instant clipping documentation https://developers.cloudflare.com/stream/stream-live/live-instant-clipping/"
			);
		}
		if (start < 0 || end < 0) {
			throw new BadRequestError("negative input ranges failed validation");
		}
		if (end === 0) {
			throw new BadRequestError(
				"end time seconds failed validation for being 0"
			);
		}
		if (start >= end) {
			throw new BadRequestError(
				"start time must be strictly less than the end time"
			);
		}
		// Uploads don't record a duration locally (-1), so only clips can be
		// checked against the end of their source.
		if (source.duration >= 0 && end > source.duration) {
			throw new BadRequestError(
				"clip range must not exceed the duration of the parent media"
			);
		}

		const sourceBlob =
			source.blob_id === null ? null : await this.#blob.get(source.blob_id);
		if (sourceBlob === null) {
			throw new BadRequestError("Video is not ready to be clipped");
		}

		const blobId = await this.#blob.put(sourceBlob);
		const now = this.#now();

		return this.#stmts.insertVideo({
			id: crypto.randomUUID(),
			creator: null,
			meta: "{}",
			allowed_origins: "[]",
			require_signed_urls: 0,
			scheduled_deletion: null,
			thumbnail_timestamp_pct: 0,
			created: now,
			modified: now,
			uploaded: now,
			status_state: "ready",
			ready_to_stream: 1,
			size: source.size,
			// Round to ms so float error (0.3 - 0.1 = 0.1999…) can't reject a nested clip ending at 0.2
			duration: Math.round((end - start) * 1000) / 1000,
			input_width: source.input_width,
			input_height: source.input_height,
			clipped_from_id: source.id,
			blob_id: blobId,
		});
	}

	async getVideo(id: string): Promise<VideoRow> {
		const row = get(this.#stmts.getVideo({ id }));
		if (row === undefined) {
			throw new NotFoundError(`Video not found: ${id}`);
		}
		return row;
	}

	async updateVideo(
		id: string,
		params: StreamUpdateVideoParams
	): Promise<VideoRow> {
		return this.#stmts.updateVideo(id, params);
	}

	async deleteVideo(id: string): Promise<void> {
		const blobIds = this.#stmts.deleteVideo(id);
		await Promise.all(blobIds.map((b) => this.#blob.delete(b)));
	}

	async listVideos(
		params?: StreamVideosListParams,
		liveInputId?: string
	): Promise<VideoRow[]> {
		if (liveInputId !== undefined) {
			validatePathSegment(liveInputId, "live input id");
		}
		const limit = resolveVideosListLimit(params);
		const { conditions, values } = buildTimeRangeConditions(params);
		if (liveInputId !== undefined) {
			conditions.unshift("live_input_id = ?");
			values.unshift(liveInputId);
		}
		const query = buildCreatedListQuery({
			table: "_mf_stream_videos",
			conditions,
			values,
			order: "DESC",
			limit,
		});
		return all(this.#db.exec<VideoRow>(query.sql, ...query.values));
	}

	async generateToken(
		id: string,
		options?: StreamSignedTokenOptions
	): Promise<string> {
		const row = get(this.#stmts.getVideo({ id }));
		if (row === undefined) {
			throw new NotFoundError(`Video not found: ${id}`);
		}
		return buildLocalSignedToken(id, options, this.timers.now() / 1000);
	}

	async generateCaption(
		videoId: string,
		language: string
	): Promise<CaptionRow> {
		const video = get(this.#stmts.getVideo({ id: videoId }));
		if (video === undefined) {
			throw new NotFoundError(`Video not found: ${videoId}`);
		}
		validateLanguageTag(language);

		const label =
			new Intl.DisplayNames(["en"], { type: "language" }).of(language) ??
			language;

		// Delete old blob if caption already exists
		const existing = get(
			this.#stmts.getCaption({ video_id: videoId, language })
		);
		if (existing?.blob_id !== undefined && existing.blob_id !== null) {
			await this.#blob.delete(existing.blob_id);
		}

		return this.#stmts.upsertCaption({
			video_id: videoId,
			language,
			generated: 1,
			label,
			status: "ready",
			blob_id: null,
		});
	}

	async uploadCaption(
		videoId: string,
		language: string,
		input: ReadableStream
	): Promise<CaptionRow> {
		const video = get(this.#stmts.getVideo({ id: videoId }));
		if (video === undefined) {
			throw new NotFoundError(`Video not found: ${videoId}`);
		}
		validateLanguageTag(language);

		const label =
			new Intl.DisplayNames(["en"], { type: "language" }).of(language) ??
			language;

		// Delete old blob if caption already exists
		const existing = get(
			this.#stmts.getCaption({ video_id: videoId, language })
		);
		if (existing?.blob_id !== undefined && existing.blob_id !== null) {
			await this.#blob.delete(existing.blob_id);
		}

		const blobId = await this.#blob.put(input);

		return this.#stmts.upsertCaption({
			video_id: videoId,
			language,
			generated: 0,
			label,
			status: "ready",
			blob_id: blobId,
		});
	}

	async listCaptions(
		videoId: string,
		language?: string
	): Promise<CaptionRow[]> {
		const video = get(this.#stmts.getVideo({ id: videoId }));
		if (video === undefined) {
			throw new NotFoundError(`Video not found: ${videoId}`);
		}

		if (language) {
			validateLanguageTag(language);
			const row = get(this.#stmts.getCaption({ video_id: videoId, language }));
			return row !== undefined ? [row] : [];
		}
		return all(this.#stmts.listCaptionsByVideo({ video_id: videoId }));
	}

	/**
	 * Gets the WebVTT file for a caption track.
	 *
	 * @param videoId The video the caption belongs to.
	 * @param language The BCP 47 language tag of the track.
	 * @returns The track's WebVTT file.
	 */
	async getCaptionFile(
		videoId: string,
		language: string
	): Promise<ReadableStream<Uint8Array>> {
		const video = get(this.#stmts.getVideo({ id: videoId }));
		if (video === undefined) {
			throw new NotFoundError(`Video not found: ${videoId}`);
		}
		validateLanguageTag(language);

		const caption = get(
			this.#stmts.getCaption({ video_id: videoId, language })
		);
		if (caption === undefined) {
			throw new NotFoundError(`Caption not found: ${videoId}/${language}`);
		}
		if (caption.blob_id === null) {
			return new Blob([LOCAL_GENERATED_CAPTION_VTT]).stream();
		}

		const stream = await this.#blob.get(caption.blob_id);
		if (stream === null) {
			throw new NotFoundError(`Caption not found: ${videoId}/${language}`);
		}
		return stream;
	}

	async deleteCaption(videoId: string, language: string): Promise<void> {
		validateLanguageTag(language);
		const deleted = get(
			this.#stmts.deleteCaption({ video_id: videoId, language })
		);
		if (deleted === undefined) {
			throw new NotFoundError(`Caption not found: ${videoId}/${language}`);
		}
		if (deleted.blob_id !== null) {
			await this.#blob.delete(deleted.blob_id);
		}
	}

	async createWatermarkFromUrl(
		url: string,
		params: StreamWatermarkCreateParams
	): Promise<WatermarkRow> {
		const response = await fetch(url);
		if (!response.ok || response.body === null) {
			throw new InvalidURLError(
				`Failed to fetch watermark from URL: ${response.status} ${response.statusText}`
			);
		}

		return this.createWatermarkFromBody(
			await response.arrayBuffer(),
			url,
			params
		);
	}

	async createWatermarkFromBody(
		buffer: ArrayBuffer,
		downloadedFrom: string | null,
		params: StreamWatermarkCreateParams
	): Promise<WatermarkRow> {
		const size = buffer.byteLength;
		const blobId = await this.#blob.put(new Blob([buffer]).stream());

		return this.#stmts.insertWatermark({
			id: crypto.randomUUID(),
			name: params.name ?? "",
			size,
			created: this.#now(),
			downloaded_from: downloadedFrom,
			opacity: params.opacity ?? 1.0,
			padding: params.padding ?? 0.05,
			scale: params.scale ?? 0.15,
			position: params.position ?? "upperRight",
			blob_id: blobId,
		});
	}

	async getWatermark(id: string): Promise<WatermarkRow> {
		const row = get(this.#stmts.getWatermark({ id }));
		if (row === undefined) {
			throw new NotFoundError(`Watermark not found: ${id}`);
		}
		return row;
	}

	async listWatermarks(): Promise<WatermarkRow[]> {
		return all(this.#stmts.listWatermarks({}));
	}

	async deleteWatermark(id: string): Promise<void> {
		const deleted = get(this.#stmts.deleteWatermark({ id }));
		if (deleted === undefined) {
			throw new NotFoundError(`Watermark not found: ${id}`);
		}
		if (deleted.blob_id !== null) {
			await this.#blob.delete(deleted.blob_id);
		}
	}

	async generateDownload(
		videoId: string,
		downloadType: StreamDownloadType = "default"
	): Promise<DownloadRow[]> {
		const video = get(this.#stmts.getVideo({ id: videoId }));
		if (video === undefined) {
			throw new NotFoundError(`Video not found: ${videoId}`);
		}

		this.#stmts.upsertDownload({
			video_id: videoId,
			download_type: downloadType,
			status: "ready",
			percent_complete: 100.0,
		});

		return all(this.#stmts.listDownloads({ video_id: videoId }));
	}

	async listDownloads(videoId: string): Promise<DownloadRow[]> {
		const video = get(this.#stmts.getVideo({ id: videoId }));
		if (video === undefined) {
			throw new NotFoundError(`Video not found: ${videoId}`);
		}
		return all(this.#stmts.listDownloads({ video_id: videoId }));
	}

	async deleteDownload(
		videoId: string,
		downloadType: StreamDownloadType = "default"
	): Promise<void> {
		const deleted = get(
			this.#stmts.deleteDownload({
				video_id: videoId,
				download_type: downloadType,
			})
		);
		if (deleted === undefined) {
			throw new NotFoundError(`Download not found: ${videoId}/${downloadType}`);
		}
	}

	async getVideoBlob(
		videoId: string
	): Promise<{ stream: ReadableStream<Uint8Array>; size: number } | null> {
		const row = get(this.#stmts.getVideo({ id: videoId }));
		if (row === undefined || row.blob_id === null) {
			return null;
		}
		const stream = await this.#blob.get(row.blob_id);
		if (stream === null) {
			return null;
		}
		return { stream, size: row.size };
	}

	// Live inputs

	async createLiveInput(
		params?: StreamLiveInputCreateParams
	): Promise<LiveInputRow> {
		return this.#liveInputs.createLiveInput(params);
	}

	async getLiveInput(id: string): Promise<LiveInputRow> {
		return this.#liveInputs.getLiveInput(id);
	}

	async updateLiveInput(
		id: string,
		params: StreamLiveInputUpdateParams
	): Promise<LiveInputRow> {
		return this.#liveInputs.updateLiveInput(id, params);
	}

	async deleteLiveInput(id: string): Promise<void> {
		this.#liveInputs.deleteLiveInput(id);
	}

	async rotateLiveInputKeys(id: string): Promise<LiveInputRow> {
		return this.#liveInputs.rotateLiveInputKeys(id);
	}

	async listLiveInputs(
		params?: StreamLiveInputsListParams & { includeCounts?: boolean }
	): Promise<{
		rows: LiveInputSummaryRow[];
		counts?: { total: number; range: number };
	}> {
		return this.#liveInputs.listLiveInputs(params);
	}

	async listLiveInputOutputs(
		liveInputId: string
	): Promise<LiveInputOutputRow[]> {
		return this.#liveInputs.listLiveInputOutputs(liveInputId);
	}

	async createLiveInputOutput(
		liveInputId: string,
		params: StreamLiveInputOutputCreateParams
	): Promise<LiveInputOutputRow> {
		return this.#liveInputs.createLiveInputOutput(liveInputId, params);
	}

	async updateLiveInputOutput(
		liveInputId: string,
		outputId: string,
		params: StreamLiveInputOutputUpdateParams
	): Promise<LiveInputOutputRow> {
		return this.#liveInputs.updateLiveInputOutput(
			liveInputId,
			outputId,
			params
		);
	}

	async deleteLiveInputOutput(
		liveInputId: string,
		outputId: string
	): Promise<void> {
		this.#liveInputs.deleteLiveInputOutput(liveInputId, outputId);
	}

	async listLiveInputVideos(
		liveInputId: string,
		params?: StreamVideosListParams
	): Promise<VideoRow[]> {
		return this.listVideos(params, liveInputId);
	}

	async fetch(req: Request) {
		if (this.env[SharedBindings.MAYBE_JSON_ENABLE_CONTROL_ENDPOINTS] === true) {
			const controlOp = (req.cf as MiniflareDurableObjectCf | undefined)
				?.miniflare?.controlOp;
			if (controlOp !== undefined) {
				const args = controlOp.args ?? [];
				switch (controlOp.name) {
					case "sqlQuery": {
						const [query, ...params] = args;
						if (typeof query !== "string" || !params.every(isTypedValue)) {
							return new Response("Invalid sqlQuery", { status: 400 });
						}
						return Response.json(all(this.#db.exec(query, ...params)));
					}
					case "enableFakeTimers":
						await this.timers.enableFakeTimers(args[0] as number);
						return Response.json(null);
					case "disableFakeTimers":
						await this.timers.disableFakeTimers();
						return Response.json(null);
					case "advanceFakeTime":
						await this.timers.advanceFakeTime(args[0] as number);
						return Response.json(null);
					case "waitForFakeTasks":
						await this.timers.waitForFakeTasks();
						return Response.json(null);
				}
			}
		}

		return new Response(null, { status: 404 });
	}
}
