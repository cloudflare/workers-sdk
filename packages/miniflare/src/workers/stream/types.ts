import type {
	StreamError,
	StreamVideo,
	StreamVideosListParams,
	StreamBinding as WorkersStreamBinding,
} from "@cloudflare/workers-types/experimental";

// TODO(soon): Remove this file once `@cloudflare/workers-types` includes the
// live input types from workerd's `types/defines/stream.d.ts`.
// Exported as a regular module so both the Worker implementation, Miniflare's
// Node `getStreamBinding()` API, and tests share one canonical contract.

export interface StreamBinding extends WorkersStreamBinding {
	/**
	 * Returns a handle scoped to a single live input for per-input operations.
	 * @param id The unique identifier for the live input.
	 * @returns A handle for per-input operations.
	 */
	liveInput(id: string): StreamLiveInputHandle;

	liveInputs: StreamLiveInputs;
}

export interface StreamLiveInputs {
	/**
	 * Creates a live input.
	 * @param params Optional settings for the live input.
	 * @returns The created live input, including its ingest credentials.
	 * @throws {BadRequestError} if the parameters are invalid
	 * @throws {TooManyLiveInputsError} if the account's live input limit is reached
	 * @throws {StreamError} if reusing a non-expired `idempotencyKey` whose live input was deleted (HTTP 409, code `10077`)
	 * @throws {InternalError} if an unexpected error occurs
	 */
	create(params?: StreamLiveInputCreateParams): Promise<StreamLiveInput>;
	/**
	 * Lists the live inputs in the account, newest first by default.
	 * @param params Pagination parameters with `includeCounts: true`.
	 * @returns The page of live input summaries along with `range` and `total` counts.
	 * @throws {BadRequestError} if the parameters are invalid
	 * @throws {InternalError} if an unexpected error occurs
	 */
	list(
		params: StreamLiveInputsListParams & { includeCounts: true }
	): Promise<StreamLiveInputsListWithCountsResponse>;
	/**
	 * Lists the live inputs in the account, newest first by default.
	 * @param params Optional pagination parameters.
	 * @returns The list of live input summaries.
	 * @throws {BadRequestError} if the parameters are invalid
	 * @throws {InternalError} if an unexpected error occurs
	 */
	list(
		params?: StreamLiveInputsListParams & { includeCounts?: false }
	): Promise<StreamLiveInputSummary[]>;
	/**
	 * Lists the live inputs in the account, newest first by default.
	 * @param params Optional pagination parameters.
	 * @returns The list of live input summaries, or an object with `liveInputs`, `range`, and `total` when `includeCounts` is `true`.
	 * @throws {BadRequestError} if the parameters are invalid
	 * @throws {InternalError} if an unexpected error occurs
	 */
	list(
		params?: StreamLiveInputsListParams
	): Promise<StreamLiveInputSummary[] | StreamLiveInputsListWithCountsResponse>;
}

/**
 * Handle for operations scoped to a single Stream live input.
 */
export interface StreamLiveInputHandle {
	/**
	 * The unique identifier for the live input.
	 */
	id: string;
	/**
	 * Gets a live input's full details, including ingest credentials and
	 * connection status.
	 * @returns The live input details.
	 * @throws {NotFoundError} if the live input is not found
	 * @throws {BadRequestError} if the live input ID is invalid
	 * @throws {InternalError} if an unexpected error occurs
	 */
	details(): Promise<StreamLiveInput>;
	/**
	 * Updates a live input.
	 * @param params The fields to update.
	 * @returns The updated live input details.
	 * @throws {NotFoundError} if the live input is not found
	 * @throws {BadRequestError} if the parameters are invalid
	 * @throws {ForbiddenError} if enabling a live input that Cloudflare disabled
	 * @throws {InternalError} if an unexpected error occurs
	 */
	update(params: StreamLiveInputUpdateParams): Promise<StreamLiveInput>;
	/**
	 * Deletes a live input. Videos recorded from it are not deleted.
	 * @returns A promise that resolves when deletion completes.
	 * @throws {NotFoundError} if the live input is not found
	 * @throws {BadRequestError} if the live input ID is invalid
	 * @throws {InternalError} if an unexpected error occurs
	 */
	delete(): Promise<void>;
	/**
	 * Replaces the live input's RTMPS stream keys, SRT passphrases and WebRTC
	 * publish URL. New connections with old credentials fail immediately, and
	 * active broadcasts using stale credentials are disconnected shortly after
	 * rotation.
	 * @returns The live input details with the new credentials.
	 * @throws {NotFoundError} if the live input is not found
	 * @throws {BadRequestError} if the live input ID is invalid
	 * @throws {InternalError} if an unexpected error occurs
	 */
	rotateKeys(): Promise<StreamLiveInput>;

	outputs: StreamLiveInputOutputs;
	videos: StreamLiveInputVideos;
}

export interface StreamLiveInput {
	/**
	 * The unique identifier for the live input.
	 */
	id: string;
	/**
	 * The date and time the live input was created.
	 */
	created: string;
	/**
	 * The date and time the live input was last modified.
	 */
	modified: string;
	/**
	 * Indicates whether the live input accepts connections. Disabling a live
	 * input rejects new broadcasts and terminates active broadcasts.
	 */
	enabled: boolean;
	/**
	 * The date and time the ingest credentials were last rotated, or `null` if
	 * they have never been rotated.
	 */
	keysRotatedAt: string | null;
	/**
	 * A user modifiable key-value store used to reference other systems of
	 * record for managing live inputs.
	 */
	meta: Record<string, string>;
	/**
	 * The creator assigned to videos recorded from this live input.
	 */
	defaultCreator: string | null;
	/**
	 * The number of days after which recordings are deleted, calculated from
	 * when a recording finishes, or `null` if they are kept indefinitely.
	 */
	deleteRecordingAfterDays: number | null;
	/**
	 * Indicates whether playback prefers low-latency HLS when the broadcast
	 * supports it.
	 */
	preferLowLatency: boolean;
	/**
	 * Settings for recording broadcasts to this live input.
	 */
	recording: StreamLiveInputRecordingSettings;
	/**
	 * Details for broadcasting to this live input over RTMPS.
	 */
	rtmps: StreamLiveInputRtmpEndpoint;
	/**
	 * Details for playing back the broadcast over RTMPS, if enabled.
	 */
	rtmpsPlayback: StreamLiveInputRtmpEndpoint | null;
	/**
	 * Details for broadcasting to this live input over SRT, if enabled.
	 */
	srt: StreamLiveInputSrtEndpoint | null;
	/**
	 * Details for playing back the broadcast over SRT, if enabled.
	 */
	srtPlayback: StreamLiveInputSrtEndpoint | null;
	/**
	 * The URL for broadcasting to this live input over WebRTC (WHIP), if enabled.
	 */
	webRTCPublishUrl: string | null;
	/**
	 * The URL for playing back the broadcast over WebRTC (WHEP), if enabled.
	 */
	webRTCPlaybackUrl: string | null;
	/**
	 * The HLS manifest URL for playing back the live input.
	 */
	hlsPlaybackUrl: string;
	/**
	 * The DASH manifest URL for playing back the live input.
	 */
	dashPlaybackUrl: string;
	/**
	 * The connection status of the live input, or `null` if it has never
	 * connected.
	 */
	status: StreamLiveInputStatus | null;
}

/**
 * The summary of a live input returned when listing live inputs.
 */
export type StreamLiveInputSummary = Pick<
	StreamLiveInput,
	| "id"
	| "created"
	| "modified"
	| "enabled"
	| "meta"
	| "deleteRecordingAfterDays"
>;

export type StreamLiveInputRtmpEndpoint = {
	/**
	 * The RTMPS URL to connect to.
	 */
	url: string;
	/**
	 * The stream key to use with the URL.
	 */
	streamKey: string;
};

export type StreamLiveInputSrtEndpoint = {
	/**
	 * The SRT URL to connect to.
	 */
	url: string;
	/**
	 * The SRT stream ID to use with the URL.
	 */
	streamId: string;
	/**
	 * The SRT passphrase to use with the URL.
	 */
	passphrase: string;
};

export type StreamLiveInputRecordingMode = "automatic" | "off";

export type StreamLiveInputRecordingSettings = {
	/**
	 * Whether broadcasts are recorded. With `automatic`, each broadcast is
	 * recorded as a video once it starts.
	 */
	mode: StreamLiveInputRecordingMode;
	/**
	 * The number of seconds to wait for a broadcast to reconnect before the
	 * recording ends. Must be an integer between `0` and `86400` (24 hours),
	 * where `0` uses the default. Forced to `0` when `preferLowLatency` is
	 * `true`.
	 */
	timeoutSeconds: number;
	/**
	 * Indicates whether recordings, and the live broadcast when played back by
	 * live input ID, require signed URLs.
	 */
	requireSignedURLs: boolean;
	/**
	 * The origins allowed to display recordings and the live broadcast. Empty
	 * arrays allow any origin.
	 */
	allowedOrigins: string[];
	/**
	 * Indicates whether the live viewer count is hidden.
	 */
	hideLiveViewerCount: boolean;
};

/**
 * Recording settings to apply to a live input. These replace the existing
 * recording settings: omitted fields are reset to their defaults.
 */
export type StreamLiveInputRecordingParams = {
	/**
	 * Whether broadcasts are recorded.
	 */
	mode: StreamLiveInputRecordingMode;
	/**
	 * The number of seconds to wait for a broadcast to reconnect before the
	 * recording ends. Must be an integer between `0` and `86400` (24 hours),
	 * where `0` uses the default. Forced to `0` when `preferLowLatency` is
	 * `true`.
	 * @default 0
	 */
	timeoutSeconds?: number;
	/**
	 * Indicates whether recordings, and the live broadcast when played back by
	 * live input ID, require signed URLs.
	 * @default false
	 */
	requireSignedURLs?: boolean;
	/**
	 * The origins allowed to display recordings and the live broadcast. At most
	 * 50 origins, each at most 128 characters, with no protocol, path, or query
	 * string and at most one `*` wildcard per origin. Empty arrays allow any
	 * origin.
	 * @default []
	 */
	allowedOrigins?: string[];
	/**
	 * Indicates whether the live viewer count is hidden.
	 * @default false
	 */
	hideLiveViewerCount?: boolean;
};

export type StreamLiveInputCreateParams = {
	/**
	 * Optional metadata for a live input.
	 */
	meta?: Record<string, string>;
	/**
	 * The creator assigned to videos recorded from this live input.
	 */
	defaultCreator?: string;
	/**
	 * Settings for recording broadcasts to this live input.
	 */
	recording?: StreamLiveInputRecordingParams;
	/**
	 * The number of days after which recordings are deleted, calculated from
	 * when a recording finishes. Must be an integer between `30` and `1096`.
	 */
	deleteRecordingAfterDays?: number;
	/**
	 * Indicates whether playback prefers low-latency HLS when the broadcast
	 * supports it.
	 * @default false
	 */
	preferLowLatency?: boolean;
	/**
	 * Indicates whether the live input accepts connections.
	 * @default true
	 */
	enabled?: boolean;
	/**
	 * An account-scoped unique key that makes creation idempotent. Retrying a
	 * create with the same key returns the live input the first request created.
	 * Must be Latin-1 without control characters and at most 255 bytes; an empty
	 * string is ignored. Keys expire after 6 hours. Reusing a non-expired key
	 * whose live input was deleted fails with HTTP 409 (`code: 10077`).
	 */
	idempotencyKey?: string;
};

export type StreamLiveInputUpdateParams = {
	/**
	 * Optional metadata for a live input.
	 */
	meta?: Record<string, string>;
	/**
	 * The creator assigned to videos recorded from this live input.
	 */
	defaultCreator?: string | null;
	/**
	 * Settings for recording broadcasts to this live input.
	 */
	recording?: StreamLiveInputRecordingParams;
	/**
	 * The number of days after which recordings are deleted, calculated from
	 * when a recording finishes. Must be an integer between `30` and `1096`.
	 * Changes only affect future recordings. Include `null` to keep recordings
	 * indefinitely.
	 */
	deleteRecordingAfterDays?: number | null;
	/**
	 * Indicates whether playback prefers low-latency HLS when the broadcast
	 * supports it.
	 */
	preferLowLatency?: boolean;
	/**
	 * Indicates whether the live input accepts connections. Setting this to
	 * `false` rejects new broadcasts and terminates active broadcasts.
	 */
	enabled?: boolean;
};

export type StreamLiveInputsListParams = {
	/**
	 * The maximum number of live inputs to return, up to `1000` (values above
	 * `1000` are clamped to `1000`). Defaults to `1000` when any pagination
	 * parameter (`asc`, `before`, `after`) is provided, or no limit otherwise.
	 */
	limit?: number;
	/**
	 * Lists live inputs in ascending order of creation when `true`.
	 * @default false
	 */
	asc?: boolean;
	/**
	 * Return live inputs created before this timestamp.
	 * (RFC3339/RFC3339Nano)
	 */
	before?: string;
	/**
	 * Return live inputs created after this timestamp.
	 * (RFC3339/RFC3339Nano)
	 */
	after?: string;
	/**
	 * Include the `range` and `total` live input counts in the response.
	 * @default false
	 */
	includeCounts?: boolean;
};

export type StreamLiveInputsListWithCountsResponse = {
	/**
	 * The list of live input summaries for the requested page.
	 */
	liveInputs: StreamLiveInputSummary[];
	/**
	 * The total number of live inputs matching the requested time range,
	 * before `limit` is applied.
	 */
	range: number;
	/**
	 * The total number of live inputs in the account.
	 */
	total: number;
};

export type StreamLiveInputState = "connected" | "connecting" | "disconnected";

export type StreamLiveInputStateReason =
	| "connected"
	| "reconnected"
	| "failed_to_connect"
	| "failed_to_reconnect"
	| "client_disconnect"
	| "ttl_exceeded"
	| "reconnecting"
	| "new_configuration_accepted";

export type StreamLiveInputIngestProtocol =
	| "rtmp"
	| "srt"
	| "webrtc"
	| "rtp"
	| "";

export type StreamLiveInputStatusEntry = {
	/**
	 * The connection state.
	 */
	state: StreamLiveInputState;
	/**
	 * Why the state was entered, if known.
	 */
	reason?: StreamLiveInputStateReason;
	/**
	 * The date and time the state was entered.
	 */
	statusEnteredAt: string;
	/**
	 * The protocol of the connection, or an empty string if unknown.
	 */
	ingestProtocol: StreamLiveInputIngestProtocol;
};

export type StreamLiveInputStatus = {
	/**
	 * The current connection state.
	 */
	current: StreamLiveInputStatusEntry & {
		/**
		 * The date and time the current state was last confirmed.
		 */
		statusLastSeen: string;
	};
	/**
	 * Previous connection states, oldest first.
	 */
	history: StreamLiveInputStatusEntry[];
};

export interface StreamLiveInputOutputs {
	/**
	 * Lists the outputs the live input forwards broadcasts to.
	 * @returns The list of outputs.
	 * @throws {NotFoundError} if the live input is not found
	 * @throws {BadRequestError} if the live input ID is invalid
	 * @throws {InternalError} if an unexpected error occurs
	 */
	list(): Promise<StreamLiveInputOutput[]>;
	/**
	 * Creates an output that forwards broadcasts to another RTMP(S) or SRT
	 * destination.
	 * @param params The output to create.
	 * @returns The created output.
	 * @throws {NotFoundError} if the live input is not found
	 * @throws {BadRequestError} if the parameters are invalid
	 * @throws {InvalidURLError} if the URL is invalid or not allowed
	 * @throws {TooManyLiveOutputsError} if the live input's output limit is reached
	 * @throws {InternalError} if an unexpected error occurs
	 */
	create(
		params: StreamLiveInputOutputCreateParams
	): Promise<StreamLiveInputOutput>;
	/**
	 * Updates an output.
	 * @param outputId The unique identifier of the output.
	 * @param params The fields to update.
	 * @returns The updated output.
	 * @throws {NotFoundError} if the live input or output is not found
	 * @throws {BadRequestError} if the parameters are invalid
	 * @throws {InternalError} if an unexpected error occurs
	 */
	update(
		outputId: string,
		params: StreamLiveInputOutputUpdateParams
	): Promise<StreamLiveInputOutput>;
	/**
	 * Deletes an output.
	 * @param outputId The unique identifier of the output.
	 * @returns A promise that resolves when deletion completes.
	 * @throws {NotFoundError} if the live input or output is not found
	 * @throws {BadRequestError} if the live input ID or output ID is invalid
	 * @throws {InternalError} if an unexpected error occurs
	 */
	delete(outputId: string): Promise<void>;
}

export type StreamLiveInputOutput = {
	/**
	 * The unique identifier for the output.
	 */
	id: string;
	/**
	 * The RTMP(S) or SRT URL broadcasts are forwarded to.
	 */
	url: string;
	/**
	 * The stream key used with the URL, if any.
	 */
	streamKey: string | null;
	/**
	 * Indicates whether broadcasts are forwarded to the output.
	 */
	enabled: boolean;
	/**
	 * The connection status of the output, or `null` if it has never
	 * connected.
	 */
	status: StreamLiveInputStatus | null;
};

export type StreamLiveInputOutputCreateParams = {
	/**
	 * The RTMP(S) or SRT URL to forward broadcasts to.
	 */
	url: string;
	/**
	 * The stream key to use with RTMP(S) outputs. For SRT outputs, omit
	 * `streamKey` and pass `streamid` and `passphrase` as query parameters in
	 * `url`.
	 */
	streamKey?: string;
	/**
	 * Indicates whether broadcasts are forwarded to the output.
	 * @default true
	 */
	enabled?: boolean;
};

export type StreamLiveInputOutputUpdateParams = {
	/**
	 * Indicates whether broadcasts are forwarded to the output.
	 */
	enabled: boolean;
};

export interface StreamLiveInputVideos {
	/**
	 * Lists the videos recorded from the live input.
	 * @param params Optional pagination parameters.
	 * @returns The list of videos.
	 * @throws {BadRequestError} if the parameters are invalid
	 * @throws {InternalError} if an unexpected error occurs
	 */
	list(params?: StreamVideosListParams): Promise<StreamVideo[]>;
}

export interface TooManyLiveInputsError extends StreamError {
	name: "TooManyLiveInputsError";
}

export interface TooManyLiveOutputsError extends StreamError {
	name: "TooManyLiveOutputsError";
}
