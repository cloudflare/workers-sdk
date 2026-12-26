import { describe, it } from "vitest";
import {
	extractContainerApiErrorDetails,
	formatContainerApiErrorDetail,
	isContainerApiAuthenticationError,
} from "../src/api-error";
import { ApiError } from "../src/client";

function makeApiError({
	status,
	body,
	errors,
	message = "Forbidden",
}: {
	status: number;
	body?: unknown;
	errors?: Array<{ code: number; message: string }>;
	message?: string;
}): ApiError {
	return new ApiError(
		{ method: "POST", url: "/image-preparations" },
		{
			url: "https://api.cloudflare.com/client/v4/accounts/acct/containers/image-preparations",
			ok: false,
			status,
			statusText: message,
			body,
			errors,
		},
		message
	);
}

describe("container API error helpers", () => {
	describe("extractContainerApiErrorDetails", () => {
		it("unwraps Coordinator JSON-encoded error payloads from v4 responses", ({
			expect,
		}) => {
			const encoded = JSON.stringify({
				error: "account is not enabled for container image preparation",
			});
			const error = makeApiError({
				status: 403,
				body: { error: encoded },
				errors: [{ code: 1000, message: encoded }],
			});

			const details = extractContainerApiErrorDetails(error);
			expect(details).toEqual({
				message: "account is not enabled for container image preparation",
				code: 1000,
				requestId: undefined,
			});
			expect(formatContainerApiErrorDetail(details)).toBe(
				"account is not enabled for container image preparation [code: 1000]"
			);
		});

		it("extracts request_id from Coordinator JSON-encoded 500 payloads", ({
			expect,
		}) => {
			const encoded = JSON.stringify({
				error: "can't prepare container images for this account at this time",
				request_id: "req-abc-123",
			});
			const error = makeApiError({
				status: 500,
				body: { error: encoded },
				errors: [{ code: 1000, message: encoded }],
				message: "Internal Server Error",
			});

			const details = extractContainerApiErrorDetails(error);
			expect(details).toEqual({
				message: "can't prepare container images for this account at this time",
				code: 1000,
				requestId: "req-abc-123",
			});
			expect(formatContainerApiErrorDetail(details)).toBe(
				"can't prepare container images for this account at this time (request id: req-abc-123) [code: 1000]"
			);
		});

		it("extracts plain-text Cloudflare API Gateway auth error messages and codes", ({
			expect,
		}) => {
			const error = makeApiError({
				status: 403,
				body: { error: "Authentication error" },
				errors: [{ code: 10000, message: "Authentication error" }],
			});

			const details = extractContainerApiErrorDetails(error);
			expect(details).toEqual({
				message: "Authentication error",
				code: 10000,
				requestId: undefined,
			});
			expect(formatContainerApiErrorDetail(details)).toBe(
				"Authentication error [code: 10000]"
			);
		});

		it("returns undefined formatted detail when body has no error message", ({
			expect,
		}) => {
			const error = makeApiError({ status: 403, body: {} });
			const details = extractContainerApiErrorDetails(error);
			expect(details).toEqual({
				code: undefined,
				requestId: undefined,
			});
			expect(formatContainerApiErrorDetail(details)).toBeUndefined();
		});
	});

	describe("isContainerApiAuthenticationError", () => {
		it.for([
			{ status: 401, code: 9106, message: "Authentication failed" },
			{ status: 403, code: 10000, message: "Authentication error" },
			{
				status: 403,
				code: 9109,
				message: "Unauthorized to access requested resource",
			},
		])(
			"returns true for API Gateway auth failure (status=$status, code=$code)",
			({ status, code, message }, { expect }) => {
				const error = makeApiError({
					status,
					body: { error: message },
					errors: [{ code, message }],
				});

				expect(isContainerApiAuthenticationError(error)).toBe(true);
			}
		);

		it.for([
			"account is not enabled for container image preparation",
			"new_runtime_enabled is not enabled for this account",
			"only the image owner can prepare a container image",
			"architecture arm64 requires account capability ARM64",
		])(
			"returns false for Coordinator 403 rejection: %s",
			(coordinatorMessage, { expect }) => {
				const encoded = JSON.stringify({ error: coordinatorMessage });
				const error = makeApiError({
					status: 403,
					body: { error: encoded },
					errors: [{ code: 1000, message: encoded }],
				});

				expect(isContainerApiAuthenticationError(error)).toBe(false);
			}
		);

		it("returns false for non-v4 Coordinator 403 with specific error body", ({
			expect,
		}) => {
			const error = makeApiError({
				status: 403,
				body: {
					error: "account is not enabled for container image preparation",
				},
			});

			expect(isContainerApiAuthenticationError(error)).toBe(false);
		});

		it("returns true for bare 403 with no error payload", ({ expect }) => {
			const error = makeApiError({ status: 403 });
			expect(isContainerApiAuthenticationError(error)).toBe(true);
		});

		it("returns false for 400 and 500 errors", ({ expect }) => {
			expect(
				isContainerApiAuthenticationError(
					makeApiError({ status: 400, body: { error: "bad request" } })
				)
			).toBe(false);
			expect(
				isContainerApiAuthenticationError(
					makeApiError({ status: 500, body: { error: "internal error" } })
				)
			).toBe(false);
		});
	});
});
