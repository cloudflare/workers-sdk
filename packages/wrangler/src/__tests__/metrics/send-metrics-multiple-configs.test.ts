import { writeFileSync } from "node:fs";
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
import { mockConsoleMethods } from "../helpers/mock-console";
import { msw } from "../helpers/msw";
import { runWrangler } from "../helpers/run-wrangler";

// Use the real metrics config rather than the disabled stub from vitest.setup.ts
vi.mocked(getMetricsConfig).mockReset();

describe("send_metrics with several --config flags", () => {
	mockConsoleMethods();
	runInTempDir({ homedir: "foo" });

	beforeEach(() => {
		vi.stubEnv("SPARROW_SOURCE_KEY", "MOCK_KEY");
		logger.loggerLevel = "debug";
		writeMetricsConfig({
			permission: { enabled: true, date: new Date(2024, 11, 11) },
			deviceId: "f82b1f46-eb7b-4154-aa9f-ce95f23b2288",
		});
	});

	afterEach(async () => {
		await allMetricsDispatchesCompleted();
		vi.unstubAllEnvs();
		logger.resetLoggerLevel();
	});

	it("uses send_metrics from the first config", async ({ expect }) => {
		writeWranglerConfig(
			{ name: "primary", main: "index.js", send_metrics: false },
			"primary.toml"
		);
		writeWranglerConfig(
			{ name: "secondary", main: "index.js" },
			"secondary.toml"
		);
		writeFileSync("index.js", "export default {};");
		const requests = mockMetricRequest();

		await runWrangler(
			"types --include-runtime=false -c primary.toml -c secondary.toml"
		);
		await allMetricsDispatchesCompleted();

		expect(requests.events).toEqual([]);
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
