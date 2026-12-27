import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, it, vi } from "vitest";

afterEach(async () => {
	await reset();
});

it("does not deliver a queue message that was sent before reset()", async ({
	expect,
}) => {
	// The consumer waits for `maxBatchTimeout` before it is called, so this
	// message is still queued when `reset()` runs
	await env.QUEUE_PRODUCER.send("sent before reset");
	await reset();

	await env.QUEUE_PRODUCER.send("sent after reset");

	// Messages are delivered in order, so once the second message has been
	// consumed, the first would already have been consumed too if `reset()` had
	// left it in the queue.
	await vi.waitFor(
		async () => {
			expect(await env.KV_NAMESPACE.get("consumed:sent after reset")).toBe(
				"true"
			);
		},
		{ timeout: 30_000, interval: 50 }
	);
	expect(await env.KV_NAMESPACE.get("consumed:sent before reset")).toBe(null);
});
