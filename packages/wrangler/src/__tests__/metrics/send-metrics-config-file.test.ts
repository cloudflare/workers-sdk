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
import { mockConsoleMethods } from "../helpers/mock-console";
import { msw } from "../helpers/msw";
import { runWrangler } from "../helpers/run-wrangler";

// Use the real metrics config rather than the disabled stub from vitest.setup.ts
vi.mocked(getMetricsConfig).mockReset();

describe("reading send_metrics from the Wrangler config file", () => {
	mockConsoleMethods();
	runInTempDir({ homedir: "foo" });

	beforeEach(() => {
		vi.stubEnv("SPARROW_SOURCE_KEY", "MOCK_KEY");
		logger.loggerLevel = "debug";
		writeFileSync("index.js", "export default {};");
	});

	afterEach(async () => {
		await allMetricsDispatchesCompleted();
		vi.unstubAllEnvs();
		logger.resetLoggerLevel();
	});

	describe("with several --config flags", () => {
		beforeEach(() => {
			enableTelemetryGlobally(true);
			writeWranglerConfig(
				{ name: "primary", main: "index.js", send_metrics: false },
				"primary.toml"
			);
			writeWranglerConfig(
				{ name: "secondary", main: "index.js" },
				"secondary.toml"
			);
		});

		it("uses send_metrics from the first config", async ({ expect }) => {
			const requests = mockMetricRequest();

			await runWrangler(
				"types --include-runtime=false -c primary.toml -c secondary.toml"
			);
			await allMetricsDispatchesCompleted();

			expect(requests.events).toEqual([]);
		});

		it("uses send_metrics from the first config when the arguments are invalid", async ({
			expect,
		}) => {
			const requests = mockMetricRequest();

			await expect(
				runWrangler(
					"types --include-runtime=false -c primary.toml -c secondary.toml --not-a-real-flag"
				)
			).rejects.toThrow();
			await allMetricsDispatchesCompleted();

			expect(requests.events).toEqual([]);
		});
	});

	it("ignores a send_metrics that is not a boolean", async ({ expect }) => {
		enableTelemetryGlobally(false);
		writeFileSync("wrangler.toml", 'name = "test"\nsend_metrics = "false"\n');
		mkdirSync("functions");
		writeFileSync(
			"functions/index.ts",
			"export function onRequest() { return new Response('hi'); }"
		);
		const requests = mockMetricRequest();

		// `pages functions build` doesn't validate the config file
		await runWrangler("pages functions build --outfile=_worker.js");
		await allMetricsDispatchesCompleted();

		expect(requests.events).toEqual([]);
	});
});

function enableTelemetryGlobally(enabled: boolean) {
	writeMetricsConfig({
		permission: { enabled, date: new Date(2024, 11, 11) },
		deviceId: "f82b1f46-eb7b-4154-aa9f-ce95f23b2288",
	});
}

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
