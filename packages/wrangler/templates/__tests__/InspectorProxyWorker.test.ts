import { describe, it, vi } from "vitest";
import { InspectorProxyWorker } from "../startDevWorker/InspectorProxyWorker";

// Regression test for https://github.com/cloudflare/workers-sdk/issues/17603
describe("InspectorProxyWorker.sendProxyControllerRequest", () => {
	it("does not retry debug-log requests through sendDebugLog when the proxy controller request fails", async ({
		expect,
	}) => {
		// Fail the first requests, then succeed, so that an unbounded retry loop
		// terminates (and the test fails with a call count) rather than hanging.
		const fetch = vi.fn(async () => {
			if (fetch.mock.calls.length <= 50) {
				throw new Error("Network connection lost.");
			}
			return new Response("ok");
		});
		const worker = new InspectorProxyWorker(
			{} as DurableObjectState,
			{
				PROXY_CONTROLLER: { fetch },
				PROXY_CONTROLLER_AUTH_SECRET: "secret",
				WRANGLER_VERSION: "0.0.0",
				DURABLE_OBJECT: {},
			} as never
		);

		await worker.sendProxyControllerRequest({
			type: "debug-log",
			args: ["hi"],
		});
		// Let any follow-up requests started by the failure handler settle
		await new Promise((resolve) => setTimeout(resolve, 50));

		// A failed debug-log request must not trigger another debug-log request
		expect(fetch).toHaveBeenCalledTimes(1);
	});
});
