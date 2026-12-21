import { all, get } from "miniflare:shared";
import { IdempotencyKeyConflictError, NotFoundError } from "./errors";
import { getRequired, LIVE_INPUT_SUMMARY_COLUMNS } from "./schemas";
import {
	assertPlainObject,
	buildCreatedListQuery,
	buildTimeRangeConditions,
	DEFAULT_LIVE_INPUT_COLUMNS,
	IDEMPOTENCY_KEY_TTL_MS,
	parseIdempotencyKey,
	parseLiveInputOutputCreate,
	parseLiveInputOutputUpdate,
	parseLiveInputSettings,
	resolveLiveInputsListLimit,
	validatePathSegment,
} from "./validation";
import type {
	LiveInputIdempotencyKeyRow,
	LiveInputOutputRow,
	LiveInputRow,
	LiveInputSummaryRow,
} from "./schemas";
import type {
	StreamLiveInputCreateParams,
	StreamLiveInputOutputCreateParams,
	StreamLiveInputOutputUpdateParams,
	StreamLiveInputsListParams,
	StreamLiveInputUpdateParams,
} from "./types";
import type { Timers, TypedSql } from "miniflare:shared";

function generateKey(): string {
	return crypto.randomUUID().replaceAll("-", "");
}

export type LiveInputsListResult = {
	rows: LiveInputSummaryRow[];
	counts?: { range: number; total: number };
};

export class LiveInputStore {
	readonly #db: TypedSql;
	readonly #timers: Timers;
	readonly #stmts: ReturnType<typeof liveInputStmts>;

	constructor(db: TypedSql, timers: Timers) {
		this.#db = db;
		this.#timers = timers;
		this.#stmts = liveInputStmts(db, () => this.#now());
	}

	#now(): string {
		return new Date(this.#timers.now()).toISOString();
	}

	#requireLiveInput(id: string): LiveInputRow {
		validatePathSegment(id, "live input id");
		const row = get(this.#stmts.getLiveInput({ id }));
		if (row === undefined) {
			throw new NotFoundError(`Live input not found: ${id}`);
		}
		return row;
	}

	createLiveInput(params?: StreamLiveInputCreateParams): LiveInputRow {
		if (params !== undefined) {
			assertPlainObject(params, "Invalid create parameters");
		}
		const { idempotencyKey, ...settings } = params ?? {};
		const normalizedKey = parseIdempotencyKey(idempotencyKey);
		return this.#stmts.createLiveInput(
			normalizedKey,
			settings,
			this.#timers.now()
		);
	}

	getLiveInput(id: string): LiveInputRow {
		return this.#requireLiveInput(id);
	}

	updateLiveInput(
		id: string,
		params: StreamLiveInputUpdateParams
	): LiveInputRow {
		validatePathSegment(id, "live input id");
		return this.#stmts.updateLiveInput(id, params);
	}

	deleteLiveInput(id: string): void {
		validatePathSegment(id, "live input id");
		const deleted = get(this.#stmts.deleteLiveInput({ id }));
		if (deleted === undefined) {
			throw new NotFoundError(`Live input not found: ${id}`);
		}
	}

	rotateLiveInputKeys(id: string): LiveInputRow {
		validatePathSegment(id, "live input id");
		const keysRotatedAt = new Date(Math.floor(this.#timers.now() / 1000) * 1000)
			.toISOString()
			.replace(".000Z", "Z");
		const updated = get(
			this.#stmts.rotateLiveInputKeys({
				id,
				keys_rotated_at: keysRotatedAt,
				rtmps_stream_key: generateKey(),
				rtmps_playback_stream_key: generateKey(),
				srt_passphrase: generateKey(),
				srt_playback_passphrase: generateKey(),
				webrtc_publish_key: generateKey(),
			})
		);
		if (updated === undefined) {
			throw new NotFoundError(`Live input not found: ${id}`);
		}
		return updated;
	}

	listLiveInputs(params?: StreamLiveInputsListParams): LiveInputsListResult {
		const limit = resolveLiveInputsListLimit(params);
		// This matches the remote binding, before is < and after is >=
		const { conditions, values } = buildTimeRangeConditions({
			before: params?.before,
			after: params?.after,
		});
		const order = params?.asc ? "ASC" : "DESC";
		const query = buildCreatedListQuery({
			table: "_mf_stream_live_inputs",
			columns: LIVE_INPUT_SUMMARY_COLUMNS,
			conditions,
			values,
			order,
			limit,
		});
		const rows = all(
			this.#db.exec<LiveInputSummaryRow>(query.sql, ...query.values)
		);

		if (!params?.includeCounts) {
			return { rows };
		}

		const total = get(this.#stmts.countLiveInputs({}))?.count ?? 0;
		const countSql =
			"SELECT COUNT(*) AS count FROM _mf_stream_live_inputs WHERE " +
			conditions.join(" AND ");
		const range =
			conditions.length > 0
				? (get(this.#db.exec<{ count: number }>(countSql, ...values))?.count ??
					0)
				: total;
		return { rows, counts: { range, total } };
	}

	listLiveInputOutputs(liveInputId: string): LiveInputOutputRow[] {
		this.#requireLiveInput(liveInputId);
		return all(
			this.#stmts.listLiveInputOutputs({ live_input_id: liveInputId })
		);
	}

	createLiveInputOutput(
		liveInputId: string,
		params: StreamLiveInputOutputCreateParams
	): LiveInputOutputRow {
		this.#requireLiveInput(liveInputId);
		const parsed = parseLiveInputOutputCreate(params);
		return getRequired(
			this.#stmts.insertLiveInputOutput({
				id: crypto.randomUUID(),
				live_input_id: liveInputId,
				url: parsed.url,
				stream_key: parsed.stream_key,
				enabled: parsed.enabled,
				created: this.#now(),
			})
		);
	}

	updateLiveInputOutput(
		liveInputId: string,
		outputId: string,
		params: StreamLiveInputOutputUpdateParams
	): LiveInputOutputRow {
		validatePathSegment(liveInputId, "live input id");
		validatePathSegment(outputId, "outputId");
		this.#requireLiveInput(liveInputId);
		const { enabled } = parseLiveInputOutputUpdate(params);
		const updated = get(
			this.#stmts.updateLiveInputOutput({
				id: outputId,
				live_input_id: liveInputId,
				enabled,
			})
		);
		if (updated === undefined) {
			throw new NotFoundError(
				`Live input output not found: ${liveInputId}/${outputId}`
			);
		}
		return updated;
	}

	deleteLiveInputOutput(liveInputId: string, outputId: string): void {
		validatePathSegment(liveInputId, "live input id");
		validatePathSegment(outputId, "outputId");
		this.#requireLiveInput(liveInputId);
		const deleted = get(
			this.#stmts.deleteLiveInputOutput({
				id: outputId,
				live_input_id: liveInputId,
			})
		);
		if (deleted === undefined) {
			throw new NotFoundError(
				`Live input output not found: ${liveInputId}/${outputId}`
			);
		}
	}
}

function liveInputStmts(db: TypedSql, now: () => string) {
	const stmtGetLiveInput = db.stmt<Pick<LiveInputRow, "id">, LiveInputRow>(
		"SELECT * FROM _mf_stream_live_inputs WHERE id = :id"
	);

	const stmtGetIdempotencyKey = db.stmt<
		Pick<LiveInputIdempotencyKeyRow, "idempotency_key">,
		LiveInputIdempotencyKeyRow
	>(
		"SELECT * FROM _mf_stream_live_input_idempotency_keys WHERE idempotency_key = :idempotency_key"
	);

	const stmtPruneExpiredIdempotencyKeys = db.stmt<{ cutoff_ms: number }>(
		"DELETE FROM _mf_stream_live_input_idempotency_keys WHERE created_at_ms <= :cutoff_ms"
	);

	const stmtUpsertIdempotencyKey = db.stmt<LiveInputIdempotencyKeyRow>(
		`INSERT OR REPLACE INTO _mf_stream_live_input_idempotency_keys (
			idempotency_key, live_input_id, created_at_ms
		) VALUES (
			:idempotency_key, :live_input_id, :created_at_ms
		)`
	);

	const stmtInsertLiveInput = db.stmt<LiveInputRow, LiveInputRow>(
		`INSERT INTO _mf_stream_live_inputs (
			id, created, modified, enabled, keys_rotated_at, meta,
			default_creator, delete_recording_after_days, prefer_low_latency,
			recording, rtmps_stream_key, rtmps_playback_stream_key,
			srt_stream_id, srt_passphrase, srt_playback_stream_id,
			srt_playback_passphrase, webrtc_publish_key
		) VALUES (
			:id, :created, :modified, :enabled, :keys_rotated_at, :meta,
			:default_creator, :delete_recording_after_days, :prefer_low_latency,
			:recording, :rtmps_stream_key, :rtmps_playback_stream_key,
			:srt_stream_id, :srt_passphrase, :srt_playback_stream_id,
			:srt_playback_passphrase, :webrtc_publish_key
		) RETURNING *`
	);

	const stmtUpdateLiveInput = db.stmt<
		Pick<
			LiveInputRow,
			| "id"
			| "modified"
			| "enabled"
			| "meta"
			| "default_creator"
			| "delete_recording_after_days"
			| "prefer_low_latency"
			| "recording"
		>,
		LiveInputRow
	>(
		`UPDATE _mf_stream_live_inputs SET
			modified = :modified,
			enabled = :enabled,
			meta = :meta,
			default_creator = :default_creator,
			delete_recording_after_days = :delete_recording_after_days,
			prefer_low_latency = :prefer_low_latency,
			recording = :recording
		WHERE id = :id
		RETURNING *`
	);

	const stmtRotateLiveInputKeys = db.stmt<
		Pick<
			LiveInputRow,
			| "id"
			| "keys_rotated_at"
			| "rtmps_stream_key"
			| "rtmps_playback_stream_key"
			| "srt_passphrase"
			| "srt_playback_passphrase"
			| "webrtc_publish_key"
		>,
		LiveInputRow
	>(
		`UPDATE _mf_stream_live_inputs SET
			keys_rotated_at = :keys_rotated_at,
			rtmps_stream_key = :rtmps_stream_key,
			rtmps_playback_stream_key = :rtmps_playback_stream_key,
			srt_passphrase = :srt_passphrase,
			srt_playback_passphrase = :srt_playback_passphrase,
			webrtc_publish_key = :webrtc_publish_key
		WHERE id = :id
		RETURNING *`
	);

	const stmtDeleteLiveInput = db.stmt<
		Pick<LiveInputRow, "id">,
		Pick<LiveInputRow, "id">
	>("DELETE FROM _mf_stream_live_inputs WHERE id = :id RETURNING id");

	const stmtCountLiveInputs = db.stmt<Record<string, never>, { count: number }>(
		"SELECT COUNT(*) AS count FROM _mf_stream_live_inputs"
	);

	const stmtListLiveInputOutputs = db.stmt<
		Pick<LiveInputOutputRow, "live_input_id">,
		LiveInputOutputRow
	>(
		"SELECT * FROM _mf_stream_live_input_outputs WHERE live_input_id = :live_input_id ORDER BY created ASC"
	);

	const stmtInsertLiveInputOutput = db.stmt<
		LiveInputOutputRow,
		LiveInputOutputRow
	>(
		`INSERT INTO _mf_stream_live_input_outputs (
			id, live_input_id, url, stream_key, enabled, created
		) VALUES (
			:id, :live_input_id, :url, :stream_key, :enabled, :created
		) RETURNING *`
	);

	const stmtUpdateLiveInputOutput = db.stmt<
		Pick<LiveInputOutputRow, "id" | "live_input_id" | "enabled">,
		LiveInputOutputRow
	>(
		`UPDATE _mf_stream_live_input_outputs
		SET enabled = :enabled
		WHERE id = :id AND live_input_id = :live_input_id
		RETURNING *`
	);

	const stmtDeleteLiveInputOutput = db.stmt<
		Pick<LiveInputOutputRow, "id" | "live_input_id">,
		Pick<LiveInputOutputRow, "id">
	>(
		"DELETE FROM _mf_stream_live_input_outputs WHERE id = :id AND live_input_id = :live_input_id RETURNING id"
	);

	const createLiveInput = db.txn(
		(
			idempotencyKey: string | null,
			settings: Omit<StreamLiveInputCreateParams, "idempotencyKey">,
			nowMs: number
		): LiveInputRow => {
			stmtPruneExpiredIdempotencyKeys({
				cutoff_ms: nowMs - IDEMPOTENCY_KEY_TTL_MS,
			});

			if (idempotencyKey !== null) {
				const record = get(
					stmtGetIdempotencyKey({ idempotency_key: idempotencyKey })
				);
				if (record !== undefined) {
					const existing = get(stmtGetLiveInput({ id: record.live_input_id }));
					if (existing === undefined) {
						throw new IdempotencyKeyConflictError();
					}
					return existing;
				}
			}

			const columns = {
				...DEFAULT_LIVE_INPUT_COLUMNS,
				...parseLiveInputSettings(settings, "create"),
			};
			const id = crypto.randomUUID();
			const nowIso = new Date(nowMs).toISOString();
			const created = getRequired(
				stmtInsertLiveInput({
					id,
					created: nowIso,
					modified: nowIso,
					keys_rotated_at: null,
					...columns,
					rtmps_stream_key: generateKey(),
					rtmps_playback_stream_key: generateKey(),
					srt_stream_id: id,
					srt_passphrase: generateKey(),
					srt_playback_stream_id: `play${id}`,
					srt_playback_passphrase: generateKey(),
					webrtc_publish_key: generateKey(),
				})
			);

			if (idempotencyKey !== null) {
				stmtUpsertIdempotencyKey({
					idempotency_key: idempotencyKey,
					live_input_id: id,
					created_at_ms: nowMs,
				});
			}

			return created;
		}
	);

	const updateLiveInput = db.txn(
		(id: string, params: StreamLiveInputUpdateParams): LiveInputRow => {
			const current = get(stmtGetLiveInput({ id }));
			if (current === undefined) {
				throw new NotFoundError(`Live input not found: ${id}`);
			}

			assertPlainObject(params, "Invalid update parameters");
			const changes = parseLiveInputSettings(params, "update");
			return getRequired(
				stmtUpdateLiveInput({
					id,
					modified: now(),
					enabled: changes.enabled ?? current.enabled,
					meta: changes.meta ?? current.meta,
					default_creator:
						changes.default_creator !== undefined
							? changes.default_creator
							: current.default_creator,
					delete_recording_after_days:
						changes.delete_recording_after_days !== undefined
							? changes.delete_recording_after_days
							: current.delete_recording_after_days,
					prefer_low_latency:
						changes.prefer_low_latency ?? current.prefer_low_latency,
					recording: changes.recording ?? current.recording,
				})
			);
		}
	);

	return {
		getLiveInput: stmtGetLiveInput,
		createLiveInput,
		updateLiveInput,
		rotateLiveInputKeys: stmtRotateLiveInputKeys,
		deleteLiveInput: stmtDeleteLiveInput,
		countLiveInputs: stmtCountLiveInputs,
		listLiveInputOutputs: stmtListLiveInputOutputs,
		insertLiveInputOutput: stmtInsertLiveInputOutput,
		updateLiveInputOutput: stmtUpdateLiveInputOutput,
		deleteLiveInputOutput: stmtDeleteLiveInputOutput,
	};
}
