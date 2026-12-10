export const SharedHeaders = {
	LOG_LEVEL: "MF-Log-Level",
	LOG_ONCE: "MF-Log-Once",
	NAMESPACE: "MF-Namespace",
	// `NAMESPACE`, URI-encoded so it keeps leading and trailing spaces. It is
	// a separate header so `NAMESPACE` stays literal for other Miniflare
	// versions sharing the same storage.
	NAMESPACE_ENCODED: "MF-Namespace-Encoded",
} as const;

export const SharedBindings = {
	TEXT_NAMESPACE: "MINIFLARE_NAMESPACE",
	DURABLE_OBJECT_NAMESPACE_OBJECT: "MINIFLARE_OBJECT",
	MAYBE_SERVICE_BLOBS: "MINIFLARE_BLOBS",
	MAYBE_SERVICE_LOOPBACK: "MINIFLARE_LOOPBACK",
	MAYBE_JSON_ENABLE_CONTROL_ENDPOINTS: "MINIFLARE_ENABLE_CONTROL_ENDPOINTS",
} as const;

export enum LogLevel {
	NONE,
	ERROR,
	WARN,
	INFO,
	DEBUG,
	VERBOSE,
}
