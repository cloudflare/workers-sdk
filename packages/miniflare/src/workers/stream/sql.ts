import { all, get } from "miniflare:shared";
import { NotFoundError } from "./errors";
import { parseVideoUpdateParams, tryNormalizeRfc3339 } from "./validation";
import type {
	CaptionRow,
	DownloadRow,
	VideoRow,
	WatermarkRow,
} from "./schemas";
import type { BlobId, TypedSql } from "miniflare:shared";

type InsertVideoParams = Pick<
	VideoRow,
	| "id"
	| "creator"
	| "meta"
	| "allowed_origins"
	| "require_signed_urls"
	| "scheduled_deletion"
	| "thumbnail_timestamp_pct"
	| "created"
	| "modified"
	| "uploaded"
	| "status_state"
	| "ready_to_stream"
	| "ready_to_stream_at"
	| "size"
	| "duration"
	| "input_width"
	| "input_height"
	| "clipped_from_id"
	| "blob_id"
>;

type UpsertCaptionParams = Pick<
	CaptionRow,
	"video_id" | "language" | "generated" | "label" | "status" | "blob_id"
>;

type InsertWatermarkParams = Pick<
	WatermarkRow,
	| "id"
	| "name"
	| "size"
	| "created"
	| "downloaded_from"
	| "opacity"
	| "padding"
	| "scale"
	| "position"
	| "blob_id"
>;

/**
 * Prepares SQLite statements and transactions for `StreamObject`.
 *
 * @param db The typed SQL wrapper around Durable Object storage.
 * @param now Returns the current ISO timestamp (respecting fake timers).
 */
export const CANONICAL_UTC_GLOB = "????-??-??T??:??:??.???Z";
export const UNEXPIRED_VIDEO_SQL = `(scheduled_deletion IS NULL OR scheduled_deletion NOT GLOB '${CANONICAL_UTC_GLOB}' OR scheduled_deletion > :now)`;

export function createStreamStatements(
	db: TypedSql,
	now: () => string,
	nowMs: () => number
) {
	// Videos

	const stmtGetVideo = db.stmt<{ id: string; now: string }, VideoRow>(
		`SELECT * FROM _mf_stream_videos WHERE id = :id AND ${UNEXPIRED_VIDEO_SQL}`
	);

	const stmtInsertVideo = db.stmt<InsertVideoParams, VideoRow>(
		`INSERT INTO _mf_stream_videos (
		id, creator, meta, allowed_origins, require_signed_urls,
		scheduled_deletion, thumbnail_timestamp_pct, created, modified,
		uploaded, status_state, ready_to_stream, ready_to_stream_at, size, duration,
		input_width, input_height, clipped_from_id, blob_id
	) VALUES (
		:id, :creator, :meta, :allowed_origins, :require_signed_urls,
		:scheduled_deletion, :thumbnail_timestamp_pct, :created, :modified,
		:uploaded, :status_state, :ready_to_stream, :ready_to_stream_at, :size, :duration,
		:input_width, :input_height, :clipped_from_id, :blob_id
	) RETURNING *`
	);

	const stmtUpdateVideo = db.stmt<
		Pick<
			VideoRow,
			| "id"
			| "modified"
			| "creator"
			| "meta"
			| "allowed_origins"
			| "require_signed_urls"
			| "scheduled_deletion"
			| "thumbnail_timestamp_pct"
			| "max_duration_seconds"
		>,
		VideoRow
	>(`UPDATE _mf_stream_videos SET
		modified = :modified,
		creator = :creator,
		meta = :meta,
		allowed_origins = :allowed_origins,
		require_signed_urls = :require_signed_urls,
		scheduled_deletion = :scheduled_deletion,
		thumbnail_timestamp_pct = :thumbnail_timestamp_pct,
		max_duration_seconds = :max_duration_seconds
	WHERE id = :id RETURNING *`);

	const stmtGetVideoCaptionBlobs = db.stmt<
		Pick<VideoRow, "id">,
		Pick<CaptionRow, "blob_id">
	>("SELECT blob_id FROM _mf_stream_captions WHERE video_id = :id");

	const stmtDeleteVideoDownloads = db.stmt<Pick<VideoRow, "id">>(
		"DELETE FROM _mf_stream_downloads WHERE video_id = :id"
	);

	const stmtDeleteVideo = db.stmt<
		{ id: string; now: string },
		Pick<VideoRow, "blob_id">
	>(
		`DELETE FROM _mf_stream_videos WHERE id = :id AND ${UNEXPIRED_VIDEO_SQL} RETURNING blob_id`
	);

	const stmtGetExpiredVideos = db.stmt<
		{ now: string },
		Pick<VideoRow, "id" | "blob_id">
	>(
		`SELECT id, blob_id FROM _mf_stream_videos WHERE scheduled_deletion IS NOT NULL AND scheduled_deletion GLOB '${CANONICAL_UTC_GLOB}' AND scheduled_deletion <= :now`
	);

	const stmtGetNonCanonicalScheduledDeletions = db.stmt<
		Record<string, never>,
		{ id: string; scheduled_deletion: string }
	>(
		`SELECT id, scheduled_deletion FROM _mf_stream_videos WHERE scheduled_deletion IS NOT NULL AND scheduled_deletion NOT GLOB '${CANONICAL_UTC_GLOB}'`
	);

	const stmtSetScheduledDeletion = db.stmt<{
		id: string;
		scheduled_deletion: string;
	}>(
		"UPDATE _mf_stream_videos SET scheduled_deletion = :scheduled_deletion WHERE id = :id"
	);

	const stmtDeleteVideoById = db.stmt<Pick<VideoRow, "id">>(
		"DELETE FROM _mf_stream_videos WHERE id = :id"
	);

	// Captions

	const stmtGetCaption = db.stmt<
		Pick<CaptionRow, "video_id" | "language">,
		CaptionRow
	>(
		"SELECT * FROM _mf_stream_captions WHERE video_id = :video_id AND language = :language"
	);

	const stmtUpsertCaption = db.stmt<UpsertCaptionParams, CaptionRow>(
		`INSERT INTO _mf_stream_captions (video_id, language, generated, label, status, blob_id)
		VALUES (:video_id, :language, :generated, :label, :status, :blob_id)
		ON CONFLICT (video_id, language) DO UPDATE SET
			generated = excluded.generated,
			label = excluded.label,
			status = excluded.status,
			blob_id = excluded.blob_id
		RETURNING *`
	);

	const stmtListCaptionsByVideo = db.stmt<
		Pick<CaptionRow, "video_id">,
		CaptionRow
	>("SELECT * FROM _mf_stream_captions WHERE video_id = :video_id");

	const stmtDeleteCaption = db.stmt<
		Pick<CaptionRow, "video_id" | "language">,
		Pick<CaptionRow, "blob_id">
	>(
		"DELETE FROM _mf_stream_captions WHERE video_id = :video_id AND language = :language RETURNING blob_id"
	);

	// Watermarks

	const stmtGetWatermark = db.stmt<Pick<WatermarkRow, "id">, WatermarkRow>(
		"SELECT * FROM _mf_stream_watermarks WHERE id = :id"
	);

	const stmtInsertWatermark = db.stmt<InsertWatermarkParams, WatermarkRow>(
		`INSERT INTO _mf_stream_watermarks
		(id, name, size, height, width, created, downloaded_from, opacity, padding, scale, position, blob_id)
		VALUES (:id, :name, :size, 0, 0, :created, :downloaded_from, :opacity, :padding, :scale, :position, :blob_id)
		RETURNING *`
	);

	const stmtListWatermarks = db.stmt<Record<string, never>, WatermarkRow>(
		"SELECT * FROM _mf_stream_watermarks ORDER BY created DESC"
	);

	const stmtDeleteWatermark = db.stmt<
		Pick<WatermarkRow, "id">,
		Pick<WatermarkRow, "blob_id">
	>("DELETE FROM _mf_stream_watermarks WHERE id = :id RETURNING blob_id");

	// Downloads

	const stmtUpsertDownload = db.stmt<
		Pick<
			DownloadRow,
			"video_id" | "download_type" | "status" | "percent_complete"
		>
	>(`INSERT INTO _mf_stream_downloads (video_id, download_type, status, percent_complete)
		VALUES (:video_id, :download_type, :status, :percent_complete)
		ON CONFLICT (video_id, download_type) DO UPDATE SET
			status = excluded.status,
			percent_complete = excluded.percent_complete`);

	const stmtListDownloads = db.stmt<Pick<DownloadRow, "video_id">, DownloadRow>(
		"SELECT * FROM _mf_stream_downloads WHERE video_id = :video_id"
	);

	const stmtDeleteDownload = db.stmt<
		Pick<DownloadRow, "video_id" | "download_type">,
		Pick<DownloadRow, "video_id">
	>(
		"DELETE FROM _mf_stream_downloads WHERE video_id = :video_id AND download_type = :download_type RETURNING video_id"
	);

	// Helpers & transactions

	function insertVideo(params: InsertVideoParams): VideoRow {
		const row = get(stmtInsertVideo(params));
		if (row === undefined) {
			throw new NotFoundError(`Video not found: ${params.id}`);
		}
		return row;
	}

	function upsertCaption(params: UpsertCaptionParams): CaptionRow {
		const row = get(stmtUpsertCaption(params));
		if (row === undefined) {
			throw new NotFoundError(
				`Caption not found: ${params.video_id}/${params.language}`
			);
		}
		return row;
	}

	function insertWatermark(params: InsertWatermarkParams): WatermarkRow {
		const row = get(stmtInsertWatermark(params));
		if (row === undefined) {
			throw new NotFoundError(`Watermark not found: ${params.id}`);
		}
		return row;
	}

	const normalizeLegacyScheduledDeletions = db.txn((): void => {
		const rows = all(stmtGetNonCanonicalScheduledDeletions({}));
		for (const row of rows) {
			const normalized = tryNormalizeRfc3339(row.scheduled_deletion);
			if (normalized !== null) {
				stmtSetScheduledDeletion({
					id: row.id,
					scheduled_deletion: normalized,
				});
			}
		}
	});

	const purgeExpiredVideos = db.txn((): BlobId[] => {
		const expired = all(stmtGetExpiredVideos({ now: now() }));
		if (expired.length === 0) {
			return [];
		}
		const blobIds: BlobId[] = [];
		for (const row of expired) {
			const captionBlobs = all(stmtGetVideoCaptionBlobs({ id: row.id }))
				.map((r) => r.blob_id)
				.filter((b): b is BlobId => b !== null);
			blobIds.push(...captionBlobs);
			if (row.blob_id !== null) {
				blobIds.push(row.blob_id);
			}
			stmtDeleteVideoDownloads({ id: row.id });
			stmtDeleteVideoById({ id: row.id });
		}
		return blobIds;
	});

	const deleteVideo = db.txn((id: string): BlobId[] => {
		const nowIso = now();
		// Collect caption blob_ids before CASCADE deletes rows
		const captionBlobs = all(stmtGetVideoCaptionBlobs({ id }))
			.map((r) => r.blob_id)
			.filter((b): b is BlobId => b !== null);

		const videoRow = get(stmtDeleteVideo({ id, now: nowIso }));
		if (videoRow === undefined) {
			throw new NotFoundError(`Video not found: ${id}`);
		}

		stmtDeleteVideoDownloads({ id });

		const blobIds = captionBlobs;
		if (videoRow.blob_id !== null) {
			blobIds.push(videoRow.blob_id);
		}
		return blobIds;
	});

	const updateVideo = db.txn(
		(id: string, params: StreamUpdateVideoParams): VideoRow => {
			const currentNowMs = nowMs();
			const currentNowIso = new Date(currentNowMs).toISOString();
			const current = get(stmtGetVideo({ id, now: currentNowIso }));
			if (current === undefined) {
				throw new NotFoundError(`Video not found: ${id}`);
			}

			const updatedFields = parseVideoUpdateParams(
				params,
				current,
				currentNowMs
			);
			const updated = get(
				stmtUpdateVideo({
					id,
					modified: currentNowIso,
					...updatedFields,
				})
			);
			if (updated === undefined) {
				throw new NotFoundError(`Video not found: ${id}`);
			}
			return updated;
		}
	);

	return {
		getVideo: stmtGetVideo,
		insertVideo,
		updateVideo,
		deleteVideo,
		purgeExpiredVideos,
		normalizeLegacyScheduledDeletions,
		getCaption: stmtGetCaption,
		upsertCaption,
		listCaptionsByVideo: stmtListCaptionsByVideo,
		deleteCaption: stmtDeleteCaption,
		getWatermark: stmtGetWatermark,
		insertWatermark,
		listWatermarks: stmtListWatermarks,
		deleteWatermark: stmtDeleteWatermark,
		upsertDownload: stmtUpsertDownload,
		listDownloads: stmtListDownloads,
		deleteDownload: stmtDeleteDownload,
	};
}
