import { describe, it } from "vitest";
import { buildMiniflareBindingOptions } from "../../dev/miniflare";
import { mockConsoleMethods } from "../helpers/mock-console";
import type { Binding } from "@cloudflare/workers-utils";
import type {
	ArtifactsEventTrigger,
	EventTrigger,
} from "@cloudflare/workers-utils/config";

const CREATED: ArtifactsEventTrigger = {
	type: "cf.artifacts.repo.created",
	filter: { namespace: "ci", repo_name: "app" },
	targets: [{ type: "workflow", workflow_name: "jobs" }],
};

function buildWorkflowOptions({
	bindings = {},
	exports,
	eventTriggers = [CREATED],
}: {
	bindings?: Record<string, Binding>;
	exports?: Parameters<typeof buildMiniflareBindingOptions>[0]["exports"];
	eventTriggers?: EventTrigger[];
}) {
	const { bindingOptions } = buildMiniflareBindingOptions(
		{
			name: "app",
			complianceRegion: undefined,
			bindings,
			queueConsumers: undefined,
			migrations: undefined,
			exports,
			tails: [],
			streamingTails: [],
			enableContainers: false,
			eventTriggers,
		},
		undefined
	);
	return {
		workflows: bindingOptions.workflows,
		workflowExports: bindingOptions.workflowExports,
	};
}

const WIDGET_CREATED: EventTrigger = {
	type: "example.widget.created",
	filter: { widget_id: "w-1" },
	targets: [{ type: "workflow", workflow_name: "jobs" }],
};

const JOBS_BINDING: Binding = {
	type: "workflow",
	name: "jobs",
	class_name: "Jobs",
};
const EXPECTED_EVENTS = [
	{
		type: "cf.artifacts.repo.created",
		filter: { namespace: "ci", repoName: "app" },
	},
];

describe("Workflow events in local dev", () => {
	const std = mockConsoleMethods();

	it("gives events to the export when a binding declares the same Workflow", ({
		expect,
	}) => {
		const options = buildWorkflowOptions({
			bindings: { JOBS: JOBS_BINDING },
			exports: { Jobs: { type: "workflow", name: "jobs" } },
		});
		expect(options.workflowExports?.Jobs.events).toEqual(EXPECTED_EVENTS);
		expect(options.workflows?.JOBS.events).toBeUndefined();
	});

	it("gives events to the first local binding when there is no export", ({
		expect,
	}) => {
		const options = buildWorkflowOptions({
			bindings: {
				REMOTE: { ...JOBS_BINDING, script_name: "another-worker" },
				JOBS: { ...JOBS_BINDING, script_name: "app" },
				JOBS_AGAIN: JOBS_BINDING,
			},
		});
		expect(options.workflows?.REMOTE.events).toBeUndefined();
		expect(options.workflows?.JOBS.events).toEqual(EXPECTED_EVENTS);
		expect(options.workflows?.JOBS_AGAIN.events).toBeUndefined();
	});

	it("leaves out events of unlisted types and notes it once", ({ expect }) => {
		const options = buildWorkflowOptions({
			exports: { Jobs: { type: "workflow", name: "jobs" } },
			eventTriggers: [CREATED, WIDGET_CREATED, WIDGET_CREATED],
		});
		expect(options.workflowExports?.Jobs.events).toEqual(EXPECTED_EVENTS);
		expect(std.warn).toContain(
			'Local development only simulates Artifacts events, so Workflows will not receive events of type "example.widget.created" locally.'
		);
		expect(std.warn.match(/example\.widget\.created/g)).toHaveLength(1);
	});

	it("rejects an unlisted event type whose target the Worker does not define", ({
		expect,
	}) => {
		expect(() =>
			buildWorkflowOptions({ eventTriggers: [WIDGET_CREATED] })
		).toThrow(
			'Event trigger "example.widget.created" targets Workflow "jobs", but that Workflow is not defined by this Worker.'
		);
	});

	it.for<{ case: string; bindings: Record<string, Binding> }>([
		{ case: "missing", bindings: {} },
		{
			case: "external",
			bindings: {
				JOBS: { ...JOBS_BINDING, script_name: "another-worker" },
			},
		},
	])("rejects a $case target like deploy does", ({ bindings }, { expect }) => {
		expect(() => buildWorkflowOptions({ bindings })).toThrow(
			'Event trigger "cf.artifacts.repo.created" targets Workflow "jobs", but that Workflow is not defined by this Worker.'
		);
	});
});
