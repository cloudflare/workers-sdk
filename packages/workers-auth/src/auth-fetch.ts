import { fetch } from "undici";
import { ErrorAuthServerUnreachable } from "./errors";
import type { OAuthFlowContext } from "./context";
import type { RequestInit, Response } from "undici";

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

/**
 * Send a request to an auth or temporary-account endpoint with a bounded
 * timeout, wrapping any transport/TLS/timeout failure in
 * {@link ErrorAuthServerUnreachable} with the original error preserved on
 * `cause`.
 */
export async function fetchAuthEndpoint(
	url: string,
	init: Omit<RequestInit, "signal">,
	options: FetchAuthEndpointOptions
): Promise<Response> {
	const timeoutMs = options.timeoutMs ?? AUTH_REQUEST_TIMEOUT_MS;
	try {
		return await fetch(url, {
			...init,
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (e) {
		if (options.logger && options.debugLabel) {
			options.logger.debug(options.debugLabel, e);
		}
		// `fetch` only rejects when no HTTP response arrived at all, so this is a
		// network failure rather than a verdict on the credentials.
		const detail = describeNetworkErrorCode(e, timeoutMs);
		const prefix =
			options.messagePrefix ?? "Could not reach the Cloudflare auth server";
		throw new ErrorAuthServerUnreachable(`${prefix} at ${url}${detail}.`, {
			cause: e,
			telemetryMessage: options.telemetryMessage,
		});
	}
}
