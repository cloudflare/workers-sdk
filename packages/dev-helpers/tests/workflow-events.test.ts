import { describe, test, vi } from "vitest";
import { buildMiniflareBindingOptions } from "../src/miniflare-options";
import type { EventTrigger } from "@cloudflare/workers-utils/config";

function createLogger() {
	return {
		debug: vi.fn(),
		log: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	};
}

function buildWorkflowExportEvents(
	eventTriggers: EventTrigger[],
	logger = createLogger()
) {
	const { bindingOptions } = buildMiniflareBindingOptions(
		{
			name: "app",
			complianceRegion: undefined,
			bindings: {},
			queueConsumers: undefined,
			migrations: undefined,
			exports: { Jobs: { type: "workflow", name: "jobs" } },
			tails: [],
			streamingTails: [],
			enableContainers: false,
			eventTriggers,
		},
		undefined,
		logger
	);
	return { events: bindingOptions.workflowExports?.Jobs.events, logger };
}

describe("Workflow events for Miniflare", () => {
	test("leaves out a mistyped Artifacts event type that was not validated", ({
		expect,
	}) => {
		const { events, logger } = buildWorkflowExportEvents([
			{
				type: "cf.artifacts.repo.pushd",
				targets: [{ type: "workflow", workflow_name: "jobs" }],
			},
		]);

		expect(events).toEqual([]);
		expect(logger.warn).toHaveBeenCalledWith(
			'Local development only simulates Artifacts events, so Workflows will not receive events of type "cf.artifacts.repo.pushd" locally.'
		);
	});
});
