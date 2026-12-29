import { EventEmitter } from "node:events";
import { describe, test, vi } from "vitest";
import { DevRegistry } from "../src/shared/dev-registry";
import { TestLog, useTmp } from "./test-shared";

// A stand-in for chokidar's `FSWatcher`. Whether and when it emits `ready` is
// controlled by the test, which makes it possible to model the initial scan of
// the registry directory never finishing because other processes keep adding
// and removing files in it (https://github.com/cloudflare/workers-sdk/issues/17901).
class FakeWatcher extends EventEmitter {
	close = vi.fn(async () => {});
}

const watchers: FakeWatcher[] = [];

vi.mock("chokidar", () => ({
	watch: () => {
		const watcher = new FakeWatcher();
		watchers.push(watcher);
		return watcher;
	},
}));

const services = new Map([
	["worker", { classNames: new Set<string>(), entrypoints: new Set<string>() }],
]);

describe("DevRegistry.watch() readiness", { concurrent: false }, () => {
	test("does not wait forever when the watcher never becomes ready", async ({
		expect,
	}) => {
		const registryPath = await useTmp();
		const registry = new DevRegistry(registryPath, undefined, new TestLog());
		vi.useFakeTimers();

		try {
			let settled = false;
			const watching = registry.watch(services).then(() => {
				settled = true;
			});

			// Plenty of time for any sensible readiness deadline to pass. The watcher
			// never emits `ready`, as when the directory is changing during its scan.
			await vi.advanceTimersByTimeAsync(10 * 60_000);

			expect(settled).toBe(true);
			await watching;
		} finally {
			vi.useRealTimers();
			await registry.dispose();
		}
	});

	test("resolves as soon as the watcher is ready", async ({ expect }) => {
		const registryPath = await useTmp();
		const registry = new DevRegistry(registryPath, undefined, new TestLog());
		const watchersBefore = watchers.length;

		try {
			const watching = registry.watch(services);
			watchers[watchersBefore].emit("ready");
			await watching;

			// Later calls reuse the existing watcher rather than waiting for another
			// `ready` event.
			await registry.watch(new Map(), true);
			expect(watchers.length).toBe(watchersBefore + 1);
		} finally {
			await registry.dispose();
		}
	});
});
