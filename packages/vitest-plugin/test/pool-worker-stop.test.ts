import { describe, it, vi } from "vitest";
import { CloudflarePoolWorker } from "../src/pool/cloudflare-pool-worker";
import { structuredSerializableStringify } from "../src/pool/index";
import type { Logger } from "@cloudflare/workers-utils";
import type { PoolOptions } from "vitest/node";

vi.mock("../src/pool/index", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/pool/index")>()),
	// The fake Vitest below has no `distPath` to read a version from
	assertCompatibleVitestVersion: vi.fn(),
}));

/**
 * A stand-in for the Miniflare WebSocket that keeps delivering messages after
 * `close()` is called, like a real one does while the close handshake is in flight.
 */
class FakeSocket extends EventTarget {
	close = vi.fn();
	send = vi.fn();
}

function createStartedWorker() {
	const worker = new CloudflarePoolWorker(
		{ project: {} } as unknown as PoolOptions,
		{},
		{} as Logger
	);
	const socket = new FakeSocket();
	// `start()` needs a real Miniflare instance, so set up what it would have
	Object.assign(worker, { socket, parsedPoolOptions: { moduleRules: [] } });
	return { worker, socket };
}

describe("CloudflarePoolWorker", () => {
	it("ignores a module fetch that arrives after stop()", async ({ expect }) => {
		const { worker, socket } = createStartedWorker();
		const received = vi.fn();
		worker.on("message", received);

		await worker.stop();

		// Listeners throw inside `dispatchEvent()` asynchronously, as they do in a
		// real socket, so capture whatever is thrown on the process
		const uncaught: unknown[] = [];
		const onUncaught = (err: unknown) => uncaught.push(err);
		process.on("uncaughtException", onUncaught);
		try {
			socket.dispatchEvent(
				Object.assign(new Event("message"), {
					data: structuredSerializableStringify({
						t: "q",
						m: "fetch",
						a: ["/some-module.ts", "web"],
						i: "request-1",
					}),
				})
			);
			await new Promise((resolve) => setImmediate(resolve));
		} finally {
			process.off("uncaughtException", onUncaught);
		}

		expect(uncaught).toEqual([]);
		expect(received).not.toHaveBeenCalled();
		expect(socket.send).not.toHaveBeenCalled();
	});
});
