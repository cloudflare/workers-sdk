import { isArtifactsEventTrigger } from "@cloudflare/workers-utils/config";
import { describe, it } from "vitest";
import type { EventTrigger } from "@cloudflare/workers-utils/config";

const targets: EventTrigger["targets"] = [
	{ type: "workflow", workflow_name: "my-workflow" },
];

describe("isArtifactsEventTrigger", () => {
	it.for([
		{ type: "cf.artifacts.repo.pushed", expected: true },
		{ type: "cf.artifacts.repo.pushd", expected: false },
		{ type: "cf.example.widget.created", expected: false },
		{ type: "example.widget.created", expected: false },
	])("returns $expected for $type", ({ type, expected }, { expect }) => {
		expect(isArtifactsEventTrigger({ type, targets })).toBe(expected);
	});
});
