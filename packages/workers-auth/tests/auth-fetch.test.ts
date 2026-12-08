import { FatalError } from "@cloudflare/workers-utils";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, it, vi } from "vitest";
import {
	describeNetworkErrorCode,
	describeNetworkErrorDetail,
	fetchAuthEndpoint,
} from "../src/auth-fetch";
import { ErrorAuthServerUnreachable } from "../src/errors";

const msw = setupServer();

beforeAll(() => msw.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
	msw.resetHandlers();
	vi.useRealTimers();
	vi.restoreAllMocks();
});
afterAll(() => msw.close());

function useFakeTimeoutSignals() {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
		const controller = new AbortController();
		setTimeout(
			() =>
				controller.abort(
					new DOMException("The operation timed out.", "TimeoutError")
				),
			ms
		);
		return controller.signal;
	});
}

describe("fetchAuthEndpoint", () => {
	it("returns a BufferedResponse preserving status, headers, url, and text", async ({
		expect,
	}) => {
		msw.use(
			http.post("https://dash.cloudflare.com/oauth2/token", () =>
				HttpResponse.json(
					{ access_token: "tok" },
					{
						status: 200,
						statusText: "OK",
						headers: { "cf-ray": "ray-123" },
					}
				)
			)
		);

		const response = await fetchAuthEndpoint(
			"https://dash.cloudflare.com/oauth2/token",
			{ method: "POST" },
			{ telemetryMessage: "test token" }
		);

		expect(response.ok).toBe(true);
		expect(response.status).toBe(200);
		expect(response.headers.get("cf-ray")).toBe("ray-123");
		expect(response.url).toBe("https://dash.cloudflare.com/oauth2/token");
		expect(JSON.parse(response.text)).toEqual({ access_token: "tok" });
	});

	it("returns empty text for null-body statuses like 204", async ({
		expect,
	}) => {
		msw.use(
			http.post(
				"https://dash.cloudflare.com/oauth2/token",
				() => new HttpResponse(null, { status: 204 })
			)
		);

		const response = await fetchAuthEndpoint(
			"https://dash.cloudflare.com/oauth2/token",
			{ method: "POST" },
			{ telemetryMessage: "test 204" }
		);

		expect(response.ok).toBe(true);
		expect(response.status).toBe(204);
		expect(response.text).toBe("");
	});

	it("aborts a response whose body stalls past the request deadline", async ({
		expect,
	}) => {
		useFakeTimeoutSignals();
		const tokenUrl = "https://dash.cloudflare.com/oauth2/token";
		const bodyReadStarted = Promise.withResolvers<void>();
		const originalText = Response.prototype.text;
		const textSpy = vi
			.spyOn(Response.prototype, "text")
			.mockImplementation(function (this: Response) {
				if (this.url === tokenUrl) {
					bodyReadStarted.resolve();
				}
				return originalText.call(this);
			});
		msw.use(
			http.post(
				tokenUrl,
				() =>
					new HttpResponse(
						new ReadableStream({
							start(controller) {
								controller.enqueue(new TextEncoder().encode("{"));
								// Keep the stream open indefinitely so only AbortSignal.timeout fires.
							},
						}),
						{ headers: { "Content-Type": "application/json" } }
					)
			)
		);

		let settled = false;
		const pending = fetchAuthEndpoint(
			tokenUrl,
			{ method: "POST" },
			{ timeoutMs: 5_000, telemetryMessage: "test body timeout" }
		).finally(() => {
			settled = true;
		});
		const assertions = Promise.all([
			expect(pending).rejects.toBeInstanceOf(ErrorAuthServerUnreachable),
			expect(pending).rejects.toThrow(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (timed out after 5 seconds)."
			),
		]);
		await bodyReadStarted.promise;
		expect(textSpy).toHaveBeenCalled();
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(5_000);
		await assertions;
	});

	it("supports a custom error factory for non-OAuth endpoints", async ({
		expect,
	}) => {
		msw.use(
			http.post(
				"https://api.cloudflare.com/client/v4/provisioning/previews",
				() => HttpResponse.error()
			)
		);

		const error = await fetchAuthEndpoint(
			"https://api.cloudflare.com/client/v4/provisioning/previews",
			{ method: "POST" },
			{
				messagePrefix:
					"Could not reach the Cloudflare temporary account service",
				telemetryMessage: "deploy temporary account create unreachable",
				createError: (message, options) => new FatalError(message, options),
			}
		).catch((err: unknown) => err);

		expect(error).toBeInstanceOf(FatalError);
		expect(error).not.toBeInstanceOf(ErrorAuthServerUnreachable);
		expect((error as Error).cause).toBeInstanceOf(Error);
	});
});

describe("network error formatting helpers", () => {
	it("extracts nested TLS and dual-stack error codes and details", ({
		expect,
	}) => {
		const tlsError = new TypeError("fetch failed", {
			cause: Object.assign(
				new Error("unable to get local issuer certificate"),
				{ code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" }
			),
		});
		expect(describeNetworkErrorCode(tlsError, 30_000)).toBe(
			" (UNABLE_TO_GET_ISSUER_CERT_LOCALLY)"
		);
		expect(describeNetworkErrorDetail(tlsError, 10_000)).toBe(
			" (unable to get local issuer certificate, UNABLE_TO_GET_ISSUER_CERT_LOCALLY)"
		);

		const dualStackError = new TypeError("fetch failed", {
			cause: new AggregateError([
				Object.assign(new Error("connect ECONNREFUSED ::1:443"), {
					code: "ECONNREFUSED",
				}),
				Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), {
					code: "ECONNREFUSED",
				}),
			]),
		});
		expect(describeNetworkErrorCode(dualStackError, 30_000)).toBe(
			" (ECONNREFUSED)"
		);
		expect(describeNetworkErrorDetail(dualStackError, 10_000)).toBe(
			" (connect ECONNREFUSED ::1:443, connect ECONNREFUSED 127.0.0.1:443)"
		);
	});

	it("detects TimeoutError nested inside a transport wrapper", ({ expect }) => {
		const wrappedTimeout = new TypeError("terminated", {
			cause: new DOMException("The operation timed out.", "TimeoutError"),
		});
		expect(describeNetworkErrorCode(wrappedTimeout, 30_000)).toBe(
			" (timed out after 30 seconds)"
		);
		expect(describeNetworkErrorDetail(wrappedTimeout, 10_000)).toBe(
			" (timed out after 10 seconds)"
		);
	});

	it("handles cyclic AggregateError chains safely without stack overflow", ({
		expect,
	}) => {
		const cyclic = new AggregateError([]);
		cyclic.errors.push(
			cyclic,
			Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), {
				code: "ECONNREFUSED",
			})
		);
		const wrapped = new TypeError("fetch failed", { cause: cyclic });

		expect(describeNetworkErrorCode(wrapped, 30_000)).toBe(" (ECONNREFUSED)");
		expect(describeNetworkErrorDetail(wrapped, 10_000)).toBe(
			" (connect ECONNREFUSED 127.0.0.1:443)"
		);
	});
});
