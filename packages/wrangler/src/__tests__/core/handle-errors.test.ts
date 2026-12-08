import {
	AuthenticationError,
	ErrorAuthServerUnreachable,
} from "@cloudflare/workers-auth/wrangler";
import { APIError, ParseError, UserError } from "@cloudflare/workers-utils";
import { Cloudflare } from "cloudflare";
import { beforeEach, describe, it, vi } from "vitest";
import {
	getErrorType,
	handleError,
	isAuthenticationError,
} from "../../core/handle-errors";
import { mockConsoleMethods } from "../helpers/mock-console";

describe("getErrorType", () => {
	describe("DNS errors", () => {
		it("should return 'DNSError' for ENOTFOUND to api.cloudflare.com", ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("getaddrinfo ENOTFOUND api.cloudflare.com"),
				{
					code: "ENOTFOUND",
					hostname: "api.cloudflare.com",
					syscall: "getaddrinfo",
				}
			);

			expect(getErrorType(error)).toBe("DNSError");
		});

		it("should return 'DNSError' for ENOTFOUND to dash.cloudflare.com", ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("getaddrinfo ENOTFOUND dash.cloudflare.com"),
				{
					code: "ENOTFOUND",
					hostname: "dash.cloudflare.com",
				}
			);

			expect(getErrorType(error)).toBe("DNSError");
		});

		it("should return 'DNSError' for DNS errors in error cause", ({
			expect,
		}) => {
			const cause = Object.assign(
				new Error("getaddrinfo ENOTFOUND api.cloudflare.com"),
				{
					code: "ENOTFOUND",
					hostname: "api.cloudflare.com",
				}
			);
			const error = new Error("Request failed", { cause });

			expect(getErrorType(error)).toBe("DNSError");
		});

		it("should return 'DNSError' for nested causes such as ErrorAuthServerUnreachable", ({
			expect,
		}) => {
			const dnsCause = Object.assign(
				new Error("getaddrinfo ENOTFOUND dash.cloudflare.com"),
				{
					code: "ENOTFOUND",
					hostname: "dash.cloudflare.com",
				}
			);
			const error = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/device/auth (ENOTFOUND).",
				{
					cause: new TypeError("fetch failed", { cause: dnsCause }),
					telemetryMessage: false,
				}
			);

			expect(getErrorType(error)).toBe("DNSError");
		});

		it("should return 'DNSError' when ENOTFOUND is inside an AggregateError cause", ({
			expect,
		}) => {
			const dnsCause = Object.assign(
				new Error("getaddrinfo ENOTFOUND dash.cloudflare.com"),
				{
					code: "ENOTFOUND",
					hostname: "dash.cloudflare.com",
				}
			);
			const error = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (ENOTFOUND).",
				{
					cause: new TypeError("fetch failed", {
						cause: new AggregateError([dnsCause]),
					}),
					telemetryMessage: false,
				}
			);

			expect(getErrorType(error)).toBe("DNSError");
		});

		it("should NOT blame Cloudflare when a proxy hostname fails DNS lookup inside a Cloudflare wrapper", ({
			expect,
		}) => {
			const proxyDnsCause = Object.assign(
				new Error("getaddrinfo ENOTFOUND proxy.invalid"),
				{
					code: "ENOTFOUND",
					hostname: "proxy.invalid",
				}
			);
			const error = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/device/auth (ENOTFOUND).",
				{
					cause: new TypeError("fetch failed", { cause: proxyDnsCause }),
					telemetryMessage: false,
				}
			);

			expect(getErrorType(error)).not.toBe("DNSError");

			const proxyDnsWithoutHostnameProp = Object.assign(
				new Error("getaddrinfo ENOTFOUND proxy.invalid"),
				{ code: "ENOTFOUND" }
			);
			const errorWithoutHostnameProp = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/device/auth (ENOTFOUND).",
				{
					cause: new TypeError("fetch failed", {
						cause: proxyDnsWithoutHostnameProp,
					}),
					telemetryMessage: false,
				}
			);

			expect(getErrorType(errorWithoutHostnameProp)).not.toBe("DNSError");
		});

		it("should NOT return 'DNSError' for non-Cloudflare hostnames", ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("getaddrinfo ENOTFOUND example.com"),
				{
					code: "ENOTFOUND",
					hostname: "example.com",
				}
			);

			expect(getErrorType(error)).not.toBe("DNSError");
		});

		it("should NOT classify a composite UserError wrapping an AggregateError as 'DNSError'", ({
			expect,
		}) => {
			const dnsCause = Object.assign(
				new Error("getaddrinfo ENOTFOUND api.cloudflare.com"),
				{ code: "ENOTFOUND", hostname: "api.cloudflare.com" }
			);
			const error = new UserError(
				'Trigger configuration for "my-worker" was only partially updated. Successful trigger changes were not rolled back.',
				{
					cause: new AggregateError([
						new Error("Route zone not found"),
						new TypeError("fetch failed", { cause: dnsCause }),
					]),
					telemetryMessage: "triggers deploy partial failure",
				}
			);

			expect(getErrorType(error)).toBe("UserError");
		});

		it("should NOT classify a host-less ENOTFOUND inside a UserError with a dashboard help link as 'DNSError'", ({
			expect,
		}) => {
			const dnsCause = Object.assign(new Error("ENOTFOUND"), {
				code: "ENOTFOUND",
			});
			const error = new UserError(
				"Could not reach your webhook. Create tokens at https://dash.cloudflare.com/?to=/:account/r2/api-tokens.",
				{
					cause: dnsCause,
					telemetryMessage: "webhook unreachable",
				}
			);

			expect(getErrorType(error)).toBe("UserError");
		});
	});

	describe("Connection timeout errors", () => {
		it("should return 'ConnectionTimeout' for api.cloudflare.com timeouts", ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("Connect Timeout Error: https://api.cloudflare.com/endpoint"),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);

			expect(getErrorType(error)).toBe("ConnectionTimeout");
		});

		it("should return 'ConnectionTimeout' for dash.cloudflare.com timeouts", ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("Connect Timeout Error: https://dash.cloudflare.com/api"),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);

			expect(getErrorType(error)).toBe("ConnectionTimeout");
		});

		it("should return 'ConnectionTimeout' for timeout errors in error cause", ({
			expect,
		}) => {
			const cause = Object.assign(
				new Error("timeout connecting to api.cloudflare.com"),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);
			const error = new Error("Request failed", { cause });

			expect(getErrorType(error)).toBe("ConnectionTimeout");
		});

		it("should return 'ConnectionTimeout' when Cloudflare URL is in parent message", ({
			expect,
		}) => {
			const cause = Object.assign(new Error("connect timeout"), {
				code: "UND_ERR_CONNECT_TIMEOUT",
			});
			const error = new Error(
				"Failed to connect to https://api.cloudflare.com/client/v4/accounts",
				{ cause }
			);

			expect(getErrorType(error)).toBe("ConnectionTimeout");
		});

		it("should return 'ConnectionTimeout' for nested causes such as ErrorAuthServerUnreachable", ({
			expect,
		}) => {
			const timeoutCause = Object.assign(new Error("connect timeout"), {
				code: "UND_ERR_CONNECT_TIMEOUT",
			});
			const error = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/device/auth (UND_ERR_CONNECT_TIMEOUT).",
				{
					cause: new TypeError("fetch failed", { cause: timeoutCause }),
					telemetryMessage: false,
				}
			);

			expect(getErrorType(error)).toBe("ConnectionTimeout");
		});

		it("should return 'ConnectionTimeout' for AbortSignal.timeout TimeoutError inside ErrorAuthServerUnreachable or UserError", ({
			expect,
		}) => {
			const unreachable = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (timed out after 30 seconds).",
				{
					cause: new DOMException("The operation timed out.", "TimeoutError"),
					telemetryMessage: false,
				}
			);
			expect(getErrorType(unreachable)).toBe("ConnectionTimeout");

			const wrapped = new UserError(
				"Your auth token has expired and could not be refreshed because the Cloudflare auth server could not be reached.",
				{
					cause: unreachable,
					telemetryMessage: "user auth token refresh unreachable",
				}
			);
			expect(getErrorType(wrapped)).toBe("ConnectionTimeout");
		});

		it("should NOT blame Cloudflare when UND_ERR_CONNECT_TIMEOUT explicitly names a non-Cloudflare proxy URL", ({
			expect,
		}) => {
			const proxyTimeout = Object.assign(
				new Error("Connect Timeout Error: http://proxy.invalid:8080"),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);
			const error = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (UND_ERR_CONNECT_TIMEOUT).",
				{
					cause: new TypeError("fetch failed", { cause: proxyTimeout }),
					telemetryMessage: false,
				}
			);

			expect(getErrorType(error)).not.toBe("ConnectionTimeout");
		});

		it("should NOT blame Cloudflare when undici 7 UND_ERR_CONNECT_TIMEOUT names a non-Cloudflare proxy hostname without a scheme", ({
			expect,
		}) => {
			const proxyTimeout = Object.assign(
				new Error(
					"Connect Timeout Error (attempted address: proxy.invalid:8080, timeout: 10000ms)"
				),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);
			const error = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (UND_ERR_CONNECT_TIMEOUT).",
				{
					cause: new TypeError("fetch failed", { cause: proxyTimeout }),
					telemetryMessage: false,
				}
			);

			expect(getErrorType(error)).not.toBe("ConnectionTimeout");
		});

		it("should return 'ConnectionTimeout' when undici 7 UND_ERR_CONNECT_TIMEOUT lists raw IP addresses inside a Cloudflare wrapper", ({
			expect,
		}) => {
			const ipTimeout = Object.assign(
				new Error(
					"Connect Timeout Error (attempted addresses: 2606:4700::6810:84e5:443, 104.16.132.229:443, timeout: 10000ms)"
				),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);
			const error = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (UND_ERR_CONNECT_TIMEOUT).",
				{
					cause: new TypeError("fetch failed", { cause: ipTimeout }),
					telemetryMessage: false,
				}
			);

			expect(getErrorType(error)).toBe("ConnectionTimeout");
		});

		it("should NOT classify an indeterminate UND_ERR_CONNECT_TIMEOUT inside a UserError with a dashboard help link as 'ConnectionTimeout'", ({
			expect,
		}) => {
			const ipTimeout = Object.assign(
				new Error(
					"Connect Timeout Error (attempted address: 93.184.216.34:443, timeout: 10000ms)"
				),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);
			const error = new UserError(
				"Webhook timed out. Manage API tokens at https://dash.cloudflare.com/profile/api-tokens.",
				{
					cause: new TypeError("fetch failed", { cause: ipTimeout }),
					telemetryMessage: "webhook timeout",
				}
			);

			expect(getErrorType(error)).toBe("UserError");
		});

		it("should NOT return 'ConnectionTimeout' for non-Cloudflare URLs", ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("Connect Timeout Error: https://example.com/api"),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);

			expect(getErrorType(error)).not.toBe("ConnectionTimeout");
		});

		it("should NOT return 'ConnectionTimeout' for user's dev server timeouts", ({
			expect,
		}) => {
			const cause = Object.assign(
				new Error("timeout connecting to localhost:8787"),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);
			const error = new Error("Request failed", { cause });

			expect(getErrorType(error)).not.toBe("ConnectionTimeout");
		});

		it("should NOT classify an unrelated TimeoutError inside a UserError with a dashboard help link as 'ConnectionTimeout'", ({
			expect,
		}) => {
			const error = new UserError(
				"Webhook timed out. Manage API tokens at https://dash.cloudflare.com/?to=/:account/r2/api-tokens.",
				{
					cause: new DOMException(
						"The operation was aborted due to timeout",
						"TimeoutError"
					),
					telemetryMessage: "webhook timeout",
				}
			);

			expect(getErrorType(error)).toBe("UserError");
		});

		it("should NOT classify a composite UserError wrapping an AggregateError as 'ConnectionTimeout'", ({
			expect,
		}) => {
			const error = new UserError(
				'Trigger configuration for "my-worker" was only partially updated. Successful trigger changes were not rolled back.',
				{
					cause: new AggregateError([
						new Error("Route zone not found"),
						Object.assign(
							new Error("Connect Timeout Error: https://api.cloudflare.com/"),
							{ code: "UND_ERR_CONNECT_TIMEOUT" }
						),
					]),
					telemetryMessage: "triggers deploy partial failure",
				}
			);

			expect(getErrorType(error)).toBe("UserError");
		});

		it("should return 'ConnectionTimeout' when wrapped inside a remote-bindings ErrorEvent", ({
			expect,
		}) => {
			const unreachable = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (timed out after 30 seconds).",
				{
					cause: new DOMException(
						"The operation was aborted due to timeout",
						"TimeoutError"
					),
					telemetryMessage: false,
				}
			);
			const refreshError = new UserError(
				"Your auth token has expired and could not be refreshed.",
				{
					cause: unreachable,
					telemetryMessage: "user auth token refresh unreachable",
				}
			);
			const proxyError = new Error(
				"Failed to start the remote proxy session.",
				{
					cause: {
						type: "error",
						reason: "Error reloading remote server",
						cause: refreshError,
					},
				}
			);

			expect(getErrorType(proxyError)).toBe("ConnectionTimeout");
		});
	});

	describe("Permission errors", () => {
		it("should return 'PermissionError' for EPERM errors", ({ expect }) => {
			const error = Object.assign(
				new Error(
					"EPERM: operation not permitted, open '/Users/user/.wrangler/logs/wrangler.log'"
				),
				{
					code: "EPERM",
					errno: -1,
					syscall: "open",
					path: "/Users/user/.wrangler/logs/wrangler.log",
				}
			);

			expect(getErrorType(error)).toBe("PermissionError");
		});

		it("should return 'PermissionError' for EACCES errors", ({ expect }) => {
			const error = Object.assign(
				new Error(
					"EACCES: permission denied, open '/Users/user/Library/Preferences/.wrangler/config/default.toml'"
				),
				{
					code: "EACCES",
					errno: -13,
					syscall: "open",
					path: "/Users/user/Library/Preferences/.wrangler/config/default.toml",
				}
			);

			expect(getErrorType(error)).toBe("PermissionError");
		});

		it("should return 'PermissionError' for EPERM errors without path", ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("EPERM: operation not permitted, mkdir"),
				{
					code: "EPERM",
				}
			);

			expect(getErrorType(error)).toBe("PermissionError");
		});

		it("should return 'PermissionError' for EPERM errors in error cause", ({
			expect,
		}) => {
			const cause = Object.assign(
				new Error(
					"EPERM: operation not permitted, open '/var/logs/wrangler.log'"
				),
				{
					code: "EPERM",
					path: "/var/logs/wrangler.log",
				}
			);
			const error = new Error("Failed to write to log file", { cause });

			expect(getErrorType(error)).toBe("PermissionError");
		});

		it("should handle circular error causes safely in permission and file-not-found checks", ({
			expect,
		}) => {
			const err = new Error("cycle");
			(err as { cause?: unknown }).cause = err;
			expect(getErrorType(err)).toBe("Error");
		});

		it("should NOT return 'PermissionError' for non-EPERM/EACCES errors", ({
			expect,
		}) => {
			const error = Object.assign(new Error("ENOENT: file not found"), {
				code: "ENOENT",
			});

			expect(getErrorType(error)).not.toBe("PermissionError");
		});

		it("should NOT classify a composite UserError wrapping an AggregateError with EPERM as 'PermissionError'", ({
			expect,
		}) => {
			const eperm = Object.assign(new Error("EPERM: operation not permitted"), {
				code: "EPERM",
				path: "/tmp/locked",
			});
			const error = new UserError(
				'Trigger configuration for "my-worker" was only partially updated.',
				{
					cause: new AggregateError([new Error("Route failed"), eperm]),
					telemetryMessage: "triggers deploy partial failure",
				}
			);

			expect(getErrorType(error)).toBe("UserError");
		});
	});

	describe("File not found errors", () => {
		it("should return 'FileNotFoundError' for ENOENT errors with path", ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("ENOENT: no such file or directory, open 'wrangler.toml'"),
				{
					code: "ENOENT",
					errno: -2,
					syscall: "open",
					path: "wrangler.toml",
				}
			);

			expect(getErrorType(error)).toBe("FileNotFoundError");
		});

		it("should return 'FileNotFoundError' for ENOENT errors without path", ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("ENOENT: no such file or directory"),
				{
					code: "ENOENT",
				}
			);

			expect(getErrorType(error)).toBe("FileNotFoundError");
		});

		it("should return 'FileNotFoundError' for ENOENT errors in error cause", ({
			expect,
		}) => {
			const cause = Object.assign(
				new Error("ENOENT: no such file or directory, stat '.wrangler'"),
				{
					code: "ENOENT",
					path: ".wrangler",
				}
			);
			const error = new Error("Failed to read directory", { cause });

			expect(getErrorType(error)).toBe("FileNotFoundError");
		});

		it("should NOT classify a composite UserError wrapping an AggregateError with ENOENT as 'FileNotFoundError'", ({
			expect,
		}) => {
			const enoent = Object.assign(
				new Error("ENOENT: no such file or directory"),
				{
					code: "ENOENT",
					path: "missing.txt",
				}
			);
			const error = new UserError(
				'Trigger configuration for "my-worker" was only partially updated.',
				{
					cause: new AggregateError([new Error("Route failed"), enoent]),
					telemetryMessage: "triggers deploy partial failure",
				}
			);

			expect(getErrorType(error)).toBe("UserError");
		});
	});

	describe("Authentication errors", () => {
		it("preserves the UserError telemetry type for account lookup failures", ({
			expect,
		}) => {
			const error = new AuthenticationError(
				"Not logged in.",
				"no-credentials-non-interactive",
				"cfetch auth login required"
			);

			expect(getErrorType(error)).toBe("UserError");
		});

		it("should return 'AuthenticationError' for code 10000 (expired/revoked token)", ({
			expect,
		}) => {
			const error = new APIError({
				text: "A request to the Cloudflare API failed.",
				notes: [{ text: "Authentication error [code: 10000]" }],
				status: 400,
				telemetryMessage: false,
			});
			error.code = 10000;

			expect(getErrorType(error)).toBe("AuthenticationError");
		});

		it("should return 'AuthenticationError' for code 9106 (invalid token)", ({
			expect,
		}) => {
			const error = new APIError({
				text: "A request to the Cloudflare API failed.",
				notes: [{ text: "Authentication failed (status: 400) [code: 9106]" }],
				status: 400,
				telemetryMessage: false,
			});
			error.code = 9106;

			expect(getErrorType(error)).toBe("AuthenticationError");
		});

		it("should NOT return 'AuthenticationError' for other API errors", ({
			expect,
		}) => {
			const error = new APIError({
				text: "A request to the Cloudflare API failed.",
				notes: [{ text: "Some other error [code: 10063]" }],
				status: 400,
				telemetryMessage: false,
			});
			error.code = 10063;

			expect(getErrorType(error)).not.toBe("AuthenticationError");
		});
	});

	describe("Fallback behavior", () => {
		it("should return constructor name for unknown Error types", ({
			expect,
		}) => {
			const error = new TypeError("Something went wrong");

			expect(getErrorType(error)).toBe("TypeError");
		});

		it("should return undefined for non-Error values", ({ expect }) => {
			expect(getErrorType("string error")).toBe(undefined);
			expect(getErrorType(null)).toBe(undefined);
			expect(getErrorType(undefined)).toBe(undefined);
		});
	});
});

describe("isAuthenticationError", () => {
	it("should return true for APIError with code 10000", ({ expect }) => {
		const error = new APIError({
			text: "A request to the Cloudflare API failed.",
			notes: [{ text: "Authentication error [code: 10000]" }],
			status: 400,
			telemetryMessage: false,
		});
		error.code = 10000;

		expect(isAuthenticationError(error)).toBe(true);
	});

	it("should return true for APIError with code 9106", ({ expect }) => {
		const error = new APIError({
			text: "A request to the Cloudflare API failed.",
			notes: [{ text: "Authentication failed (status: 400) [code: 9106]" }],
			status: 400,
			telemetryMessage: false,
		});
		error.code = 9106;

		expect(isAuthenticationError(error)).toBe(true);
	});

	it("should return true for ParseError with code 10000", ({ expect }) => {
		const error = new ParseError({
			text: "Auth error",
			telemetryMessage: false,
		});
		(error as unknown as { code: number }).code = 10000;

		expect(isAuthenticationError(error)).toBe(true);
	});

	it("should return false for APIError with a non-auth code", ({ expect }) => {
		const error = new APIError({
			text: "A request to the Cloudflare API failed.",
			notes: [{ text: "Some other error [code: 10063]" }],
			status: 404,
			telemetryMessage: false,
		});
		error.code = 10063;

		expect(isAuthenticationError(error)).toBe(false);
	});

	it("should return false for APIError with no code", ({ expect }) => {
		const error = new APIError({
			text: "A request to the Cloudflare API failed.",
			notes: [],
			status: 500,
			telemetryMessage: false,
		});

		expect(isAuthenticationError(error)).toBe(false);
	});

	it("should return false for a plain Error", ({ expect }) => {
		const error = new Error("something went wrong");

		expect(isAuthenticationError(error)).toBe(false);
	});

	it("should return false for non-Error values", ({ expect }) => {
		expect(isAuthenticationError("string")).toBe(false);
		expect(isAuthenticationError(null)).toBe(false);
		expect(isAuthenticationError(undefined)).toBe(false);
		expect(isAuthenticationError(10000)).toBe(false);
	});
});

describe("handleError", () => {
	const std = mockConsoleMethods();

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("SSL/TLS certificate errors", () => {
		it("should log a warning for self-signed certificate errors", async ({
			expect,
		}) => {
			const error = new Error("self-signed certificate in certificate chain");

			await handleError(error, {}, []);

			expect(std.warn).toContain(
				"Wrangler detected that a corporate proxy or VPN might be enabled"
			);
			expect(std.warn).toContain("certificate mismatch");
			expect(std.warn).toContain("install the missing system roots");
		});

		it("should log a warning for unable to verify first certificate errors", async ({
			expect,
		}) => {
			const error = new Error("unable to verify the first certificate");

			await handleError(error, {}, []);

			expect(std.warn).toContain(
				"Wrangler detected that a corporate proxy or VPN might be enabled"
			);
		});

		it("should log a warning for unable to get local issuer certificate errors", async ({
			expect,
		}) => {
			const error = new Error("unable to get local issuer certificate");

			await handleError(error, {}, []);

			expect(std.warn).toContain(
				"Wrangler detected that a corporate proxy or VPN might be enabled"
			);
		});

		it("should log a warning when certificate error is in error cause", async ({
			expect,
		}) => {
			const cause = new Error("self-signed certificate in certificate chain");
			const error = new Error("fetch failed", { cause });

			await handleError(error, {}, []);

			expect(std.warn).toContain(
				"Wrangler detected that a corporate proxy or VPN might be enabled"
			);
		});

		it("should log a warning when certificate error is in a nested cause such as ErrorAuthServerUnreachable", async ({
			expect,
		}) => {
			const tlsCause = Object.assign(
				new Error("unable to get local issuer certificate"),
				{ code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" }
			);
			const error = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/device/auth (UNABLE_TO_GET_ISSUER_CERT_LOCALLY).",
				{
					cause: new TypeError("fetch failed", { cause: tlsCause }),
					telemetryMessage: false,
				}
			);

			await handleError(error, {}, []);

			expect(std.warn).toContain(
				"Wrangler detected that a corporate proxy or VPN might be enabled"
			);
			// Should not emit the generic fetch-failed warning on top of the cert warning.
			expect(std.warn).not.toContain(
				"A fetch request failed, likely due to a connectivity issue."
			);
		});

		it.for(["DEPTH_ZERO_SELF_SIGNED_CERT", "CERT_UNTRUSTED"])(
			"should log a warning for %s even when wrapped in UserError",
			async (code, { expect }) => {
				const tlsCause = Object.assign(new Error("certificate rejected"), {
					code,
				});
				const unreachable = new ErrorAuthServerUnreachable(
					`Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (${code}).`,
					{
						cause: new TypeError("fetch failed", { cause: tlsCause }),
						telemetryMessage: false,
					}
				);
				const error = new UserError(
					"Your auth token has expired and could not be refreshed.",
					{
						cause: unreachable,
						telemetryMessage: "user auth token refresh unreachable",
					}
				);

				await handleError(error, {}, []);

				expect(std.warn).toContain(
					"Wrangler detected that a corporate proxy or VPN might be enabled"
				);
			}
		);

		it("should NOT log a corporate proxy warning for DEPTH_ZERO_SELF_SIGNED_CERT on non-Cloudflare endpoints", async ({
			expect,
		}) => {
			const tlsCause = Object.assign(new Error("self-signed certificate"), {
				code: "DEPTH_ZERO_SELF_SIGNED_CERT",
			});
			const error = new Error("Failed to fetch https://localhost:8787/health", {
				cause: new TypeError("fetch failed", { cause: tlsCause }),
			});

			await handleError(error, {}, []);

			expect(std.warn).not.toContain(
				"Wrangler detected that a corporate proxy or VPN might be enabled"
			);
		});

		it("should log a connectivity warning for wrapped fetch failed errors without a certificate cause", async ({
			expect,
		}) => {
			const connCause = Object.assign(
				new Error("connect ECONNREFUSED 127.0.0.1:443"),
				{ code: "ECONNREFUSED" }
			);
			const error = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/device/auth (ECONNREFUSED).",
				{
					cause: new TypeError("fetch failed", { cause: connCause }),
					telemetryMessage: false,
				}
			);

			await handleError(error, {}, []);

			expect(std.warn).toContain(
				"A fetch request failed, likely due to a connectivity issue."
			);
			expect(std.err).toContain(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/device/auth (ECONNREFUSED)."
			);
		});

		it("should log a warning when certificate error is part of a longer message", async ({
			expect,
		}) => {
			const error = new Error(
				"Request failed: self-signed certificate in certificate chain (details: some info)"
			);

			await handleError(error, {}, []);

			expect(std.warn).toContain(
				"Wrangler detected that a corporate proxy or VPN might be enabled"
			);
		});

		it("should not log a warning for unrelated errors", async ({ expect }) => {
			const error = new Error("Connection refused");

			await handleError(error, {}, []);

			expect(std.warn).not.toContain(
				"Wrangler detected that a corporate proxy or VPN might be enabled"
			);
		});

		it("should still log the original error after the warning", async ({
			expect,
		}) => {
			const error = new Error("self-signed certificate in certificate chain");

			await handleError(error, {}, []);

			// The warning should appear
			expect(std.warn).toContain(
				"Wrangler detected that a corporate proxy or VPN might be enabled"
			);
			// The original error should also be logged
			expect(std.err).toContain("self-signed certificate in certificate chain");
		});

		it("should log a corporate proxy warning when a certificate error is nested inside a remote-bindings ErrorEvent", async ({
			expect,
		}) => {
			const tlsCause = Object.assign(
				new Error("unable to get local issuer certificate"),
				{ code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" }
			);
			const unreachable = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (UNABLE_TO_GET_ISSUER_CERT_LOCALLY).",
				{
					cause: new TypeError("fetch failed", { cause: tlsCause }),
					telemetryMessage: false,
				}
			);
			const refreshError = new UserError(
				"Your auth token has expired and could not be refreshed.",
				{
					cause: unreachable,
					telemetryMessage: "user auth token refresh unreachable",
				}
			);
			const proxyError = new Error(
				"Failed to start the remote proxy session. Error reloading remote server: Your auth token has expired and could not be refreshed.",
				{
					cause: {
						type: "error",
						reason: "Error reloading remote server",
						cause: refreshError,
					},
				}
			);

			await handleError(proxyError, {}, []);

			expect(std.warn).toContain(
				"Wrangler detected that a corporate proxy or VPN might be enabled"
			);
			expect(std.warn).not.toContain(
				"A fetch request failed, likely due to a connectivity issue."
			);
			expect(std.err).toContain("Failed to start the remote proxy session.");
		});
	});

	describe("Cloudflare API connection timeout errors", () => {
		it("should show user-friendly message for api.cloudflare.com timeouts", async ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("Connect Timeout Error: https://api.cloudflare.com/endpoint"),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);

			await handleError(error, {}, []);

			expect(std.err).toContain("The request to Cloudflare's API timed out");
			expect(std.err).toContain("network connectivity issues");
			expect(std.err).toContain("Please check your internet connection");
		});

		it("should show user-friendly message for dash.cloudflare.com timeouts", async ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("Connect Timeout Error: https://dash.cloudflare.com/api"),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);

			await handleError(error, {}, []);

			expect(std.err).toContain("The request to Cloudflare's API timed out");
		});

		it("should handle timeout errors in error cause", async ({ expect }) => {
			const cause = Object.assign(
				new Error("timeout connecting to api.cloudflare.com"),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);
			const error = new Error("Request failed", { cause });

			await handleError(error, {}, []);

			expect(std.err).toContain("The request to Cloudflare's API timed out");
		});

		it("should handle timeout when Cloudflare URL is in parent message", async ({
			expect,
		}) => {
			const cause = Object.assign(new Error("connect timeout"), {
				code: "UND_ERR_CONNECT_TIMEOUT",
			});
			const error = new Error(
				"Failed to connect to https://api.cloudflare.com/client/v4/accounts",
				{ cause }
			);

			await handleError(error, {}, []);

			expect(std.err).toContain("The request to Cloudflare's API timed out");
		});

		it("should include the auth endpoint and deadline for timed-out auth server requests", async ({
			expect,
		}) => {
			const error = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (timed out after 30 seconds).",
				{
					cause: new DOMException("The operation timed out.", "TimeoutError"),
					telemetryMessage: false,
				}
			);

			await handleError(error, {}, []);

			expect(std.err).toContain("The request to Cloudflare's API timed out");
			expect(std.err).toContain("https://dash.cloudflare.com/oauth2/token");
			expect(std.err.replace(/\s+/g, " ")).toContain(
				"(timed out after 30 seconds)."
			);
		});

		it("should include both the wrapper message and auth timeout details when wrapped in UserError", async ({
			expect,
		}) => {
			const unreachable = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (timed out after 30 seconds).",
				{
					cause: new DOMException("The operation timed out.", "TimeoutError"),
					telemetryMessage: false,
				}
			);
			const error = new UserError(
				"Your auth token has expired and could not be refreshed because the Cloudflare auth server could not be reached.",
				{
					cause: unreachable,
					telemetryMessage: "user auth token refresh unreachable",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).toContain("The request to Cloudflare's API timed out");
			expect(std.err).toContain(
				"Your auth token has expired and could not be refreshed"
			);
			expect(std.err).toContain("https://dash.cloudflare.com/oauth2/token");
			expect(std.err.replace(/\s+/g, " ")).toContain(
				"(timed out after 30 seconds)."
			);
		});

		it("should NOT show timeout message for non-Cloudflare URLs", async ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("Connect Timeout Error: https://example.com/api"),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);

			await handleError(error, {}, []);

			expect(std.err).not.toContain(
				"The request to Cloudflare's API timed out"
			);
		});

		it("should NOT show timeout message for user's dev server timeouts", async ({
			expect,
		}) => {
			const cause = Object.assign(
				new Error("timeout connecting to localhost:8787"),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);
			const error = new Error("Request failed", { cause });

			await handleError(error, {}, []);

			expect(std.err).not.toContain(
				"The request to Cloudflare's API timed out"
			);
		});

		it("should not insert raw fetch failed text for plain UND_ERR_CONNECT_TIMEOUT wrappers", async ({
			expect,
		}) => {
			const cause = Object.assign(
				new Error("Connect Timeout Error: https://api.cloudflare.com/endpoint"),
				{ code: "UND_ERR_CONNECT_TIMEOUT" }
			);
			const error = new TypeError("fetch failed", { cause });

			await handleError(error, {}, []);

			expect(std.err).toContain("The request to Cloudflare's API timed out.");
			expect(std.err).not.toContain("fetch failed");
		});

		it("should NOT hijack a composite UserError wrapping an AggregateError containing a timeout", async ({
			expect,
		}) => {
			const error = new UserError(
				'Trigger configuration for "my-worker" was only partially updated:\n\n  Routes:\n    - Zone not found\n\nSuccessful trigger changes were not rolled back.',
				{
					cause: new AggregateError([
						new Error("Zone not found"),
						Object.assign(
							new Error("Connect Timeout Error: https://api.cloudflare.com/"),
							{ code: "UND_ERR_CONNECT_TIMEOUT" }
						),
					]),
					telemetryMessage: "triggers deploy partial failure",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).not.toContain(
				"The request to Cloudflare's API timed out."
			);
			expect(std.err).toContain("was only partially updated");
			expect(std.err).toContain("Successful trigger changes were not rolled");
		});

		it("should NOT show timeout message for a non-Cloudflare TimeoutError inside a UserError with a dashboard help link", async ({
			expect,
		}) => {
			const error = new UserError(
				"Webhook timed out. Manage tokens at https://dash.cloudflare.com/?to=/:account/r2/api-tokens.",
				{
					cause: new DOMException(
						"The operation was aborted due to timeout",
						"TimeoutError"
					),
					telemetryMessage: "webhook timeout",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).not.toContain(
				"The request to Cloudflare's API timed out."
			);
			expect(std.err).toContain("Webhook timed out.");
		});
	});

	describe("Permission errors (EPERM, EACCES)", () => {
		it("should show user-friendly message for EPERM errors with path", async ({
			expect,
		}) => {
			const error = Object.assign(
				new Error(
					"EPERM: operation not permitted, open '/Users/user/.wrangler/logs/wrangler.log'"
				),
				{
					code: "EPERM",
					errno: -1,
					syscall: "open",
					path: "/Users/user/.wrangler/logs/wrangler.log",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).toContain(
				"A permission error occurred while accessing the file system"
			);
			expect(std.err).toContain(
				"Affected path: /Users/user/.wrangler/logs/wrangler.log"
			);
			expect(std.err).toContain("Insufficient file or directory permissions");
		});

		it("should show user-friendly message for EACCES errors with path", async ({
			expect,
		}) => {
			const error = Object.assign(
				new Error(
					"EACCES: permission denied, open '/Users/user/Library/Preferences/.wrangler/config/default.toml'"
				),
				{
					code: "EACCES",
					errno: -13,
					syscall: "open",
					path: "/Users/user/Library/Preferences/.wrangler/config/default.toml",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).toContain(
				"A permission error occurred while accessing the file system"
			);
			expect(std.err).toContain(
				"Affected path: /Users/user/Library/Preferences/.wrangler/config/default.toml"
			);
			expect(std.err).toContain("Insufficient file or directory permissions");
		});

		it("should show error message when path is not available", async ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("EPERM: operation not permitted, mkdir"),
				{
					code: "EPERM",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).toContain(
				"A permission error occurred while accessing the file system"
			);
			expect(std.err).toContain("Error: EPERM: operation not permitted, mkdir");
			expect(std.err).not.toContain("Affected path:");
		});

		it("should handle EPERM errors in error cause", async ({ expect }) => {
			const cause = Object.assign(
				new Error(
					"EPERM: operation not permitted, open '/var/logs/wrangler.log'"
				),
				{
					code: "EPERM",
					path: "/var/logs/wrangler.log",
				}
			);
			const error = new Error("Failed to write to log file", { cause });

			await handleError(error, {}, []);

			expect(std.err).toContain(
				"A permission error occurred while accessing the file system"
			);
			expect(std.err).toContain("Affected path: /var/logs/wrangler.log");
		});

		it("should NOT treat non-EPERM errors as permission errors", async ({
			expect,
		}) => {
			const error = Object.assign(new Error("ENOENT: file not found"), {
				code: "ENOENT",
			});

			await handleError(error, {}, []);

			expect(std.err).not.toContain(
				"A permission error occurred while accessing the file system"
			);
		});

		it("should preserve outer UserError context alongside the affected path", async ({
			expect,
		}) => {
			const cause = Object.assign(
				new Error("EACCES: permission denied, open '/etc/wrangler.toml'"),
				{
					code: "EACCES",
					path: "/etc/wrangler.toml",
				}
			);
			const error = new UserError(
				"Failed to persist updated configuration after deploy.",
				{
					cause,
					telemetryMessage: "config write failed",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).toContain(
				"A permission error occurred while accessing the file system"
			);
			expect(std.err).toContain(
				"Failed to persist updated configuration after deploy."
			);
			expect(std.err).toContain("Affected path: /etc/wrangler.toml");
		});

		it("should NOT hijack a composite UserError wrapping an AggregateError containing EPERM", async ({
			expect,
		}) => {
			const eperm = Object.assign(
				new Error("EPERM: operation not permitted, open '/tmp/file'"),
				{ code: "EPERM", path: "/tmp/file" }
			);
			const error = new UserError(
				'Trigger configuration for "my-worker" was only partially updated. Successful trigger changes were not rolled back.',
				{
					cause: new AggregateError([new Error("Route failed"), eperm]),
					telemetryMessage: "triggers deploy partial failure",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).not.toContain(
				"A permission error occurred while accessing the file system"
			);
			expect(std.err).toContain("was only partially updated");
		});
	});

	describe("DNS resolution errors (ENOTFOUND)", () => {
		it("should show user-friendly message for ENOTFOUND to api.cloudflare.com", async ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("getaddrinfo ENOTFOUND api.cloudflare.com"),
				{
					code: "ENOTFOUND",
					hostname: "api.cloudflare.com",
					syscall: "getaddrinfo",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).toContain("Unable to resolve Cloudflare's API hostname");
			expect(std.err).toContain("api.cloudflare.com or dash.cloudflare.com");
			expect(std.err).toContain("No internet connection");
			expect(std.err).toContain("DNS resolver not configured");
		});

		it("should show user-friendly message for ENOTFOUND to dash.cloudflare.com", async ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("getaddrinfo ENOTFOUND dash.cloudflare.com"),
				{
					code: "ENOTFOUND",
					hostname: "dash.cloudflare.com",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).toContain("Unable to resolve Cloudflare's API hostname");
		});

		it("should handle DNS errors in error cause", async ({ expect }) => {
			const cause = Object.assign(
				new Error("getaddrinfo ENOTFOUND api.cloudflare.com"),
				{
					code: "ENOTFOUND",
					hostname: "api.cloudflare.com",
				}
			);
			const error = new Error("Request failed", { cause });

			await handleError(error, {}, []);

			expect(std.err).toContain("Unable to resolve Cloudflare's API hostname");
		});

		it("should preserve post-deploy UserError context on DNS errors", async ({
			expect,
		}) => {
			const dnsCause = Object.assign(
				new Error("getaddrinfo ENOTFOUND api.cloudflare.com"),
				{
					code: "ENOTFOUND",
					hostname: "api.cloudflare.com",
				}
			);
			const error = new UserError(
				"The Worker version was deployed, but its Durable Object-managed Container application settings were not fully applied. Re-run the same `wrangler deploy` command to retry and finish deployment.",
				{
					cause: new TypeError("fetch failed", { cause: dnsCause }),
					telemetryMessage:
						"deploy durable object container application creation failed after deployment",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).toContain("Unable to resolve Cloudflare's API hostname");
			expect(std.err).toContain("The Worker version was deployed");
			expect(std.err).toContain("Re-run the same `wrangler deploy` command");
		});

		it("should preserve outer UserError and auth endpoint details on auth-refresh DNS errors", async ({
			expect,
		}) => {
			const dnsCause = Object.assign(
				new Error("getaddrinfo ENOTFOUND dash.cloudflare.com"),
				{
					code: "ENOTFOUND",
					hostname: "dash.cloudflare.com",
				}
			);
			const unreachable = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (ENOTFOUND).",
				{
					cause: new TypeError("fetch failed", { cause: dnsCause }),
					telemetryMessage: false,
				}
			);
			const error = new UserError(
				"You need to be logged in to use remote dev. To run local dev instead, run `wrangler dev --local`.",
				{
					cause: unreachable,
					telemetryMessage: "api dev remote login required",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).toContain("Unable to resolve Cloudflare's API hostname");
			expect(std.err).toContain("wrangler dev --local");
			expect(std.err).toContain("https://dash.cloudflare.com/oauth2/token");
		});

		it("should preserve UserError and auth endpoint details when DNS failure is nested inside a remote-bindings ErrorEvent", async ({
			expect,
		}) => {
			const dnsCause = Object.assign(
				new Error("getaddrinfo ENOTFOUND dash.cloudflare.com"),
				{
					code: "ENOTFOUND",
					hostname: "dash.cloudflare.com",
				}
			);
			const unreachable = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (ENOTFOUND).",
				{
					cause: new TypeError("fetch failed", { cause: dnsCause }),
					telemetryMessage: false,
				}
			);
			const refreshError = new UserError(
				"Your auth token has expired and could not be refreshed.",
				{
					cause: unreachable,
					telemetryMessage: "user auth token refresh unreachable",
				}
			);
			const proxyError = new Error(
				"Failed to start the remote proxy session.",
				{
					cause: {
						type: "error",
						reason: "Error reloading remote server",
						cause: refreshError,
					},
				}
			);

			await handleError(proxyError, {}, []);

			expect(std.err).toContain("Unable to resolve Cloudflare's API hostname");
			expect(std.err).toContain(
				"Your auth token has expired and could not be refreshed."
			);
			expect(std.err).toContain("https://dash.cloudflare.com/oauth2/token");
		});

		it("should NOT hijack a composite UserError wrapping an AggregateError containing ENOTFOUND", async ({
			expect,
		}) => {
			const dnsCause = Object.assign(
				new Error("getaddrinfo ENOTFOUND api.cloudflare.com"),
				{
					code: "ENOTFOUND",
					hostname: "api.cloudflare.com",
				}
			);
			const error = new UserError(
				'Trigger configuration for "my-worker" was only partially updated:\n\n  Routes:\n    - Zone not found\n\nSuccessful trigger changes were not rolled back.',
				{
					cause: new AggregateError([
						new Error("Zone not found"),
						new TypeError("fetch failed", { cause: dnsCause }),
					]),
					telemetryMessage: "triggers deploy partial failure",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).not.toContain(
				"Unable to resolve Cloudflare's API hostname"
			);
			expect(std.err).toContain("was only partially updated");
			expect(std.err).toContain("Zone not found");
			expect(std.err).toContain("Successful trigger changes were not rolled");
		});

		it("should NOT show DNS error for non-Cloudflare hostnames", async ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("getaddrinfo ENOTFOUND example.com"),
				{
					code: "ENOTFOUND",
					hostname: "example.com",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).not.toContain(
				"Unable to resolve Cloudflare's API hostname"
			);
		});
	});

	describe("File not found errors (ENOENT)", () => {
		it("should show user-friendly message for ENOENT errors with path", async ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("ENOENT: no such file or directory, open 'wrangler.toml'"),
				{
					code: "ENOENT",
					errno: -2,
					syscall: "open",
					path: "wrangler.toml",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).toContain("A file or directory could not be found");
			expect(std.err).toContain("Missing file or directory: wrangler.toml");
			expect(std.err).toContain("The file or directory does not exist");
		});

		it("should show error message when path is not available", async ({
			expect,
		}) => {
			const error = Object.assign(
				new Error("ENOENT: no such file or directory"),
				{
					code: "ENOENT",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).toContain("A file or directory could not be found");
			expect(std.err).toContain("Error: ENOENT: no such file or directory");
			expect(std.err).not.toContain("Missing file or directory:");
		});

		it("should handle ENOENT errors in error cause", async ({ expect }) => {
			const cause = Object.assign(
				new Error("ENOENT: no such file or directory, stat '.wrangler'"),
				{
					code: "ENOENT",
					path: ".wrangler",
				}
			);
			const error = new Error("Failed to read directory", { cause });

			await handleError(error, {}, []);

			expect(std.err).toContain("A file or directory could not be found");
			expect(std.err).toContain("Missing file or directory: .wrangler");
		});

		it("should preserve outer UserError context alongside the missing path", async ({
			expect,
		}) => {
			const cause = Object.assign(
				new Error("ENOENT: no such file or directory, open 'missing.sql'"),
				{
					code: "ENOENT",
					path: "missing.sql",
				}
			);
			const error = new UserError("Could not load migration file.", {
				cause,
				telemetryMessage: "migration file missing",
			});

			await handleError(error, {}, []);

			expect(std.err).toContain("A file or directory could not be found");
			expect(std.err).toContain("Could not load migration file.");
			expect(std.err).toContain("Missing file or directory: missing.sql");
		});

		it("should NOT hijack a composite UserError wrapping an AggregateError containing ENOENT", async ({
			expect,
		}) => {
			const enoent = Object.assign(
				new Error("ENOENT: no such file or directory, open 'missing.txt'"),
				{ code: "ENOENT", path: "missing.txt" }
			);
			const error = new UserError(
				'Trigger configuration for "my-worker" was only partially updated. Successful trigger changes were not rolled back.',
				{
					cause: new AggregateError([new Error("Route failed"), enoent]),
					telemetryMessage: "triggers deploy partial failure",
				}
			);

			await handleError(error, {}, []);

			expect(std.err).not.toContain("A file or directory could not be found");
			expect(std.err).toContain("was only partially updated");
		});
	});

	describe("Cloudflare SDK errors", () => {
		it("should surface the Retry-After header from a 429 SDK error", async ({
			expect,
		}) => {
			const error = new Cloudflare.APIError(
				429,
				{ errors: [{ message: "rate limited" }] },
				"rate limited",
				{ "retry-after": "42" }
			);

			await handleError(error, {}, []);

			expect(std.err).toContain("Retry-After");
			expect(std.err).toContain("42 second(s)");
		});

		it("should not add a Retry-After note when the header is absent", async ({
			expect,
		}) => {
			const error = new Cloudflare.APIError(
				500,
				{ errors: [{ message: "server error" }] },
				"server error",
				{}
			);

			await handleError(error, {}, []);

			expect(std.err).not.toContain("Retry-After");
		});
	});
});
