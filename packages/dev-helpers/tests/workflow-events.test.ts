import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { describe, test, vi } from "vitest";
import {
	buildMiniflareBindingOptions,
	getMiniflareWorkerOptions,
} from "../src/miniflare-options";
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

const CREATED: EventTrigger = {
	type: "cf.artifacts.repo.created",
	filter: { namespace: "examples", repo_name: "demo" },
	targets: [{ type: "workflow", workflow_name: "jobs" }],
};
const WIDGET_CREATED: EventTrigger = {
	type: "example.widget.created",
	filter: { widget_id: "w-1" },
	targets: [{ type: "workflow", workflow_name: "jobs" }],
};
const NOTE =
	'Local development only simulates Artifacts events, so Workflows will not receive events of type "example.widget.created" locally.';

describe("Workflow events for Miniflare", () => {
	test("keeps Artifacts events and leaves out unlisted types with one note", ({
		expect,
	}) => {
		const logger = { ...createLogger(), once: { ...createLogger() } };
		const { events } = buildWorkflowExportEvents(
			[CREATED, WIDGET_CREATED, WIDGET_CREATED],
			logger
		);

		expect(events).toEqual([
			{
				type: "cf.artifacts.repo.created",
				filter: { namespace: "examples", repoName: "demo" },
			},
		]);
		expect(logger.once.warn).toHaveBeenCalledTimes(1);
		expect(logger.once.warn).toHaveBeenCalledWith(NOTE);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	test("still rejects an unlisted type whose target the Worker does not define", ({
		expect,
	}) => {
		expect(() =>
			buildWorkflowExportEvents([
				{
					...WIDGET_CREATED,
					targets: [{ type: "workflow", workflow_name: "missing" }],
				},
			])
		).toThrow(
			'Event trigger "example.widget.created" targets Workflow "missing", but that Workflow is not defined by this Worker.'
		);
	});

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

	describe("from a Wrangler configuration file, as the Workers Vitest pool loads it", () => {
		runInTempDir();

		test("notes unlisted types through the caller's logger", async ({
			expect,
		}) => {
			await seed({
				"wrangler.jsonc": JSON.stringify({
					name: "app",
					compatibility_date: "2026-11-18",
					exports: { Jobs: { type: "workflow", name: "jobs" } },
					triggers: { events: [CREATED, WIDGET_CREATED] },
				}),
			});
			const logger = createLogger();

			const { workerOptions } = getMiniflareWorkerOptions(
				"wrangler.jsonc",
				undefined,
				{ logger }
			);

			expect(workerOptions.workflowExports).toEqual({
				Jobs: {
					name: "jobs",
					events: [
						{
							type: "cf.artifacts.repo.created",
							filter: { namespace: "examples", repoName: "demo" },
						},
					],
				},
			});
			expect(logger.warn).toHaveBeenCalledWith(NOTE);
		});
	});
});
