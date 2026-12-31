import type { ApiError } from "./client";

/**
 * Cloudflare API Gateway error codes returned for authentication and
 * authorization failures (invalid token, expired/revoked token, or missing
 * token permissions).
 *
 * - 9106: "Authentication failed" — token not recognized (invalid or malformed).
 * - 9109: "Unauthorized to access requested resource" — missing permission.
 * - 10000: "Authentication error" — token rejected (expired, revoked, or missing scope).
 */
const CLOUDFLARE_AUTH_ERROR_CODES = new Set([9106, 9109, 10000]);

const CLOUDFLARE_AUTH_ERROR_MESSAGES = new Set([
	"authentication error",
	"authentication failed",
	"unauthorized to access requested resource",
]);

export type ContainerApiErrorDetails = {
	/** Unwrapped error message from the API or Containers Coordinator response body. */
	message?: string;
	/** Cloudflare v4 API error code from `errors[0].code`, when present. */
	code?: number;
	/** Coordinator request ID from the response body, when present. */
	requestId?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function parseCoordinatorErrorPayload(
	raw: string
): { message: string; requestId?: string } | undefined {
	try {
		const parsed: unknown = JSON.parse(raw);
		if (
			isRecord(parsed) &&
			typeof parsed.error === "string" &&
			parsed.error.length > 0
		) {
			const requestId =
				typeof parsed.request_id === "string" && parsed.request_id.length > 0
					? parsed.request_id
					: undefined;
			return { message: parsed.error, requestId };
		}
	} catch {
		// Plain-text error messages (such as API Gateway auth errors) are not JSON.
	}
	return undefined;
}

function getRawErrorString(error: ApiError): string | undefined {
	const body: unknown = error.body;
	if (
		isRecord(body) &&
		typeof body.error === "string" &&
		body.error.length > 0
	) {
		return body.error;
	}
	const firstMessage = error.errors?.[0]?.message;
	if (typeof firstMessage === "string" && firstMessage.length > 0) {
		return firstMessage;
	}
	if (typeof body === "string" && body.length > 0) {
		return body;
	}
	return undefined;
}

/**
 * Extracts the unwrapped message, Cloudflare v4 error code, and Coordinator
 * request ID from a Containers API {@link ApiError}.
 *
 * Coordinator v4 error responses JSON-encode `{ error, request_id }` inside
 * `errors[0].message`, whereas Cloudflare API Gateway responses carry plain
 * strings in `errors[0].message` with gateway error codes such as `10000`.
 *
 * @param error - The Containers API error to inspect.
 * @returns Structured details extracted from the error response.
 */
export function extractContainerApiErrorDetails(
	error: ApiError
): ContainerApiErrorDetails {
	const code = error.errors?.[0]?.code;
	const body: unknown = error.body;
	const bodyRequestId =
		isRecord(body) &&
		typeof body.request_id === "string" &&
		body.request_id.length > 0
			? body.request_id
			: undefined;

	const rawError = getRawErrorString(error);
	if (rawError !== undefined) {
		const coordinatorPayload = parseCoordinatorErrorPayload(rawError);
		if (coordinatorPayload !== undefined) {
			return {
				message: coordinatorPayload.message,
				code,
				requestId: coordinatorPayload.requestId ?? bodyRequestId,
			};
		}
		return {
			message: rawError,
			code,
			requestId: bodyRequestId,
		};
	}

	return { code, requestId: bodyRequestId };
}

/**
 * Formats extracted {@link ContainerApiErrorDetails} into a concise diagnostic
 * suffix for user-facing error messages.
 *
 * @param details - Structured error details from {@link extractContainerApiErrorDetails}.
 * @returns A formatted message string, or `undefined` when no message was present.
 */
export function formatContainerApiErrorDetail(
	details: ContainerApiErrorDetails
): string | undefined {
	if (!details.message) {
		return undefined;
	}
	const parts = [details.message];
	if (details.requestId) {
		parts.push(`(request id: ${details.requestId})`);
	}
	if (details.code !== undefined) {
		parts.push(`[code: ${details.code}]`);
	}
	return parts.join(" ");
}

/**
 * Returns whether a Containers API {@link ApiError} represents an
 * authentication or API token permission error (from Cloudflare API Gateway),
 * as opposed to a Containers Coordinator application-level 403 rejection (such
 * as a missing account capability or cross-account image).
 *
 * @param error - The Containers API error to classify.
 * @returns `true` if the error is an authentication/authorization failure.
 */
export function isContainerApiAuthenticationError(error: ApiError): boolean {
	if (error.status === 401) {
		return true;
	}
	if (error.status !== 403) {
		return false;
	}
	if (error.errors && error.errors.length > 0) {
		return error.errors.some((entry) =>
			CLOUDFLARE_AUTH_ERROR_CODES.has(entry.code)
		);
	}
	const rawError = getRawErrorString(error);
	if (rawError !== undefined) {
		if (parseCoordinatorErrorPayload(rawError) !== undefined) {
			return false;
		}
		return CLOUDFLARE_AUTH_ERROR_MESSAGES.has(rawError.trim().toLowerCase());
	}
	return true;
}
