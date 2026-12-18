import fs from "node:fs";
import { LogLevel, Miniflare } from "miniflare";
import { describe, onTestFinished, test, vi } from "vitest";
import {
	singleModuleManifest,
	TestLog,
	useDispose,
	useTmp,
} from "./test-shared";

/**
 * Makes every native watch fail, as it does once the platform's watch limit
 * is reached. Polling doesn't use `fs.watch()`, so it is unaffected.
 */
function refuseNativeWatches() {
	const watch = vi.spyOn(fs, "watch").mockImplementation(() => {
		throw Object.assign(
			new Error(
				"ENOSPC: System limit for number of file watchers reached, watch"
			),
			{ errno: -28, code: "ENOSPC", syscall: "watch" }
		);
	});
	onTestFinished(() => watch.mockRestore());
	return watch;
}

/**
 * Starts a Miniflare whose Worker `a` forwards requests to a service `b`
 * running in another dev session, which makes it watch the dev registry.
 */
async function startBoundToExternalService(
	unsafeDevRegistryPath: string,
	log: TestLog
): Promise<Miniflare> {
	const mf = new Miniflare({
		log,
		unsafeDevRegistryPath,
		workers: [
			{
				config: {
					name: "a",
					compatibilityDate: "2025-05-01",
					manifest: singleModuleManifest(
						`export default { fetch(request, env) { return env.B.fetch(request); } };`
					),
					env: { B: { type: "worker", worker: "b" } },
				},
			},
		],
	});
	useDispose(mf);
	await mf.ready;
	return mf;
}

describe("dev registry watcher fallback", { concurrent: false }, () => {
	// Windows polls the registry from the start, so there is no native watch to
	// refuse and no fallback to observe.
	test.skipIf(process.platform === "win32")(
		"polls the registry once native watches are refused",
		async ({ expect }) => {
			refuseNativeWatches();
			const unsafeDevRegistryPath = await useTmp();
			const log = new TestLog();

			const a = await startBoundToExternalService(unsafeDevRegistryPath, log);
			expect(log.logsAtLevel(LogLevel.WARN)).toEqual([
				expect.stringContaining("Polling it for changes instead."),
			]);

			// `b` starts after `a`, so `a` only finds it if it keeps watching.
			const b = new Miniflare({
				unsafeDevRegistryPath,
				workers: [
					{
						dev: { unsafeRegisterWorker: true },
						config: {
							name: "b",
							compatibilityDate: "2025-05-01",
							manifest: singleModuleManifest(
								`export default { fetch() { return new Response("hello from b"); } };`
							),
						},
					},
				],
			});
			useDispose(b);
			await b.ready;

			await vi.waitFor(
				async () => {
					const res = await a.dispatchFetch("http://localhost");
					expect(await res.text()).toBe("hello from b");
				},
				{ timeout: 15_000, interval: 250 }
			);
		}
	);

	test("warns instead of retrying when the environment disables polling", async ({
		expect,
	}) => {
		// Chokidar lets this variable override the `usePolling` option, so a
		// "polling" replacement would only watch natively, and fail, again.
		vi.stubEnv("CHOKIDAR_USEPOLLING", "0");
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const watch = refuseNativeWatches();
		const log = new TestLog();

		const a = await startBoundToExternalService(await useTmp(), log);

		expect(watch).toHaveBeenCalledTimes(1);
		expect(log.logsAtLevel(LogLevel.WARN)).toEqual([
			expect.stringContaining("will not pick up"),
		]);
		// Startup finished and Miniflare still serves requests.
		const res = await a.dispatchFetch("http://localhost");
		expect(res.status).toBe(503);
		await res.text();
	});
});
