import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { resolve } from "node:path";
/* eslint-disable workers-sdk/no-vitest-import-expect -- uses expect in module-scope helper functions */
import { expect, onTestFailed, onTestFinished, test, vi } from "vitest";
/* eslint-enable workers-sdk/no-vitest-import-expect */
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

		// Fixture teardown runs *before* `onTestFinished` callbacks, so removing
		// the directory here would pull the registry out from under dev sessions
		// that are still running. Registering the cleanup as an
		// `onTestFinished` callback during fixture setup instead makes it the
		// first one registered, and therefore the last one to run under Vitest's
		// LIFO ordering — after every dev session has exited.
		onTestFinished(async () => {
			await fs.rm(tmpPath, { recursive: true, maxRetries: 10 });
		});

		await use(tmpPath);
	},
});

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
		expect(resposne.status).toBe(200);
	}, waitForTimeout);

	return url;
}

export async function runWranglerDev(
	config: string | string[],
	devRegistryPath?: string
): Promise<string> {
	const session = await baseRunWranglerDev(
		cwd,
		["--port=0", "--inspector-port=0"].concat(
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
		expect(resposne.status).not.toBeGreaterThan(500);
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
	});

	onTestFinished(() => proxy.dispose());

	return proxy;
}
