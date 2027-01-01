import { describe, it } from "vitest";
import { InspectorProxyWorker } from "../startDevWorker/InspectorProxyWorker";

type FetchProxyController = (
	url: string,
	init: { body: string }
) => Promise<Response>;

function createInspectorProxyWorker(fetch: FetchProxyController) {
	return new InspectorProxyWorker(
		{} as never,
		{
			PROXY_CONTROLLER: { fetch },
			PROXY_CONTROLLER_AUTH_SECRET: "secret",
			WRANGLER_VERSION: "0.0.0-test",
		} as never
	);
}

describe("InspectorProxyWorker", () => {
	it("does not retry a failed debug-log request to the ProxyController forever", async ({
		expect,
	}) => {
		// Regression test for https://github.com/cloudflare/workers-sdk/issues/17603:
		// `sendProxyControllerRequest()` reported its own failures with
		// `sendDebugLog()`, which is itself a `sendProxyControllerRequest()`, so a
		// ProxyController request that kept failing re-entered itself in a tight loop.
		let requests = 0;

		const worker = createInspectorProxyWorker(async () => {
			requests++;

			// Yield to the event loop so that a runaway loop cannot starve the
			// timers this test waits on.
			await new Promise((resolve) => setTimeout(resolve, 0));

			// Let a runaway loop finish so that the test run can end.
			if (requests >= 20) {
				return new Response(null, { status: 204 });
			}

			throw new Error("Network connection lost.");
		});

		worker.sendDebugLog("hello");

		await new Promise((resolve) => setTimeout(resolve, 100));

		expect(requests).toBe(1);
	});

	it("reports a failed request that is not a debug log", async ({ expect }) => {
		const bodies: string[] = [];
		let requests = 0;

		const worker = createInspectorProxyWorker(async (_url, init) => {
			bodies.push(String(init.body));
			requests++;

			if (requests === 1) {
				throw new Error("Network connection lost.");
			}

			return new Response(null, { status: 204 });
		});

		await worker.sendProxyControllerRequest({
			type: "runtime-websocket-error",
			error: { message: "boom" },
		});

		// The report is sent without being awaited.
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(requests).toBe(2);

		const report = JSON.parse(bodies[1]) as {
			type: string;
			args: [string, { message: string }];
		};
		expect(report.type).toBe("debug-log");
		expect(report.args[0]).toBe("FAILED TO SEND PROXY CONTROLLER REQUEST");
		expect(report.args[1].message).toBe("Network connection lost.");
	});
});
