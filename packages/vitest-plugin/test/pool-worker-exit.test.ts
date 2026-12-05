import { WebSocketPair } from "miniflare";
import { afterEach, test, vi } from "vitest";
import { CloudflarePoolWorker } from "../src/pool/cloudflare-pool-worker";
import type { Logger } from "@cloudflare/workers-utils";
import type { PoolOptions, WorkerRequest } from "vitest/node";

const { exitHook, connect, dispose } = vi.hoisted(() => ({
	exitHook:
		vi.fn<(code: number | null, signal: NodeJS.Signals | null) => void>(),
	connect: vi.fn<() => Promise<WebSocketPair[0]>>(),
	dispose: vi.fn(async () => {}),
}));

vi.mock("../src/pool/config", () => ({
	parseProjectOptions: async () => ({}),
	disposeAllRemoteProxySessions: async () => {},
}));

vi.mock("../src/pool/index", () => ({
	assertCompatibleVitestVersion: () => {},
	getRunnerName: () => "runner",
	maybeGetResolvedMainPath: () => undefined,
	getProjectMiniflare: (
		...args: Parameters<typeof import("../src/pool").getProjectMiniflare>
	) => {
		exitHook.mockImplementation(args[4]);
		return Promise.resolve({ dispose });
	},
	connectToMiniflareSocket: connect,
}));

function createWorker() {
	const pair = new WebSocketPair();
	pair[0].accept();
	pair[1].accept();
	connect.mockResolvedValue(pair[0]);
	const worker = new CloudflarePoolWorker(
		{
			project: { vitest: {}, vite: { config: { plugins: [] } } },
		} as unknown as PoolOptions,
		{},
		{ warn: vi.fn() } as unknown as Logger
	);
	return { worker, pair };
}

afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
});

test.for([
	{ code: 19, signal: null, closeFirst: true },
	{ code: null, signal: "SIGABRT" as const, closeFirst: false },
])(
	"reports a real exit exactly once (close first: $closeFirst)",
	async ({ code, signal, closeFirst }, { expect }) => {
		vi.useFakeTimers();
		const { worker, pair } = createWorker();
		await worker.start();
		const listener = vi.fn();
		worker.on("exit", listener);
		if (closeFirst) {
			pair[1].close(1011);
			worker.send({ type: "start" } as WorkerRequest);
			expect(listener).not.toHaveBeenCalled();
		}
		exitHook(code, signal);
		if (!closeFirst) {
			pair[1].close(1011);
		}
		await vi.runAllTimersAsync();
		expect(listener).toHaveBeenCalledExactlyOnceWith(code, signal);
		await worker.stop();
		expect(dispose).toHaveBeenCalledTimes(1);
	}
);

test("does not mistake a transport close code for a process exit code", async ({
	expect,
}) => {
	vi.useFakeTimers();
	const { worker, pair } = createWorker();
	await worker.start();
	const listener = vi.fn();
	worker.on("exit", listener);
	pair[1].close(1011);
	await vi.runAllTimersAsync();
	expect(listener).toHaveBeenCalledExactlyOnceWith(null, null);
	await worker.stop();
});

test("reports an exit before Vitest has registered its listeners", async ({
	expect,
}) => {
	const { worker } = createWorker();
	await worker.start();
	exitHook(19, null);
	const listener = vi.fn();
	worker.on("exit", listener);
	worker.send({ type: "start" } as WorkerRequest);
	await Promise.resolve();
	expect(listener).toHaveBeenCalledExactlyOnceWith(19, null);
	await worker.stop();
});

test("drops pending close notification when Vitest removes the listener", async ({
	expect,
}) => {
	vi.useFakeTimers();
	const { worker, pair } = createWorker();
	await worker.start();
	const listener = vi.fn();
	worker.on("exit", listener);
	pair[1].close(1011);
	worker.off("exit");
	await worker.stop();
	await vi.runAllTimersAsync();
	expect(listener).not.toHaveBeenCalled();
});
