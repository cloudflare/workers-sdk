import { openInBrowser } from "@cloudflare/workers-utils";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import getPort from "get-port";
import { fetch } from "undici";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { logger } from "../../logger";
import { mockConsoleMethods } from "../helpers/mock-console";
import { useMockIsTTY } from "../helpers/mock-istty";
import { runWrangler } from "../helpers/run-wrangler";
import type { StartDevOptions } from "../../dev";

let stopDev: (() => Promise<void>) | undefined;
vi.mock("../../dev/start-dev", async () => {
	const actual = await vi.importActual<typeof import("../../dev/start-dev")>(
		"../../dev/start-dev"
	);
	return {
		...actual,
		async startDev(options: StartDevOptions) {
			const result = await actual.startDev(options);
			stopDev = () => result.devEnv.teardown();
			return result;
		},
	};
});

const READY_TIMEOUT = 45_000;

const worker = `export default {
  async fetch() {
    return new Response("initial");
  }
};`;

const output = mockConsoleMethods();

async function stopRunningDev(): Promise<void> {
	await stopDev?.();
	stopDev = undefined;
}

async function startLocalDev(args: string) {
	await seed({
		"wrangler.jsonc": JSON.stringify({
			name: "open-flag-test",
			main: "index.js",
			compatibility_date: "2024-01-01",
		}),
		"index.js": worker,
	});
	const previousOutput = output.out;
	const stopped = runWrangler(`dev --inspector-port=0 ${args}`, {
		WRANGLER_CI_DISABLE_CONFIG_WATCHING: "false",
		CLOUDFLARE_API_TOKEN: undefined,
		CLOUDFLARE_ACCOUNT_ID: undefined,
	});

	return {
		stopped,
		async waitForReadyLog() {
			await Promise.race([
				vi.waitUntil(
					() => output.out.slice(previousOutput.length).includes("Ready on"),
					{ timeout: READY_TIMEOUT }
				),
				stopped.then(() => {
					throw new Error("Wrangler dev exited before ready");
				}),
			]).catch((error: unknown) => {
				throw new Error(
					`Wrangler did not become ready: ${output.out}\n${output.err}`,
					{ cause: error }
				);
			});
		},
		async waitForBrowserOpen() {
			await Promise.race([
				vi.waitFor(
					() => {
						if (vi.mocked(openInBrowser).mock.calls.length === 0) {
							throw new Error("openInBrowser not called yet");
						}
					},
					{ timeout: READY_TIMEOUT }
				),
				stopped.then(() => {
					throw new Error("Wrangler dev exited before opening browser");
				}),
			]).catch((error: unknown) => {
				throw new Error(
					`openInBrowser was not called: ${output.out}\n${output.err}`,
					{ cause: error }
				);
			});
			const call = vi.mocked(openInBrowser).mock.calls[0];
			return call[0];
		},
	};
}

describe("wrangler dev --open", { concurrent: false }, () => {
	runInTempDir();
	const { setIsTTY } = useMockIsTTY();

	beforeEach(() => {
		vi.mocked(openInBrowser).mockClear();
	});

	afterEach(async () => {
		await stopRunningDev();
	});

	it("does not open the browser by default", async ({ expect }) => {
		const dev = await startLocalDev("--port=0");
		try {
			await dev.waitForReadyLog();
			await new Promise((resolve) => setImmediate(resolve));
			expect(openInBrowser).not.toHaveBeenCalled();
		} finally {
			await stopRunningDev();
			await dev.stopped;
		}
	});

	it("opens the browser once on startup without an interactive terminal and does not reopen on reload", async ({
		expect,
	}) => {
		setIsTTY(false);
		const dev = await startLocalDev(
			"--open --port=0 --show-interactive-dev-session=false"
		);
		try {
			const openedUrl = await dev.waitForBrowserOpen();
			expect(openInBrowser).toHaveBeenCalledTimes(1);
			expect(openInBrowser).toHaveBeenCalledWith(openedUrl, logger);
			expect(await (await fetch(openedUrl)).text()).toBe("initial");

			await seed({ "index.js": worker.replace("initial", "reloaded") });
			await vi.waitFor(
				async () => {
					expect(await (await fetch(openedUrl)).text()).toBe("reloaded");
				},
				{ timeout: READY_TIMEOUT }
			);

			expect(openInBrowser).toHaveBeenCalledTimes(1);
		} finally {
			await stopRunningDev();
			await dev.stopped;
		}
	});

	it("opens the browser with a custom port", async ({ expect }) => {
		const port = await getPort({
			host: process.platform === "win32" ? "127.0.0.1" : "localhost",
		});
		const dev = await startLocalDev(`--open --port=${port}`);
		try {
			const openedUrl = await dev.waitForBrowserOpen();
			const url = new URL(openedUrl);
			expect(url.protocol).toBe("http:");
			expect(url.port).toBe(String(port));
			expect(openInBrowser).toHaveBeenCalledTimes(1);
		} finally {
			await stopRunningDev();
			await dev.stopped;
		}
	});

	it("opens an https URL when --local-protocol=https is used", async ({
		expect,
	}) => {
		const dev = await startLocalDev("--open --port=0 --local-protocol=https");
		try {
			const openedUrl = await dev.waitForBrowserOpen();
			const url = new URL(openedUrl);
			expect(url.protocol).toBe("https:");
			expect(Number(url.port)).toBeGreaterThan(0);
			expect(openInBrowser).toHaveBeenCalledTimes(1);
		} finally {
			await stopRunningDev();
			await dev.stopped;
		}
	});

	it.for(["0.0.0.0", "*"] as const)(
		"normalizes wildcard binding address %s to a reachable localhost URL",
		async (ip, { expect }) => {
			const dev = await startLocalDev(`--open --port=0 --ip=${ip}`);
			try {
				const openedUrl = await dev.waitForBrowserOpen();
				const url = new URL(openedUrl);
				expect(url.hostname).toBe("127.0.0.1");
				expect(openInBrowser).toHaveBeenCalledTimes(1);
				expect(await (await fetch(openedUrl)).text()).toBe("initial");
			} finally {
				await stopRunningDev();
				await dev.stopped;
			}
		}
	);
});
