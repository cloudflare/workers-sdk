import assert from "node:assert";
import { isInteractive, openInBrowser } from "@cloudflare/workers-utils";
import { beforeEach, describe, it, vi } from "vitest";
import registerDevHotKeys from "../../dev/hotkeys";
import { startDev } from "../../dev/start-dev";
import { logger } from "../../logger";
import { requireAuth } from "../../user";
import { mockConsoleMethods } from "../helpers/mock-console";
import type { StartDevWorkerInput } from "../../api";
import type { StartDevOptions } from "../../dev";

const mocks = vi.hoisted(() => {
	const configSet = vi.fn();
	const fakeDevEnv = {
		config: { set: configSet },
		on: vi.fn(),
		proxy: {
			ready: { promise: new Promise(() => {}) },
			localServerReady: { promise: new Promise<void>(() => {}) },
		},
		teardown: vi.fn(),
	};

	return {
		configSet,
		fakeDevEnv,
	};
});

vi.mock("../../api", () => ({
	DevEnv: vi.fn(function () {
		return mocks.fakeDevEnv;
	}),
}));

vi.mock("../../dev/hotkeys", () => ({
	default: vi.fn(),
}));

vi.mock("@cloudflare/workers-utils", async (importOriginal) => ({
	...(await importOriginal<typeof import("@cloudflare/workers-utils")>()),
	isInteractive: vi.fn(() => true),
	openInBrowser: vi.fn(),
}));

vi.mock("../../user", () => ({
	requireApiToken: vi.fn(() => "test-api-token"),
	requireAuth: vi.fn(async () => "test-account-id"),
}));

const std = mockConsoleMethods();

describe("startDev", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.stubEnv("TURBO_HASH", "");
		vi.stubEnv("TURBO_IS_TUI", "");
		logger.clearHistory();
		vi.mocked(isInteractive).mockReturnValue(true);
		vi.mocked(openInBrowser).mockResolvedValue(undefined);
		mocks.configSet.mockResolvedValue(undefined);
		mocks.fakeDevEnv.proxy.ready.promise = new Promise(() => {});
		mocks.fakeDevEnv.proxy.localServerReady.promise = new Promise(() => {});
	});

	it("unregisters the latest hotkey registration after auth re-registers hotkeys", async ({
		expect,
	}) => {
		const unregisterHotKeys = [vi.fn(), vi.fn()];
		vi.mocked(registerDevHotKeys)
			.mockReturnValueOnce(unregisterHotKeys[0])
			.mockReturnValueOnce(unregisterHotKeys[1]);

		const result = await startDev({
			disableDevRegistry: true,
			showInteractiveDevSession: true,
		} as StartDevOptions);

		expect(registerDevHotKeys).toHaveBeenCalledTimes(1);

		const startWorkerInput = mocks.configSet.mock
			.calls[0][0] as StartDevWorkerInput;
		const auth = startWorkerInput.dev?.auth;
		assert(auth);
		await (auth as (arg: { account_id?: string }) => Promise<unknown>)({});

		expect(requireAuth).toHaveBeenCalledOnce();
		expect(unregisterHotKeys[0]).toHaveBeenCalledOnce();
		expect(registerDevHotKeys).toHaveBeenCalledTimes(2);

		result.unregisterHotKeys?.();

		expect(unregisterHotKeys[0]).toHaveBeenCalledOnce();
		expect(unregisterHotKeys[1]).toHaveBeenCalledOnce();
	});

	it("prints the Local Explorer API hint when the caller asks for it", async ({
		expect,
	}) => {
		const readyPromise = Promise.resolve({
			url: new URL("http://127.0.0.1:8787"),
		});
		mocks.fakeDevEnv.proxy.ready.promise = readyPromise;

		await startDev({
			disableDevRegistry: true,
			showLocalExplorerAgentHint: true,
		} as StartDevOptions);
		await readyPromise;
		await Promise.resolve();

		expect(std.out).toContain(
			"Wrangler detected this dev session is running in an AI agent."
		);
		expect(std.out).toContain(
			"The Local Explorer API is available at http://127.0.0.1:8787/cdn-cgi/local/explorer/api"
		);
		expect(std.out).toContain(
			"GET http://127.0.0.1:8787/cdn-cgi/local/explorer/api/local/workers - local Workers and bindings"
		);
		expect(std.out).toContain(
			"POST http://127.0.0.1:8787/cdn-cgi/local/explorer/api/local/scheduled?worker=<name> - invoke a Worker's scheduled handler; cron is required (see the OpenAPI schema for the full request)"
		);
		expect(std.out).toContain(
			"POST http://127.0.0.1:8787/cdn-cgi/local/explorer/api/local/observability/query - run a read-only SQL query (SELECT/WITH only) over captured request traces and console logs. Tables: spans, logs (read attributes via json(attributes)). Example:"
		);
		// The query route ships a copy-pasteable example that also documents the request body shape.
		expect(std.out).toContain(
			`curl -X POST http://127.0.0.1:8787/cdn-cgi/local/explorer/api/local/observability/query -H 'Content-Type: application/json' -d '{"sql":"SELECT service, name, outcome, duration_ms FROM spans WHERE parent_id IS NULL LIMIT 20"}'`
		);
		// The OpenAPI schema is demoted to a last-resort footer after the functional routes.
		expect(std.out).toContain(
			"fetch the full OpenAPI schema (large - use only as a last resort):"
		);
	});

	it("does not print the Local Explorer API hint when the caller has not opted in", async ({
		expect,
	}) => {
		const readyPromise = Promise.resolve({
			url: new URL("http://127.0.0.1:8787"),
		});
		mocks.fakeDevEnv.proxy.ready.promise = readyPromise;

		await startDev({
			disableDevRegistry: true,
		} as StartDevOptions);
		await readyPromise;
		await Promise.resolve();

		expect(std.out).not.toContain("The Local Explorer API is available");
	});

	it("does not open the browser by default when open is false", async ({
		expect,
	}) => {
		const localServerReady = createDeferred<void>();
		const ready = createDeferred<{ url: URL }>();
		mocks.fakeDevEnv.proxy.localServerReady.promise = localServerReady.promise;
		mocks.fakeDevEnv.proxy.ready.promise = ready.promise;

		await startDev({
			disableDevRegistry: true,
			open: false,
		} as StartDevOptions);

		localServerReady.resolve();
		ready.resolve({ url: new URL("http://127.0.0.1:8787") });
		await flushMicrotasks();

		expect(openInBrowser).not.toHaveBeenCalled();
	});

	it("waits for localServerReady and reads the latest ready URL when open is true", async ({
		expect,
	}) => {
		const localServerReady = createDeferred<void>();
		const ready1 = createDeferred<{ url: URL }>();
		mocks.fakeDevEnv.proxy.localServerReady.promise = localServerReady.promise;
		mocks.fakeDevEnv.proxy.ready.promise = ready1.promise;

		await startDev({
			disableDevRegistry: true,
			open: true,
		} as StartDevOptions);

		ready1.resolve({ url: new URL("http://127.0.0.1:8787") });
		await flushMicrotasks();

		expect(openInBrowser).not.toHaveBeenCalled();

		mocks.fakeDevEnv.proxy.ready.promise = Promise.resolve({
			url: new URL("http://127.0.0.1:9999"),
		});
		localServerReady.resolve();
		await vi.waitFor(() => {
			expect(openInBrowser).toHaveBeenCalledTimes(1);
		});

		expect(openInBrowser).toHaveBeenCalledWith(
			"http://127.0.0.1:9999/",
			logger
		);
	});

	it("opens the browser when open is true without an interactive terminal", async ({
		expect,
	}) => {
		vi.mocked(isInteractive).mockReturnValue(false);
		const localServerReady = createDeferred<void>();
		const ready = createDeferred<{ url: URL }>();
		mocks.fakeDevEnv.proxy.localServerReady.promise = localServerReady.promise;
		mocks.fakeDevEnv.proxy.ready.promise = ready.promise;

		await startDev({
			disableDevRegistry: true,
			showInteractiveDevSession: false,
			open: true,
		} as StartDevOptions);

		expect(registerDevHotKeys).not.toHaveBeenCalled();

		localServerReady.resolve();
		ready.resolve({ url: new URL("http://127.0.0.1:8787") });
		await vi.waitFor(() => {
			expect(openInBrowser).toHaveBeenCalledTimes(1);
		});

		expect(openInBrowser).toHaveBeenCalledWith(
			"http://127.0.0.1:8787/",
			logger
		);
	});

	it("does not open the browser if torn down before ready", async ({
		expect,
	}) => {
		const localServerReady = createDeferred<void>();
		const ready = createDeferred<{ url: URL }>();
		mocks.fakeDevEnv.proxy.localServerReady.promise = localServerReady.promise;
		mocks.fakeDevEnv.proxy.ready.promise = ready.promise;

		await startDev({
			disableDevRegistry: true,
			open: true,
		} as StartDevOptions);

		const teardownListener = mocks.fakeDevEnv.on.mock.calls.find(
			([event]) => event === "teardown"
		)?.[1] as (() => void) | undefined;
		assert(teardownListener);
		teardownListener();

		localServerReady.resolve();
		ready.resolve({ url: new URL("http://127.0.0.1:8787") });
		await flushMicrotasks();

		expect(openInBrowser).not.toHaveBeenCalled();
	});

	it("logs a warning when openInBrowser rejects", async ({ expect }) => {
		vi.mocked(openInBrowser).mockRejectedValueOnce(new Error("EACCES"));
		const localServerReady = createDeferred<void>();
		const ready = createDeferred<{ url: URL }>();
		mocks.fakeDevEnv.proxy.localServerReady.promise = localServerReady.promise;
		mocks.fakeDevEnv.proxy.ready.promise = ready.promise;

		await startDev({
			disableDevRegistry: true,
			open: true,
		} as StartDevOptions);

		localServerReady.resolve();
		ready.resolve({ url: new URL("http://127.0.0.1:8787") });

		await vi.waitFor(() => {
			expect(std.warn).toContain("Failed to open a browser automatically.");
		});
		expect(std.warn).toContain("http://127.0.0.1:8787/");
	});

	it("ignores proxy ready rejections without warning or opening a browser", async ({
		expect,
	}) => {
		const localServerReady = createDeferred<void>();
		mocks.fakeDevEnv.proxy.localServerReady.promise = localServerReady.promise;

		await startDev({
			disableDevRegistry: true,
			open: true,
		} as StartDevOptions);

		const ready = createDeferred<{ url: URL }>();
		mocks.fakeDevEnv.proxy.ready.promise = ready.promise;
		localServerReady.resolve();
		await Promise.resolve();
		ready.reject(new Error("Proxy failed to start"));
		await flushMicrotasks();

		expect(openInBrowser).not.toHaveBeenCalled();
		expect(std.warn).not.toContain("Failed to open a browser automatically.");
	});
});

function createDeferred<T>() {
	let resolve: (value: T | PromiseLike<T>) => void = () => {};
	let reject: (reason?: unknown) => void = () => {};
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

async function flushMicrotasks() {
	await Promise.resolve();
	await Promise.resolve();
	await Promise.resolve();
}
