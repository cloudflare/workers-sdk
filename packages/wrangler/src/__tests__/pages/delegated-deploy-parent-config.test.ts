import { mkdirSync, writeFileSync } from "node:fs";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, it, vi } from "vitest";
import { runDeployCommandHandler } from "../../deploy";
import { runPagesToWorkersDeploy } from "../../pages/run-workers-deploy";
import type { PagesToWorkersDelegateResult } from "../../pages/delegate-to-workers";

const mocks = vi.hoisted(() => ({
	runDeployCommandHandler: vi.fn(async () => {}),
}));

vi.mock("../../deploy", () => ({
	runDeployCommandHandler: mocks.runDeployCommandHandler,
}));

vi.mock("../../experimental-flags", () => ({
	run: async (_flags: unknown, callback: () => Promise<void>) => {
		await callback();
	},
}));

vi.mock("../../pages/delegate-to-workers", () => ({
	recordPagesToWorkersDelegateFailure: vi.fn(),
	recordPagesToWorkersDelegateSuccess: vi.fn(),
}));

// This uses the real `readConfig`, so it covers which config file the delegated
// deploy picks up from the file system.
describe("Pages-to-Workers delegated deploy config discovery", () => {
	runInTempDir();

	const delegation: Extract<PagesToWorkersDelegateResult, { delegate: true }> =
		{
			delegate: true,
			command: "create",
			agentId: "test-agent",
			deployArgs: { name: "demo-pages" },
		};

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("ignores a Workers config in a parent folder of the project", async ({
		expect,
	}) => {
		// An unrelated Worker lives in the parent folder.
		writeFileSync(
			"wrangler.jsonc",
			JSON.stringify({
				name: "worker-a",
				main: "src/index.ts",
				compatibility_date: "2026-12-01",
			})
		);
		mkdirSync("site");
		writeFileSync("site/index.html", "<h1>hi</h1>");
		process.chdir("site");

		await runPagesToWorkersDeploy(delegation);

		expect(runDeployCommandHandler).toHaveBeenCalledTimes(1);
		const [, options] = mocks.runDeployCommandHandler.mock
			.calls[0] as unknown as [
			unknown,
			{ config: { configPath?: string; main?: string; name?: string } },
		];
		expect(options.config.configPath).toBeUndefined();
		expect(options.config.main).toBeUndefined();
	});
});
