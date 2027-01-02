import { mkdirSync, writeFileSync } from "node:fs";
import {
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { logger } from "../../logger";
import {
	getMetricsConfig,
	writeMetricsConfig,
} from "../../metrics/metrics-config";
import { allMetricsDispatchesCompleted } from "../../metrics/metrics-dispatcher";
import { endEventLoop } from "../helpers/end-event-loop";
import { mockConsoleMethods } from "../helpers/mock-console";
import { msw } from "../helpers/msw";
import { runWrangler } from "../helpers/run-wrangler";

// Use the real metrics config rather than the disabled stub from vitest.setup.ts
vi.mocked(getMetricsConfig).mockReset();

describe("send_metrics in the Wrangler config file (#17939)", () => {
	const std = mockConsoleMethods();
	runInTempDir({ homedir: "foo" });

	beforeEach(() => {
		vi.stubEnv("SPARROW_SOURCE_KEY", "MOCK_KEY");
		logger.loggerLevel = "debug";
		writeMetricsConfig({
			permission: { enabled: true, date: new Date(2024, 11, 11) },
			deviceId: "f82b1f46-eb7b-4154-aa9f-ce95f23b2288",
		});
		mkdirSync("functions");
		writeFileSync(
			"functions/index.ts",
			"export function onRequest() { return new Response('hi'); }"
		);
	});

	afterEach(async () => {
		await allMetricsDispatchesCompleted();
		await endEventLoop();
		vi.unstubAllEnvs();
		logger.resetLoggerLevel();
	});

	it("sends events from `pages functions build` when send_metrics is not set", async ({
		expect,
	}) => {
		writeWranglerConfig({});
		const requests = mockMetricRequest();

		await runWrangler("pages functions build --outfile=_worker.js");
		await allMetricsDispatchesCompleted();

		expect(requests.events).toContain("build pages functions");
	});

	it("sends no events from `pages functions build` when send_metrics is false", async ({
		expect,
	}) => {
		writeWranglerConfig({ send_metrics: false });
		const requests = mockMetricRequest();

		await runWrangler("pages functions build --outfile=_worker.js");
		await allMetricsDispatchesCompleted();

		expect(requests.events).toEqual([]);
		expect(std.debug).not.toContain("Metrics dispatcher: Posting data");
	});
});

function mockMetricRequest() {
	const requests = { events: [] as string[] };
	msw.use(
		http.post(`*/event`, async ({ request }) => {
			const body = (await request.json()) as { event: string };
			requests.events.push(body.event);
			return HttpResponse.json({}, { status: 200 });
		})
	);
	return requests;
}
