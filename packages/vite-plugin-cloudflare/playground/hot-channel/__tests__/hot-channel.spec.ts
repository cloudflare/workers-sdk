import { describe, test, vi } from "vitest";
import {
	getTextResponse,
	isBuild,
	page,
	serverLogs,
	viteTestUrl,
	WAIT_FOR_OPTIONS,
} from "../../__test-utils__";

describe.runIf(!isBuild)("hot-channel", () => {
	test("receives custom events sent from the dev server to the Worker", async ({
		expect,
	}) => {
		await page.goto(viteTestUrl);
		expect(serverLogs.info.join()).toContain("__server-event-data-received__");
	});

	test("receives custom events sent from the Worker module scope to the dev server", async ({
		expect,
	}) => {
		await page.goto(viteTestUrl);
		expect(serverLogs.info.join()).toContain(
			"__worker-module-event-data-received__"
		);
	});

	test("receives custom events sent from the Worker request scope to the dev server", async ({
		expect,
	}) => {
		await page.goto(viteTestUrl);
		expect(serverLogs.info.join()).toContain(
			"__worker-request-event-data-received__"
		);
	});

	// https://github.com/cloudflare/workers-sdk/issues/16251
	test("receives custom events sent from the Worker request scope when the response body is empty", async ({
		expect,
	}) => {
		await getTextResponse("/empty-response");
		await vi.waitFor(() => {
			for (let i = 0; i < 5; i++) {
				expect(serverLogs.info.join()).toContain(
					`__worker-empty-response-event-data-${i}-received__`
				);
			}
		}, WAIT_FOR_OPTIONS);
	});
});
