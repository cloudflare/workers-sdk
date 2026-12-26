import { beforeEach, describe, it, vi } from "vitest";
import { getEdgePreviewOriginFromEnv } from "../src/environment-variables/misc-variables";

describe("getEdgePreviewOriginFromEnv", () => {
	beforeEach(() => {
		vi.stubEnv("WRANGLER_EDGE_PREVIEW_URL", undefined);
	});

	it("returns undefined when the variable is unset", ({ expect }) => {
		expect(getEdgePreviewOriginFromEnv()).toBeUndefined();
	});

	it("returns undefined when the variable is empty", ({ expect }) => {
		vi.stubEnv("WRANGLER_EDGE_PREVIEW_URL", "");

		expect(getEdgePreviewOriginFromEnv()).toBeUndefined();
	});

	it.for([
		[
			"http://127.0.0.1:8787",
			{ protocol: "http:", hostname: "127.0.0.1", port: "8787" },
		],
		[
			"http://127.0.0.2:8787/",
			{ protocol: "http:", hostname: "127.0.0.2", port: "8787" },
		],
		[
			"http://localhost/",
			{ protocol: "http:", hostname: "localhost", port: "80" },
		],
		[
			"http://[::1]:8787",
			{ protocol: "http:", hostname: "[::1]", port: "8787" },
		],
		[
			"https://edge.example.com",
			{ protocol: "https:", hostname: "edge.example.com", port: "443" },
		],
	] as const)("reads %s", ([value, expected], { expect }) => {
		vi.stubEnv("WRANGLER_EDGE_PREVIEW_URL", value);

		expect(getEdgePreviewOriginFromEnv()).toEqual(expected);
	});

	it.for([
		"not a url",
		"localhost:8787",
		"ws://127.0.0.1:8787",
		"http://127.0.0.1:8787/path",
		"http://127.0.0.1:8787/api/..",
		"http://127.0.0.1:8787/api/%2e%2e",
		"http://127.0.0.1:8787?query",
		"http://127.0.0.1:8787#hash",
		"http://user:password@127.0.0.1:8787",
		"http://edge.example.com",
		"http://10.0.0.1:8787",
	])("rejects %s", (value, { expect }) => {
		vi.stubEnv("WRANGLER_EDGE_PREVIEW_URL", value);

		expect(() => getEdgePreviewOriginFromEnv()).toThrow(
			`\`WRANGLER_EDGE_PREVIEW_URL\` must be an https origin, or an http origin on a loopback address such as \`http://127.0.0.1:8787\`, but got \`${value}\`.`
		);
	});
});
