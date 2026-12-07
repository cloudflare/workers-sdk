import { fetch, Response } from "undici";
import { ErrorAuthServerUnreachable } from "./errors";
import type { OAuthFlowContext } from "./context";
import type { RequestInit } from "undici";

/**
 * How long to wait for OAuth and temporary-account requests before giving up.
 * They normally answer in well under a second, but a stalled proxy tunnel can
 * otherwise leave the request hanging for many minutes with no output.
 */
export const AUTH_REQUEST_TIMEOUT_MS = 30_000;

/**
 * How long to wait for `POST /oauth2/revoke` during logout before clearing
 * local credentials anyway.
 */
export const REVOKE_REQUEST_TIMEOUT_MS = 10_000;

const MAX_CAUSE_DEPTH = 10;

function readErrorCode(error: unknown): string | undefined {
	if (
		error !== null &&
		typeof error === "object" &&
		"code" in error &&
		typeof error.code === "string" &&
		error.code.length > 0
	) {
		return error.code;
	}
	return undefined;
}

function findErrorCode(error: unknown): string | undefined {
	const seen = new Set<unknown>();
	function visit(current: unknown, depth: number): string | undefined {
		if (
			current === undefined ||
			current === null ||
			seen.has(current) ||
			depth >= MAX_CAUSE_DEPTH
		) {
			return undefined;
		}
		seen.add(current);
		const code = readErrorCode(current);
		if (code) {
			return code;
		}
		if (current instanceof AggregateError) {
			for (const entry of current.errors) {
				const nested = visit(entry, depth + 1);
				if (nested) {
					return nested;
				}
			}
		}
		if (current instanceof Error && "cause" in current) {
			return visit(current.cause, depth + 1);
		}
		return undefined;
	}
	return visit(error, 0);
}

function describeErrorPart(error: unknown): string {
	if (error instanceof AggregateError && error.errors.length > 0) {
		return [...new Set(error.errors.map(describeErrorPart))]
			.filter(Boolean)
			.join(", ");
	}
	if (error instanceof Error) {
		const code = readErrorCode(error);
		if (!error.message) {
			return code ?? "";
		}
		if (code && !error.message.includes(code)) {
			return `${error.message}, ${code}`;
		}
		return error.message;
	}
	return typeof error === "string" ? error : "";
}

/**
 * Format a compact parenthetical suffix describing why a `fetch()` rejected
 * (timeout duration or underlying Node/undici error code).
 */
export function describeNetworkErrorCode(
	error: unknown,
	timeoutMs: number
): string {
	if (error instanceof Error && error.name === "TimeoutError") {
		return ` (timed out after ${timeoutMs / 1000} seconds)`;
	}
	const code = findErrorCode(error);
	return code ? ` (${code})` : "";
}

/**
 * Format a parenthetical suffix with the underlying cause message and code for
 * places like `logout()` that catch and warn instead of rethrowing.
 */
export function describeNetworkErrorDetail(
	error: unknown,
	timeoutMs: number
): string {
	if (error instanceof Error && error.name === "TimeoutError") {
		return ` (timed out after ${timeoutMs / 1000} seconds)`;
	}
	const seen = new Set<unknown>();
	let current: unknown = error;
	let depth = 0;
	let fallback = "";
	while (
		current !== undefined &&
		current !== null &&
		!seen.has(current) &&
		depth < MAX_CAUSE_DEPTH
	) {
		seen.add(current);
		const isFetchWrapper =
			current instanceof TypeError &&
			current.message === "fetch failed" &&
			current.cause !== undefined;
		if (!isFetchWrapper) {
			const part = describeErrorPart(current);
			if (part) {
				if (depth > 0 || !(current instanceof Error) || !current.cause) {
					return ` (${part})`;
				}
				fallback = part;
			}
		}
		current = current instanceof Error ? current.cause : undefined;
		depth++;
	}
	return fallback ? ` (${fallback})` : "";
}

export interface FetchAuthEndpointOptions {
	timeoutMs?: number;
	logger?: Pick<OAuthFlowContext["logger"], "debug">;
	debugLabel?: string;
	messagePrefix?: string;
	telemetryMessage: string;
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

async function readArrayBufferWithSignal(
	response: Response,
	signal: AbortSignal
): Promise<ArrayBuffer> {
	if (signal.aborted) {
		throw signal.reason;
	}
	const bodyPromise = response.arrayBuffer();
	// Prevent an unhandled rejection if `signal` wins the race and undici
	// rejects `bodyPromise` on the next tick while tearing down the stream.
	bodyPromise.catch(() => {});

	let onAbort: (() => void) | undefined;
	const abortPromise = new Promise<never>((_, reject) => {
		onAbort = () => {
			void response.body?.cancel().catch(() => {});
			reject(signal.reason);
		};
		signal.addEventListener("abort", onAbort, { once: true });
	});
	try {
		return await Promise.race([bodyPromise, abortPromise]);
	} finally {
		if (onAbort) {
			signal.removeEventListener("abort", onAbort);
		}
	}
}

/**
 * Send a request to an auth or temporary-account endpoint with a bounded
 * timeout, buffering the small response body inside the same transport
 * wrapper so both pre-header and mid-body network/TLS/timeout failures surface
 * as {@link ErrorAuthServerUnreachable} with the original error on `cause`.
 */
export async function fetchAuthEndpoint(
	url: string,
	init: Omit<RequestInit, "signal">,
	options: FetchAuthEndpointOptions
): Promise<Response> {
	const timeoutMs = options.timeoutMs ?? AUTH_REQUEST_TIMEOUT_MS;
	const signal = AbortSignal.timeout(timeoutMs);
	try {
		const response = await fetch(url, {
			...init,
			signal,
		});
		if (NULL_BODY_STATUSES.has(response.status)) {
			return new Response(null, {
				headers: response.headers,
				status: response.status,
				statusText: response.statusText,
			});
		}
		const body = await readArrayBufferWithSignal(response, signal);
		return new Response(body, {
			headers: response.headers,
			status: response.status,
			statusText: response.statusText,
		});
	} catch (e) {
		if (options.logger && options.debugLabel) {
			options.logger.debug(options.debugLabel, e);
		}
		// Any rejection here came from transport/TLS/timeout or a broken response
		// stream rather than a valid HTTP verdict on the credentials.
		const detail = describeNetworkErrorCode(e, timeoutMs);
		const prefix =
			options.messagePrefix ?? "Could not reach the Cloudflare auth server";
		throw new ErrorAuthServerUnreachable(`${prefix} at ${url}${detail}.`, {
			cause: e,
			telemetryMessage: options.telemetryMessage,
		});
	}
}
