import { test } from "vitest";
import { compareWorkerNameToExportTypesMaps } from "../export-types";

test("treats a Worker with no old export types as changed", ({ expect }) => {
	expect(
		compareWorkerNameToExportTypesMaps(
			new Map([["old-name", { Api: "WorkerEntrypoint" }]]),
			new Map([["new-name", { Api: "WorkerEntrypoint" }]])
		)
	).toBe(true);
});
