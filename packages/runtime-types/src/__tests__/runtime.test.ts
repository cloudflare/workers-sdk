import { beforeEach, describe, it, vi } from "vitest";
import { getRuntimeHeader, RUNTIME_TYPES_MARKER } from "../header";
import { appendRuntimeTypes, generateRuntimeTypes } from "../runtime";

const WORKERD_VERSION = "1.0.0-test";

const { MiniflareMock, dispatchFetchMock, disposeMock } = vi.hoisted(() => {
	const dispatch = vi.fn();
	const dispose = vi.fn();
	const constructor = vi.fn(function () {
		return {
			dispatchFetch: dispatch,
			dispose: dispose,
		};
	});
	return {
		MiniflareMock: constructor,
		dispatchFetchMock: dispatch,
		disposeMock: dispose,
	};
});

vi.mock("workerd", () => ({
	// Must be a literal: vi.mock factories are hoisted above top-level variables.
	version: "1.0.0-test",
	default: "/fake/workerd",
}));
vi.mock("miniflare", () => ({
	Miniflare: MiniflareMock,
	convertV4MiniflareOptions: vi.fn((options) => options),
}));

describe("generateRuntimeTypes", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		dispatchFetchMock.mockResolvedValue({
			ok: true,
			text: async () => "GENERATED",
		});
	});

	it("generates types when there is no existing content (cache miss)", async ({
		expect,
	}) => {
		const result = await generateRuntimeTypes({
			compatibilityDate: "2024-11-06",
		});

		expect(result).toEqual({
			runtimeHeader: getRuntimeHeader(WORKERD_VERSION, "2024-11-06", []),
			runtimeTypes: "GENERATED",
			isCached: false,
		});
		expect(MiniflareMock).toHaveBeenCalledTimes(1);
	});

	it("strips nodejs_compat flags from the dispatch URL but keeps them in the header", async ({
		expect,
	}) => {
		const result = await generateRuntimeTypes({
			compatibilityDate: "2024-11-06",
			compatibilityFlags: ["nodejs_compat", "flag_b", "flag_a"],
		});

		// nodejs_compat flags are stripped from the dispatch URL; the remaining
		// flags keep their original caller-provided order.
		expect(dispatchFetchMock).toHaveBeenCalledWith(
			"http://dummy.invalid/2024-11-06+flag_b+flag_a"
		);
		expect(result.runtimeHeader).toBe(
			getRuntimeHeader(WORKERD_VERSION, "2024-11-06", [
				"nodejs_compat",
				"flag_b",
				"flag_a",
			])
		);
	});

	it("uses a reserved .invalid domain for the dispatch URL", async ({
		expect,
	}) => {
		await generateRuntimeTypes({
			compatibilityDate: "2024-11-06",
		});

		// dummy.com is a real, publicly registered domain; .invalid (RFC 2606)
		// can never resolve, so a misrouted request fails closed instead of
		// downloading web content into the generated types.
		expect(dispatchFetchMock).toHaveBeenCalledWith(
			"http://dummy.invalid/2024-11-06"
		);
	});

	it("disables Node.js compatibility when it is enabled by the compatibility date", async ({
		expect,
	}) => {
		const result = await generateRuntimeTypes({
			compatibilityDate: "2026-08-04",
		});

		expect(dispatchFetchMock).toHaveBeenCalledWith(
			"http://dummy.invalid/2026-08-04+no_nodejs_compat+no_nodejs_compat_v2"
		);
		expect(result.runtimeHeader).toBe(
			getRuntimeHeader(WORKERD_VERSION, "2026-08-04", [])
		);
	});

	it("returns cached types when the header and marker match", async ({
		expect,
	}) => {
		const header = getRuntimeHeader(WORKERD_VERSION, "2024-11-06", ["flag_a"]);

		const result = await generateRuntimeTypes({
			compatibilityDate: "2024-11-06",
			compatibilityFlags: ["flag_a"],
			existingContent: `${header}\nsome preamble\n${RUNTIME_TYPES_MARKER}\nCACHED TYPES\nmore`,
		});

		expect(result).toEqual({
			runtimeHeader: header,
			runtimeTypes: "CACHED TYPES\nmore",
			isCached: true,
		});
		expect(MiniflareMock).not.toHaveBeenCalled();
	});

	it("returns cached types when the existing content uses CRLF line endings", async ({
		expect,
	}) => {
		const header = getRuntimeHeader(WORKERD_VERSION, "2024-11-06", []);

		const result = await generateRuntimeTypes({
			compatibilityDate: "2024-11-06",
			existingContent: `${header}\r\n${RUNTIME_TYPES_MARKER}\r\nCACHED TYPES\r\nmore`,
		});

		expect(result).toEqual({
			runtimeHeader: header,
			runtimeTypes: "CACHED TYPES\nmore",
			isCached: true,
		});
		expect(MiniflareMock).not.toHaveBeenCalled();
	});

	it("reads the cached types from the marker after the header", async ({
		expect,
	}) => {
		const header = getRuntimeHeader(WORKERD_VERSION, "2024-11-06", []);

		const result = await generateRuntimeTypes({
			compatibilityDate: "2024-11-06",
			existingContent: `PREAMBLE\n${RUNTIME_TYPES_MARKER}\nMORE PREAMBLE\n${header}\n${RUNTIME_TYPES_MARKER}\nCACHED TYPES`,
		});

		expect(result).toEqual({
			runtimeHeader: header,
			runtimeTypes: "CACHED TYPES",
			isCached: true,
		});
		expect(MiniflareMock).not.toHaveBeenCalled();
	});

	it("regenerates when the cached header is stale", async ({ expect }) => {
		const staleHeader = getRuntimeHeader(WORKERD_VERSION, "2020-01-01", []);

		const result = await generateRuntimeTypes({
			compatibilityDate: "2024-11-06",
			existingContent: `${staleHeader}\n${RUNTIME_TYPES_MARKER}\nOLD`,
		});

		expect(result.isCached).toBe(false);
		expect(result.runtimeTypes).toBe("GENERATED");
		expect(MiniflareMock).toHaveBeenCalledTimes(1);
	});

	it("regenerates when the marker is missing even if the header matches", async ({
		expect,
	}) => {
		const header = getRuntimeHeader(WORKERD_VERSION, "2024-11-06", []);

		const result = await generateRuntimeTypes({
			compatibilityDate: "2024-11-06",
			existingContent: `${header}\nNO MARKER HERE`,
		});

		expect(result.isCached).toBe(false);
		expect(MiniflareMock).toHaveBeenCalledTimes(1);
	});

	it("rejects and still disposes Miniflare when the response is not ok", async ({
		expect,
	}) => {
		dispatchFetchMock.mockResolvedValue({
			ok: false,
			text: async () => "boom",
		});

		await expect(
			generateRuntimeTypes({
				compatibilityDate: "2024-11-06",
			})
		).rejects.toThrow("boom");
		expect(disposeMock).toHaveBeenCalledTimes(1);
	});
});

describe("appendRuntimeTypes", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		dispatchFetchMock.mockResolvedValue({
			ok: true,
			text: async () => "GENERATED",
		});
	});

	it("appends the runtime header, marker and types after the content", async ({
		expect,
	}) => {
		const result = await appendRuntimeTypes("CONFIG TYPES\n", {
			compatibilityDate: "2024-11-06",
			compatibilityFlags: ["flag_a"],
		});

		expect(result).toBe(
			[
				"CONFIG TYPES",
				"",
				getRuntimeHeader(WORKERD_VERSION, "2024-11-06", ["flag_a"]),
				RUNTIME_TYPES_MARKER,
				"GENERATED",
			].join("\n")
		);
	});

	it("reuses the runtime types from its own output", async ({ expect }) => {
		const options = {
			compatibilityDate: "2024-11-06",
			compatibilityFlags: ["flag_a"],
		};
		const first = await appendRuntimeTypes("CONFIG TYPES\n", options);
		vi.clearAllMocks();

		const second = await appendRuntimeTypes("CONFIG TYPES\n", {
			...options,
			existingContent: first,
		});

		expect(second).toBe(first);
		expect(MiniflareMock).not.toHaveBeenCalled();
	});

	it("does not duplicate content that contains the marker", async ({
		expect,
	}) => {
		const content = `CONFIG TYPES\n${RUNTIME_TYPES_MARKER}\n`;
		const options = { compatibilityDate: "2024-11-06" };
		const first = await appendRuntimeTypes(content, options);

		const second = await appendRuntimeTypes(content, {
			...options,
			existingContent: first,
		});

		expect(second).toBe(first);
	});

	it("regenerates the runtime types when the compatibility settings change", async ({
		expect,
	}) => {
		const first = await appendRuntimeTypes("CONFIG TYPES\n", {
			compatibilityDate: "2024-11-06",
		});
		vi.clearAllMocks();
		dispatchFetchMock.mockResolvedValue({
			ok: true,
			text: async () => "REGENERATED",
		});

		const second = await appendRuntimeTypes("CONFIG TYPES\n", {
			compatibilityDate: "2025-01-01",
			existingContent: first,
		});

		expect(second).toContain(
			getRuntimeHeader(WORKERD_VERSION, "2025-01-01", [])
		);
		expect(second.endsWith(`${RUNTIME_TYPES_MARKER}\nREGENERATED`)).toBe(true);
		expect(MiniflareMock).toHaveBeenCalledTimes(1);
	});
});
