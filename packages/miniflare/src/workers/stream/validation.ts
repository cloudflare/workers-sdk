import { z } from "miniflare:zod";
import { BadRequestError, InvalidURLError } from "./errors";
import type { LiveInputEditableColumns, VideoRow } from "./schemas";
import type {
	StreamLiveInputCreateParams,
	StreamLiveInputOutputCreateParams,
	StreamLiveInputOutputUpdateParams,
	StreamLiveInputRecordingSettings,
	StreamLiveInputsListParams,
	StreamLiveInputUpdateParams,
} from "./types";
import type { TypedValue } from "miniflare:shared";

export const IDEMPOTENCY_KEY_TTL_MS = 6 * 60 * 60 * 1000;
export const MAX_LIST_LIMIT = 1000;

export const MIN_DELETE_RECORDING_DAYS = 30;
export const MAX_DELETE_RECORDING_DAYS = 1096;
const MAX_RECORDING_TIMEOUT_SECONDS = 86_400;
const MAX_ALLOWED_ORIGINS = 50;
const MAX_ORIGIN_LENGTH = 128;
const MAX_CREATOR_BYTES = 64;
const MAX_IDEMPOTENCY_KEY_BYTES = 255;
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const ALLOWED_SRT_QUERY_PARAMS = new Set(["streamid", "passphrase"]);
const IVS_BASE_HOST = "global-contribute.live-video.net";

const COMP_TO_SQL: Record<StreamPaginationComparison, string> = {
	eq: "=",
	gt: ">",
	gte: ">=",
	lt: "<",
	lte: "<=",
};

const DEFAULT_RECORDING_SETTINGS: StreamLiveInputRecordingSettings = {
	mode: "off",
	timeoutSeconds: 0,
	requireSignedURLs: false,
	allowedOrigins: [],
	hideLiveViewerCount: false,
};

export const DEFAULT_LIVE_INPUT_COLUMNS: LiveInputEditableColumns = {
	enabled: 1,
	meta: "{}",
	default_creator: null,
	delete_recording_after_days: null,
	prefer_low_latency: 0,
	recording: JSON.stringify(DEFAULT_RECORDING_SETTINGS),
};

const encoder = new TextEncoder();

export function validatePathSegment(segment: string, name: string): void {
	if (!segment || segment === "." || segment === "..") {
		throw new BadRequestError(`invalid ${name}`);
	}
}

export function assertPlainObject(
	value: unknown,
	errorMessage: string
): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new BadRequestError(errorMessage);
	}
	return value as Record<string, unknown>;
}

export function parseOrBadRequest<T>(schema: z.ZodType<T>, input: unknown): T {
	const result = schema.safeParse(input);
	if (!result.success) {
		throw new BadRequestError(
			result.error.issues[0]?.message ?? "Invalid parameters"
		);
	}
	return result.data;
}

/**
 * Strips Stream-internal metadata keys (`cf-*` case-insensitive and `video`).
 */
export function stripInternalMetaKeys(
	meta: Record<string, string>
): Record<string, string> {
	const filtered: Record<string, string> = {};
	for (const [key, value] of Object.entries(meta)) {
		if (!key.toLowerCase().startsWith("cf-") && key !== "video") {
			filtered[key] = value;
		}
	}
	return filtered;
}

// --- Shared schemas ---

export const MetaSchema = z.record(
	z.string(),
	z.string({ error: "meta must be an object with string values" }),
	{ error: "meta must be an object with string values" }
);

export function creatorSchema(fieldName: string) {
	const message = `${fieldName} must be a string between 1 and ${MAX_CREATOR_BYTES} bytes`;
	return z
		.string({ error: message })
		.refine(
			(s) => s.length > 0 && encoder.encode(s).byteLength <= MAX_CREATOR_BYTES,
			{ error: message }
		);
}

const CreatorSchema = creatorSchema("creator");
const DefaultCreatorSchema = creatorSchema("defaultCreator");

const AllowedOriginSchema = z
	.string({ error: "allowedOrigins entries must be strings" })
	.max(MAX_ORIGIN_LENGTH, {
		error: `allowed origin is too long, must be at most ${MAX_ORIGIN_LENGTH} characters`,
	})
	.refine((o) => !o.includes("://"), {
		error: "allowed origin must not specify protocol",
	})
	.refine((o) => !o.includes("/"), {
		error: "allowed origin must not specify path",
	})
	.refine((o) => !o.includes("?"), {
		error: "allowed origin must not specify query",
	})
	.refine((o) => !/\*.*\*/.test(o), {
		error: "allowed origin must not specify multiple wildcards",
	});

export const AllowedOriginsSchema = z
	.array(AllowedOriginSchema, {
		error: "allowedOrigins must be an array",
	})
	.max(MAX_ALLOWED_ORIGINS, {
		error: `allowedOrigins must have at most ${MAX_ALLOWED_ORIGINS} origins`,
	});

// --- Video create & update validation ---

function truncateToMinute(ms: number): number {
	return Math.floor(ms / MS_PER_MINUTE) * MS_PER_MINUTE;
}

function validateScheduledDeletion(
	value: unknown,
	context: {
		nowMs: number;
		createdMs: number;
		readyToStreamAtMs: number | null;
		liveInputId: string | null;
	}
): string {
	const parsed = parseRfc3339Timestamp(value, "scheduledDeletion");
	const deletionMs = Date.parse(parsed.isoMs);

	if (context.liveInputId === null) {
		const earliestMs = truncateToMinute(
			context.createdMs + MIN_DELETE_RECORDING_DAYS * MS_PER_DAY
		);
		if (deletionMs < earliestMs) {
			throw new BadRequestError(
				`scheduled deletion date must be a minimum of ${MIN_DELETE_RECORDING_DAYS} days from creation`
			);
		}
		if (deletionMs < context.nowMs) {
			throw new BadRequestError(
				"scheduled deletion date cannot be in the past"
			);
		}
		const latestMs = truncateToMinute(
			context.createdMs + MAX_DELETE_RECORDING_DAYS * MS_PER_DAY
		);
		if (deletionMs > latestMs) {
			throw new BadRequestError(
				`scheduled deletion date must be a maximum of ${MAX_DELETE_RECORDING_DAYS} days from creation`
			);
		}
		return parsed.isoMs;
	}

	if (context.readyToStreamAtMs === null) {
		throw new BadRequestError(
			"scheduled deletion cannot be changed until recording is ready"
		);
	}
	const earliestMs = truncateToMinute(
		context.readyToStreamAtMs + MIN_DELETE_RECORDING_DAYS * MS_PER_DAY
	);
	if (deletionMs < earliestMs) {
		throw new BadRequestError(
			`scheduled deletion date must be at least ${MIN_DELETE_RECORDING_DAYS} days from recording completion`
		);
	}
	if (deletionMs < context.nowMs) {
		throw new BadRequestError("scheduled deletion date cannot be in the past");
	}
	return parsed.isoMs;
}

function validateThumbnailTimestampPct(value: unknown): number {
	if (
		typeof value !== "number" ||
		!Number.isFinite(value) ||
		value < 0 ||
		value > 1
	) {
		throw new BadRequestError(
			"thumbnailTimestampPct must be a number between 0.0 and 1.0"
		);
	}
	return value;
}

function validateMaxDurationSeconds(value: unknown): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
		throw new BadRequestError("maxDurationSeconds must be a positive integer");
	}
	return value;
}

export function parseVideoCreateParams(
	params: StreamUrlUploadParams,
	nowMs: number
): {
	creator: string | null;
	meta: string;
	allowed_origins: string;
	require_signed_urls: number;
	scheduled_deletion: string | null;
	thumbnail_timestamp_pct: number;
} {
	assertPlainObject(params, "Invalid upload parameters");
	const creator =
		params.creator !== undefined && params.creator !== null
			? parseOrBadRequest(CreatorSchema, params.creator)
			: null;
	const meta =
		params.meta !== undefined
			? stripInternalMetaKeys(parseOrBadRequest(MetaSchema, params.meta))
			: {};
	const allowedOrigins =
		params.allowedOrigins !== undefined
			? parseOrBadRequest(AllowedOriginsSchema, params.allowedOrigins)
			: [];
	if (
		params.requireSignedURLs !== undefined &&
		typeof params.requireSignedURLs !== "boolean"
	) {
		throw new BadRequestError("requireSignedURLs must be a boolean");
	}
	const scheduledDeletion =
		params.scheduledDeletion !== undefined && params.scheduledDeletion !== null
			? validateScheduledDeletion(params.scheduledDeletion, {
					nowMs,
					createdMs: nowMs,
					readyToStreamAtMs: nowMs,
					liveInputId: null,
				})
			: null;
	const thumbnailTimestampPct =
		params.thumbnailTimestampPct !== undefined
			? validateThumbnailTimestampPct(params.thumbnailTimestampPct)
			: 0;

	return {
		creator,
		meta: JSON.stringify(meta),
		allowed_origins: JSON.stringify(allowedOrigins),
		require_signed_urls: params.requireSignedURLs ? 1 : 0,
		scheduled_deletion: scheduledDeletion,
		thumbnail_timestamp_pct: thumbnailTimestampPct,
	};
}

export function parseVideoUpdateParams(
	params: StreamUpdateVideoParams,
	current: VideoRow,
	nowMs: number
): Pick<
	VideoRow,
	| "creator"
	| "meta"
	| "allowed_origins"
	| "require_signed_urls"
	| "scheduled_deletion"
	| "thumbnail_timestamp_pct"
	| "max_duration_seconds"
> {
	assertPlainObject(params, "Invalid update parameters");

	const creator =
		params.creator !== undefined && params.creator !== null
			? parseOrBadRequest(CreatorSchema, params.creator)
			: current.creator;

	const meta =
		params.meta !== undefined
			? JSON.stringify(
					stripInternalMetaKeys(parseOrBadRequest(MetaSchema, params.meta))
				)
			: current.meta;

	const allowed_origins =
		params.allowedOrigins !== undefined
			? JSON.stringify(
					parseOrBadRequest(AllowedOriginsSchema, params.allowedOrigins)
				)
			: current.allowed_origins;

	if (
		params.requireSignedURLs !== undefined &&
		typeof params.requireSignedURLs !== "boolean"
	) {
		throw new BadRequestError("requireSignedURLs must be a boolean");
	}
	const require_signed_urls =
		params.requireSignedURLs !== undefined
			? params.requireSignedURLs
				? 1
				: 0
			: current.require_signed_urls;

	let scheduled_deletion = current.scheduled_deletion;
	if (params.scheduledDeletion !== undefined) {
		scheduled_deletion =
			params.scheduledDeletion === null
				? null
				: validateScheduledDeletion(params.scheduledDeletion, {
						nowMs,
						createdMs: Date.parse(current.created),
						readyToStreamAtMs:
							current.ready_to_stream_at !== null
								? Date.parse(current.ready_to_stream_at)
								: null,
						liveInputId: current.live_input_id,
					});
	}

	let thumbnail_timestamp_pct = current.thumbnail_timestamp_pct;
	if (params.thumbnailTimestampPct !== undefined) {
		const pct = validateThumbnailTimestampPct(params.thumbnailTimestampPct);
		if (current.live_input_id === null) {
			thumbnail_timestamp_pct = pct;
		}
	}

	let max_duration_seconds = current.max_duration_seconds;
	if (params.maxDurationSeconds !== undefined) {
		const maxDur = validateMaxDurationSeconds(params.maxDurationSeconds);
		if (current.uploaded === null) {
			max_duration_seconds = maxDur;
		}
	}

	return {
		creator,
		meta,
		allowed_origins,
		require_signed_urls,
		scheduled_deletion,
		thumbnail_timestamp_pct,
		max_duration_seconds,
	};
}

// --- Live input & output validation ---

function intRangeSchema(field: string, min: number, max: number) {
	const error = `${field} must be an integer between ${min} and ${max}`;
	return z.number({ error }).int({ error }).min(min, { error }).max(max, {
		error,
	});
}

const DeleteRecordingAfterDaysSchema = intRangeSchema(
	"deleteRecordingAfterDays",
	MIN_DELETE_RECORDING_DAYS,
	MAX_DELETE_RECORDING_DAYS
);

const RecordingParamsSchema = z.object(
	{
		mode: z.enum(["automatic", "off"], {
			error: "Invalid recording mode",
		}),
		timeoutSeconds: intRangeSchema(
			"recording.timeoutSeconds",
			0,
			MAX_RECORDING_TIMEOUT_SECONDS
		)
			.optional()
			.default(0),
		requireSignedURLs: z
			.boolean({ error: "recording.requireSignedURLs must be a boolean" })
			.optional()
			.default(false),
		allowedOrigins: AllowedOriginsSchema.optional().default([]),
		hideLiveViewerCount: z
			.boolean({ error: "recording.hideLiveViewerCount must be a boolean" })
			.optional()
			.default(false),
	},
	{ error: "recording must be an object" }
);

export function parseIdempotencyKey(key: unknown): string | null {
	if (key === undefined || key === "") {
		return null;
	}
	if (typeof key !== "string") {
		throw new BadRequestError("invalid idempotencyKey");
	}
	for (let i = 0; i < key.length; i++) {
		const code = key.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f || code > 0xff) {
			throw new BadRequestError("invalid idempotencyKey");
		}
	}
	if (key.length > MAX_IDEMPOTENCY_KEY_BYTES) {
		throw new BadRequestError(
			`idempotencyKey must not exceed ${MAX_IDEMPOTENCY_KEY_BYTES} bytes`
		);
	}
	return key;
}

/**
 * Parses live input settings for create or update, returning only the fields
 * present in `params` already normalized into SQLite column values.
 */
export function parseLiveInputSettings(
	params: StreamLiveInputCreateParams | StreamLiveInputUpdateParams,
	mode: "create" | "update"
): Partial<LiveInputEditableColumns> {
	const changes: Partial<LiveInputEditableColumns> = {};

	if (params.meta !== undefined) {
		const parsedMeta = parseOrBadRequest(MetaSchema, params.meta);
		changes.meta = JSON.stringify(
			mode === "update" ? stripInternalMetaKeys(parsedMeta) : parsedMeta
		);
	}
	if (params.defaultCreator !== undefined) {
		changes.default_creator =
			params.defaultCreator === null
				? null
				: parseOrBadRequest(DefaultCreatorSchema, params.defaultCreator);
	}
	if (params.deleteRecordingAfterDays !== undefined) {
		changes.delete_recording_after_days =
			params.deleteRecordingAfterDays === null
				? null
				: parseOrBadRequest(
						DeleteRecordingAfterDaysSchema,
						params.deleteRecordingAfterDays
					);
	}
	if (params.preferLowLatency !== undefined) {
		if (typeof params.preferLowLatency !== "boolean") {
			throw new BadRequestError("preferLowLatency must be a boolean");
		}
		changes.prefer_low_latency = params.preferLowLatency ? 1 : 0;
	}
	if (params.enabled !== undefined) {
		if (typeof params.enabled !== "boolean") {
			throw new BadRequestError("enabled must be a boolean");
		}
		changes.enabled = params.enabled ? 1 : 0;
	}
	if (params.recording !== undefined) {
		assertPlainObject(params.recording, "recording must be an object");
		const parsed = parseOrBadRequest(RecordingParamsSchema, params.recording);
		const normalized: StreamLiveInputRecordingSettings =
			mode === "create" ? { ...parsed, hideLiveViewerCount: false } : parsed;
		changes.recording = JSON.stringify(normalized);
	}

	return changes;
}

/**
 * Validates and normalizes a live input output URL:
 * - Unparseable / empty URLs fail with `BadRequestError` (`10005`).
 * - Kick / AWS IVS URLs (`global-contribute.live-video.net`) get default
 *   `:443` port and `/app` path appended.
 * - Unsupported schemes or missing hostnames fail with `InvalidURLError` (`10010`).
 */
function validateAndNormalizeOutputUrl(url: unknown): string {
	if (typeof url !== "string" || url.length === 0) {
		throw new BadRequestError("Invalid URL to stream to");
	}
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new BadRequestError("Invalid URL to stream to");
	}

	let normalizedUrl = url;
	if (parsed.host.includes(IVS_BASE_HOST)) {
		if (parsed.port === "") {
			parsed.port = "443";
		}
		if (parsed.pathname === "") {
			parsed.pathname = "/app";
		}
		normalizedUrl = parsed.toString();
	}

	if (
		parsed.protocol !== "rtmp:" &&
		parsed.protocol !== "rtmps:" &&
		parsed.protocol !== "srt:"
	) {
		throw new InvalidURLError(
			`Output URL must use rtmp://, rtmps://, or srt:// protocol: ${url}`
		);
	}
	if (!parsed.hostname) {
		throw new InvalidURLError(`Output URL must include a hostname: ${url}`);
	}
	if (parsed.protocol === "srt:") {
		for (const key of parsed.searchParams.keys()) {
			if (!ALLOWED_SRT_QUERY_PARAMS.has(key)) {
				throw new BadRequestError(
					"invalid query parameters provided, valid values are: streamid,passphrase"
				);
			}
		}
	}
	return normalizedUrl;
}

export function parseLiveInputOutputCreate(
	params: StreamLiveInputOutputCreateParams
): { url: string; stream_key: string | null; enabled: number } {
	assertPlainObject(params, "Invalid create parameters");
	const url = validateAndNormalizeOutputUrl(params.url);
	if (params.streamKey !== undefined && typeof params.streamKey !== "string") {
		throw new BadRequestError("streamKey must be a string");
	}
	if (params.enabled !== undefined && typeof params.enabled !== "boolean") {
		throw new BadRequestError("enabled must be a boolean");
	}
	return {
		url,
		stream_key:
			params.streamKey !== undefined && params.streamKey !== ""
				? params.streamKey
				: null,
		enabled: (params.enabled ?? true) ? 1 : 0,
	};
}

export function parseLiveInputOutputUpdate(
	params: StreamLiveInputOutputUpdateParams
): { enabled: number } {
	assertPlainObject(params, "Invalid update parameters");
	if (params.enabled !== undefined && typeof params.enabled !== "boolean") {
		throw new BadRequestError("enabled must be a boolean");
	}
	return { enabled: (params.enabled ?? false) ? 1 : 0 };
}

// --- RFC3339 timestamps & pagination queries ---

const IsoDateTimeOffsetSchema = z.iso.datetime({ offset: true });

export function parseRfc3339Timestamp(
	value: unknown,
	field: string
): { isoMs: string; hasSubMs: boolean } {
	if (typeof value !== "string") {
		throw new BadRequestError(
			`Invalid ${field} timestamp: must be an RFC3339 string`
		);
	}
	if (
		/\.\d{10,}/.test(value) ||
		!IsoDateTimeOffsetSchema.safeParse(value).success
	) {
		throw new BadRequestError(
			`Invalid ${field} timestamp: ${value} is not valid RFC3339`
		);
	}
	const epochMs = Date.parse(value);
	const utcDate = new Date(epochMs);
	const utcYear = utcDate.getUTCFullYear();
	if (Number.isNaN(epochMs) || utcYear < 0 || utcYear > 9999) {
		throw new BadRequestError(
			`Invalid ${field} timestamp: ${value} is out of range`
		);
	}
	const subMsMatch = /\.\d{3}(\d+)/.exec(value);
	const hasSubMs = subMsMatch !== null && Number(subMsMatch[1]) > 0;
	return { isoMs: utcDate.toISOString(), hasSubMs };
}

const CANONICAL_UTC_MS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * Normalizes a stored RFC3339 timestamp to canonical UTC ISO format
 * (`YYYY-MM-DDTHH:mm:ss.sssZ`), or returns `null` if unparseable.
 */
export function tryNormalizeRfc3339(value: string): string | null {
	if (CANONICAL_UTC_MS_RE.test(value)) {
		return value;
	}
	try {
		return parseRfc3339Timestamp(value, "scheduledDeletion").isoMs;
	} catch {
		return null;
	}
}

function addTimeRangeCondition(
	conditions: string[],
	values: TypedValue[],
	timestamp: string,
	comp: StreamPaginationComparison,
	field: string
): void {
	const parsed = parseRfc3339Timestamp(timestamp, field);
	if (!parsed.hasSubMs) {
		conditions.push(`created ${COMP_TO_SQL[comp]} ?`);
		values.push(parsed.isoMs);
		return;
	}
	switch (comp) {
		case "eq":
			conditions.push("0 = 1");
			break;
		case "lt":
		case "lte":
			conditions.push("created <= ?");
			values.push(parsed.isoMs);
			break;
		case "gt":
		case "gte":
			conditions.push("created > ?");
			values.push(parsed.isoMs);
			break;
	}
}

export function buildTimeRangeConditions(bounds?: {
	before?: string;
	beforeComp?: StreamPaginationComparison;
	after?: string;
	afterComp?: StreamPaginationComparison;
}): { conditions: string[]; values: TypedValue[] } {
	const conditions: string[] = [];
	const values: TypedValue[] = [];

	const beforeComp = bounds?.beforeComp ?? "lt";
	const afterComp = bounds?.afterComp ?? "gte";

	if (
		bounds?.beforeComp !== undefined &&
		COMP_TO_SQL[bounds.beforeComp] === undefined
	) {
		throw new BadRequestError(
			`Invalid comparison operator: ${String(bounds.beforeComp)}`
		);
	}
	if (
		bounds?.afterComp !== undefined &&
		COMP_TO_SQL[bounds.afterComp] === undefined
	) {
		throw new BadRequestError(
			`Invalid comparison operator: ${String(bounds.afterComp)}`
		);
	}

	if (bounds?.before !== undefined && bounds.before !== "") {
		addTimeRangeCondition(
			conditions,
			values,
			bounds.before,
			beforeComp,
			"before"
		);
	}
	if (bounds?.after !== undefined && bounds.after !== "") {
		addTimeRangeCondition(conditions, values, bounds.after, afterComp, "after");
	}
	return { conditions, values };
}

function assertNonNegativeIntegerLimit(limit: unknown): number {
	if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 0) {
		throw new BadRequestError("limit must be a non-negative integer");
	}
	return limit;
}

export function resolveVideosListLimit(
	params?: StreamVideosListParams
): number {
	if (params?.limit === undefined) {
		return MAX_LIST_LIMIT;
	}
	const limit = assertNonNegativeIntegerLimit(params.limit);
	if (limit > MAX_LIST_LIMIT) {
		throw new BadRequestError(
			`results are limited to ${MAX_LIST_LIMIT} entries per request`
		);
	}
	return limit;
}

export function resolveLiveInputsListLimit(
	params?: StreamLiveInputsListParams
): number | undefined {
	if (params?.limit !== undefined) {
		const limit = assertNonNegativeIntegerLimit(params.limit);
		return Math.min(limit, MAX_LIST_LIMIT);
	}
	const hasPagination =
		params?.asc !== undefined ||
		(params?.before !== undefined && params.before !== "") ||
		(params?.after !== undefined && params.after !== "");
	return hasPagination ? MAX_LIST_LIMIT : undefined;
}

export function buildCreatedListQuery(options: {
	table: string;
	columns?: string;
	conditions: string[];
	values: TypedValue[];
	order: "ASC" | "DESC";
	limit?: number;
}): { sql: string; values: TypedValue[] } {
	const whereClause =
		options.conditions.length > 0
			? ` WHERE ${options.conditions.join(" AND ")}`
			: "";
	const limitClause = options.limit !== undefined ? " LIMIT ?" : "";
	const values =
		options.limit !== undefined
			? [...options.values, options.limit]
			: [...options.values];
	return {
		sql: `SELECT ${options.columns ?? "*"} FROM ${options.table}${whereClause} ORDER BY created ${options.order}${limitClause}`,
		values,
	};
}
