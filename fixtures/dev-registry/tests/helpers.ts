import * as assert from "node:assert";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { resolve } from "node:path";
import { onTestFailed, onTestFinished, test, vi } from "vitest";
import {
	runLongLived,
	waitForReady,
} from "../../../packages/vite-plugin-cloudflare/e2e/helpers";
import { runWranglerDev as baseRunWranglerDev } from "../../shared/src/run-wrangler-long-lived";

export const waitForTimeout = 20_000;
const cwd = resolve(__dirname, "..");
const tmpPathBase = path.join(os.tmpdir(), "wrangler-tests");
export const it = test.extend<{
	devRegistryPath: string;
}>({
	// Fixture for creating a temporary directory
	async devRegistryPath({}, use) {
		const tmpPath = await fs.realpath(await fs.mkdtemp(tmpPathBase));
		// The registry gets its own subdirectory so that `runWranglerDev` can keep
		// local state beside it, outside the tree the registry watcher polls.
		const registryPath = path.join(tmpPath, "registry");
		await fs.mkdir(registryPath);

		// Fixture teardown runs *before* `onTestFinished` callbacks, so removing
		// the directory here would pull the registry out from under dev sessions
		// that are still running. Registering the cleanup as an
		// `onTestFinished` callback during fixture setup instead makes it the
		// first one registered, and therefore the last one to run under Vitest's
		// LIFO ordering — after every dev session has exited.
		onTestFinished(async () => {
			await fs.rm(tmpPath, { recursive: true, maxRetries: 10 });
		});

		await use(registryPath);
	},
});

/**
 * Starts `vite dev` with the given config and waits until it serves requests.
 * The session is stopped when the current test finishes.
 *
 * @param config Path to the Vite config, relative to the fixture.
 * @param devRegistryPath Dev registry directory shared by the test's sessions.
 * @returns The dev server's URL.
 */
export async function runViteDev(
	config: string,
	devRegistryPath?: string
): Promise<string> {
	const proc = await runLongLived("pnpm", `vite --config ${config}`, cwd, {
		CLOUDFLARE_DEV_REGISTRY_PATH: devRegistryPath,
	});
	const url = await waitForReady(proc);

	onTestFailed(() => {
		console.log(`::group::Vite dev session (${config})`);
		console.log(proc.stdout);
		console.log(proc.stderr);
		console.log("::endgroup::");
	});

	// Wait for the dev session to be ready
	await vi.waitFor(async () => {
		const resposne = await fetch(url, { method: "HEAD" });
		assert.strictEqual(resposne.status, 200);
	}, waitForTimeout);

	return url;
}

/**
 * Starts `wrangler dev` with one or more configs and waits until it serves
 * requests. The session is stopped when the current test finishes.
 *
 * @param config Path, or paths, to the Wrangler configs, relative to the fixture.
 * @param devRegistryPath Dev registry directory shared by the test's sessions.
 * @returns The dev server's URL.
 */
export async function runWranglerDev(
	config: string | string[],
	devRegistryPath?: string
): Promise<string> {
	const session = await baseRunWranglerDev(
		cwd,
		[
			"--port=0",
			"--inspector-port=0",
			// Test files run in parallel, so keep each test's local state apart
			// instead of sharing the fixture's `.wrangler/state`.
			...(devRegistryPath
				? [`--persist-to=${path.join(devRegistryPath, "..", "state")}`]
				: []),
		].concat(
			Array.isArray(config)
				? config.map((configPath) => `--config=${configPath}`)
				: [`--config=${config}`]
		),
		{ CLOUDFLARE_DEV_REGISTRY_PATH: devRegistryPath }
	);

	onTestFailed(() => {
		console.log(`::group::Wrangler dev session (${config})`);
		console.log(session.getOutput());
		console.log("::endgroup::");
	});
	onTestFinished(() => session.stop());

	const url = `http://${session.ip}:${session.port}`;

	// Wait for the dev session to be ready
	await vi.waitFor(async () => {
		const resposne = await fetch(url);
		assert.ok(resposne.status <= 500, `status ${resposne.status}`);
	}, waitForTimeout);

	return url;
}

/**
 * Starts a tail consumer, then its producer, returning both URLs.
 *
 * Vitest runs `onTestFinished` callbacks in LIFO order, so the session started
 * last is torn down first. Starting the producer last therefore guarantees it
 * is killed while its consumer is still running.
 *
 * The reverse order is not safe: killing a dev session that another running
 * session is forwarding tail events to aborts workerd on the surviving side on
 * Windows, which restarts the dev server mid-teardown and times the test out.
 * The `tail_consumers` in this fixture are one-directional for the same reason
 * — with a cycle there is no order that keeps every producer shorter-lived than
 * its consumer.
 */
export async function startTailPair(
	startConsumer: () => Promise<string>,
	startProducer: () => Promise<string>
): Promise<[consumer: string, producer: string]> {
	return [await startConsumer(), await startProducer()];
}

/**
 * Creates a platform proxy for the given config and disposes it when the
 * current test finishes.
 *
 * @param config Path to the Wrangler config, relative to the fixture.
 * @param devRegistryPath Dev registry directory shared by the test's sessions.
 * @returns The platform proxy.
 */
export async function setupPlatformProxy(
	config: string,
	devRegistryPath?: string
) {
	vi.stubEnv("CLOUDFLARE_DEV_REGISTRY_PATH", devRegistryPath);

	onTestFinished(() => {
		vi.unstubAllEnvs();
	});

	const wrangler = await import("wrangler");
	const proxy = await wrangler.getPlatformProxy<Record<string, any>>({
		configPath: config,
		// The proxy only routes to the running dev sessions, so it needs no
		// local state of its own.
		persist: false,
	});

	onTestFinished(() => proxy.dispose());

	return proxy;
}
