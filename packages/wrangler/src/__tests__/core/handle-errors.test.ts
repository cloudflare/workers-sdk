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

		it("should NOT return 'PermissionError' for non-EPERM/EACCES errors", ({
			expect,
		}) => {
			const error = Object.assign(new Error("ENOENT: file not found"), {
				code: "ENOENT",
			});

			expect(getErrorType(error)).not.toBe("PermissionError");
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

	describe("Nested cause chains, AggregateError, and auth reachability errors", () => {
		it("classifies deeply nested DNS errors under ErrorAuthServerUnreachable and preserves user-facing details", async ({
			expect,
		}) => {
			const dnsErr = Object.assign(
				new Error("getaddrinfo ENOTFOUND dash.cloudflare.com"),
				{ code: "ENOTFOUND", hostname: "dash.cloudflare.com" }
			);
			const fetchErr = new TypeError("fetch failed", { cause: dnsErr });
			const unreachable = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (ENOTFOUND).",
				{ cause: fetchErr, telemetryMessage: false }
			);
			const outer = new UserError(
				"Not logged in. Could not reach the Cloudflare auth server to refresh your credentials.",
				{ cause: unreachable, telemetryMessage: false }
			);

			expect(getErrorType(outer)).toBe("DNSError");

			await handleError(outer, {}, []);

			expect(std.err).toContain("Unable to resolve Cloudflare's API hostname");
			expect(std.err).toContain(
				"Not logged in. Could not reach the Cloudflare auth server to refresh your credentials."
			);
			expect(std.err).toContain("https://dash.cloudflare.com/oauth2/token");
		});

		it("classifies TimeoutError under ErrorAuthServerUnreachable and preserves endpoint and deadline details", async ({
			expect,
		}) => {
			const timeoutErr = new DOMException(
				"The operation was aborted due to timeout",
				"TimeoutError"
			);
			const unreachable = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (timed out after 30 seconds).",
				{ cause: timeoutErr, telemetryMessage: false }
			);
			const outer = new UserError("Failed to refresh credentials.", {
				cause: unreachable,
				telemetryMessage: false,
			});

			expect(getErrorType(outer)).toBe("ConnectionTimeout");

			await handleError(outer, {}, []);

			expect(std.err).toContain("The request to Cloudflare's API timed out.");
			expect(std.err).toContain("Failed to refresh credentials.");
			expect(std.err).toContain("https://dash.cloudflare.com/oauth2/token");
			expect(std.err.replace(/\s+/g, " ")).toContain(
				"(timed out after 30 seconds)"
			);
		});

		it("walks AggregateError causes and plain ErrorEvent wrappers", async ({
			expect,
		}) => {
			const dnsErr = Object.assign(
				new Error("getaddrinfo ENOTFOUND dash.cloudflare.com"),
				{ code: "ENOTFOUND", hostname: "dash.cloudflare.com" }
			);
			const fetchErr = new TypeError("fetch failed", {
				cause: new AggregateError([dnsErr]),
			});
			const event = {
				type: "error",
				reason: "Auth refresh failed",
				cause: new ErrorAuthServerUnreachable(
					"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (ENOTFOUND).",
					{ cause: fetchErr, telemetryMessage: false }
				),
			};

			expect(getErrorType(event)).toBe("DNSError");

			await handleError(event, {}, []);

			expect(std.err).toContain("Unable to resolve Cloudflare's API hostname");
		});

		it("does not stack the generic fetch-failed warning on top of corporate proxy certificate warnings", async ({
			expect,
		}) => {
			const certErr = Object.assign(new Error("certificate verification"), {
				code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
			});
			const fetchErr = new TypeError("fetch failed", { cause: certErr });
			const unreachable = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (UNABLE_TO_GET_ISSUER_CERT_LOCALLY).",
				{ cause: fetchErr, telemetryMessage: false }
			);

			await handleError(unreachable, {}, []);

			expect(std.warn).toContain("corporate proxy or VPN");
			expect(std.warn).not.toContain("A fetch request failed");
			expect(std.err).toContain("https://dash.cloudflare.com/oauth2/token");
		});

		it("warns on generic nested TypeError('fetch failed') when not a certificate error", async ({
			expect,
		}) => {
			const fetchErr = new TypeError("fetch failed", {
				cause: Object.assign(new Error("connect ECONNREFUSED"), {
					code: "ECONNREFUSED",
				}),
			});
			const unreachable = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (ECONNREFUSED).",
				{ cause: fetchErr, telemetryMessage: false }
			);

			await handleError(unreachable, {}, []);

			expect(std.warn).toContain("A fetch request failed");
			expect(std.warn).not.toContain("corporate proxy or VPN");
		});

		it("does not warn about a corporate proxy for DEPTH_ZERO_SELF_SIGNED_CERT", async ({
			expect,
		}) => {
			const certErr = Object.assign(new Error("self-signed certificate"), {
				code: "DEPTH_ZERO_SELF_SIGNED_CERT",
			});
			const fetchErr = new TypeError("fetch failed", { cause: certErr });

			await handleError(fetchErr, {}, []);

			expect(std.warn).not.toContain("corporate proxy or VPN");
			expect(std.warn).toContain("A fetch request failed");
		});

		it("does not blame Cloudflare DNS when ENOTFOUND names a non-Cloudflare proxy host", ({
			expect,
		}) => {
			const proxyDnsErr = Object.assign(
				new Error("getaddrinfo ENOTFOUND proxy.corp.invalid"),
				{ code: "ENOTFOUND", hostname: "proxy.corp.invalid" }
			);
			const fetchErr = new TypeError("fetch failed", { cause: proxyDnsErr });
			const unreachable = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://dash.cloudflare.com/oauth2/token (ENOTFOUND).",
				{ cause: fetchErr, telemetryMessage: false }
			);

			expect(getErrorType(unreachable)).not.toBe("DNSError");
		});

		it("does not match Cloudflare timeout or DNS errors from dashboard help links or custom auth domains", ({
			expect,
		}) => {
			const timeoutErr = new DOMException(
				"The operation was aborted due to timeout",
				"TimeoutError"
			);
			const helpLinkErr = new UserError(
				"Failed to fetch your worker. See https://dash.cloudflare.com/?to=/:account/workers",
				{ cause: timeoutErr, telemetryMessage: false }
			);
			const customAuthErr = new ErrorAuthServerUnreachable(
				"Could not reach the Cloudflare auth server at https://auth.internal.example/oauth2/token (timed out after 30 seconds).",
				{ cause: timeoutErr, telemetryMessage: false }
			);
			const explicitNonCfTimeout = new Error(
				"Failed while calling https://api.cloudflare.com/client/v4/accounts",
				{
					cause: Object.assign(
						new Error("Connect timeout to https://user-worker.example.com"),
						{ code: "UND_ERR_CONNECT_TIMEOUT" }
					),
				}
			);

			expect(getErrorType(helpLinkErr)).not.toBe("ConnectionTimeout");
			expect(getErrorType(customAuthErr)).not.toBe("ConnectionTimeout");
			expect(getErrorType(explicitNonCfTimeout)).not.toBe("ConnectionTimeout");
		});

		it("does not hijack composite UserError summaries whose direct cause is an AggregateError", async ({
			expect,
		}) => {
			const dnsErr = Object.assign(
				new Error("getaddrinfo ENOTFOUND api.cloudflare.com"),
				{ code: "ENOTFOUND", hostname: "api.cloudflare.com" }
			);
			const composite = new UserError(
				"Failed to deploy triggers:\n- Route failed\n- Cron failed",
				{
					cause: new AggregateError([dnsErr, new Error("Cron failed")]),
					telemetryMessage: false,
				}
			);

			expect(getErrorType(composite)).toBe("UserError");

			await handleError(composite, {}, []);

			expect(std.err).toContain("Failed to deploy triggers:");
			expect(std.err).not.toContain(
				"Unable to resolve Cloudflare's API hostname"
			);
		});

		it("handles cyclic error causes without overflowing the stack", async ({
			expect,
		}) => {
			const cyclic = new Error("Cyclic error");
			cyclic.cause = cyclic;

			expect(getErrorType(cyclic)).toBe("Error");
			await handleError(cyclic, {}, []);
			expect(std.err).toContain("Cyclic error");
		});
	});
});
