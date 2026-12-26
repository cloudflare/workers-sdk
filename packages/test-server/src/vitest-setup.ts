/**
 * Set up by the `trackUsage()` Vitest plugin in every test file: test
 * servers track usage unless they opt out, each test counts from zero, and
 * its usage is recorded in its result's `meta.usage`.
 *
 * `server.reset()`, `server.close()` and an update that stops tracking wait
 * for usage to settle and keep it, so an `afterEach()` reset or a server
 * closed by the test does not lose it.
 *
 * Usage is counted per server, not per test, so concurrent tests
 * (`test.concurrent`) get no usage: their counts would mix.
 */
import { afterEach, beforeEach, inject } from "vitest";
import { usageTracking } from "./usage-tracking";
import type { TestServerUsage } from "./test-server";

const tracking = usageTracking();
tracking.recording = true;
tracking.settle = inject("@cloudflare/test-server/usage");

beforeEach(async ({ task }) => {
	if (task.concurrent) {
		return;
	}
	tracking.handedOver = [];
	await Promise.all(
		[...tracking.servers]
			.filter((server) => server.isTracking())
			.map((server) => server.clearUsage())
	);
});

afterEach(async ({ task }) => {
	if (task.concurrent) {
		return;
	}
	const servers = [...tracking.servers].filter((server) => server.isTracking());
	const usages = await Promise.all(
		servers.map((server) => server.getUsage(tracking.settle))
	);
	usages.push(...tracking.handedOver);
	tracking.handedOver = [];
	if (usages.length > 0) {
		task.meta.usage = merge(usages);
	}
});

/** Sum usage from several servers per Worker and meter. */
function merge(usages: TestServerUsage[]): TestServerUsage {
	const merged: TestServerUsage = {};
	for (const usage of usages) {
		for (const [worker, meters] of Object.entries(usage)) {
			const into = (merged[worker] ??= {});
			for (const [meter, quantity] of Object.entries(meters)) {
				into[meter] = (into[meter] ?? 0) + quantity;
			}
		}
	}
	return merged;
}
