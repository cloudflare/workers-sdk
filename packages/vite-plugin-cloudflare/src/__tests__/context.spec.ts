import { test } from "vitest";
import { PluginContext } from "../context";
import type { ExportTypes } from "../export-types";
import type { ResolvedPluginConfig } from "../plugin-config";

test("disposing a preview runtime keeps the dev server's export types", async ({
	expect,
}) => {
	const sharedContext = {
		restartingDevServerCount: 0,
		tunnelHostnames: new Set<string>(),
	};
	const devContext = new PluginContext(sharedContext);
	devContext.setResolvedPluginConfig({
		type: "workers",
	} as ResolvedPluginConfig);
	const previewContext = new PluginContext(sharedContext);
	previewContext.setResolvedPluginConfig({
		type: "preview",
	} as ResolvedPluginConfig);
	const exportTypes = new Map<string, ExportTypes>([
		["worker", { Greeter: "WorkerEntrypoint" }],
	]);
	devContext.setWorkerNameToExportTypesMap(exportTypes);

	await previewContext.disposeMiniflare();

	expect(devContext.workerNameToExportTypesMap).toBe(exportTypes);
});
