import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, it, vi, type ExpectStatic } from "vitest";
import { sendMetricsEvent } from "../../metrics";
import {
	logPagesToWorkersForceOptOutNotice,
	maybeDelegatePagesToWorkers,
	recordPagesToWorkersDelegateFailure,
} from "../../pages/delegate-to-workers";
import { detectAgent } from "../../utils/detect-agent";
import { mockConsoleMethods } from "../helpers/mock-console";

vi.mock("../../utils/detect-agent");
vi.mock("../../metrics");

/** Create a `functions/` directory marker inside `dir`. */
function createFunctionsDir(dir: string): void {
	mkdirSync(join(dir, "functions"));
}

/** Create a named (empty) file marker inside `dir`. */
function createFile(dir: string, name: string): void {
	writeFileSync(join(dir, name), "");
}

/**
 * Assert the bounded analytics emitted for an ineligible agent command.
 *
 * @param expect - The current test's expectation API.
 * @param reason - Expected stable ineligibility reason.
 * @param forceUsed - Whether the command included `--force`.
 */
function expectIneligibleMetrics(
	expect: ExpectStatic,
	reason: string,
	forceUsed = false
): void {
	expect(sendMetricsEvent).toHaveBeenCalledWith(
		"delegate pages to workers",
		expect.objectContaining({
			result: "ineligible",
			reason,
			forceUsed,
		}),
		expect.anything()
	);
}

describe("maybeDelegatePagesToWorkers", () => {
	const std = mockConsoleMethods();

	runInTempDir();

	beforeEach(() => {
		vi.mocked(detectAgent).mockReturnValue({ isAgent: true, id: "test-agent" });
	});

	it("does not delegate (or emit telemetry) when not run by an agent", async ({
		expect,
	}) => {
		vi.mocked(detectAgent).mockReturnValue({ isAgent: false, id: null });

		const result = await maybeDelegatePagesToWorkers({
			command: "deploy",
			projectPath: process.cwd(),
		});

		expect(result).toEqual({ delegate: false });
		expect(sendMetricsEvent).not.toHaveBeenCalled();
	});

	it("records an existing Pages project as ineligible", async ({ expect }) => {
		const result = await maybeDelegatePagesToWorkers({
			command: "deploy",
			projectPath: process.cwd(),
			projectExists: true,
		});

		expect(result).toEqual({ delegate: false });
		expectIneligibleMetrics(expect, "project_exists");
	});

	it("does not delegate when the target project's existence is unknown", async ({
		expect,
	}) => {
		const result = await maybeDelegatePagesToWorkers({
			command: "deploy",
			projectPath: process.cwd(),
		});

		expect(result).toEqual({ delegate: false });
		expectIneligibleMetrics(expect, "project_existence_unknown");
	});

	it("delegates a new project even when the account already has other Pages projects", async ({
		expect,
	}) => {
		// The gate is per-project, not per-account: `projectExists: false` means
		// this specific project is new, so we delegate regardless of what else the
		// account has.
		const result = await maybeDelegatePagesToWorkers({
			command: "deploy",
			projectPath: process.cwd(),
			projectExists: false,
		});

		expect(result).toEqual({
			delegate: true,
			command: "deploy",
			agentId: "test-agent",
			deployArgs: {},
		});
	});

	it("does not delegate when a lazy projectExists resolver reports the project already exists", async ({
		expect,
	}) => {
		const result = await maybeDelegatePagesToWorkers({
			command: "create",
			projectPath: process.cwd(),
			projectExists: async () => true,
		});

		expect(result).toEqual({ delegate: false });
		expectIneligibleMetrics(expect, "project_exists");
	});

	it("delegates when a lazy projectExists resolver reports the project is new", async ({
		expect,
	}) => {
		const result = await maybeDelegatePagesToWorkers({
			command: "create",
			projectPath: process.cwd(),
			projectExists: async () => false,
		});

		expect(result).toEqual({
			delegate: true,
			command: "create",
			agentId: "test-agent",
			deployArgs: {},
		});
	});

	it("skips delegation when the projectExists lookup throws, leaving the command on Pages", async ({
		expect,
	}) => {
		const result = await maybeDelegatePagesToWorkers({
			command: "create",
			projectPath: process.cwd(),
			projectExists: async () => {
				throw new Error("boom");
			},
		});

		expect(result).toEqual({ delegate: false });
		expectIneligibleMetrics(expect, "project_existence_lookup_failed");
	});

	it("does not delegate when project has a functions directory", async ({
		expect,
	}) => {
		createFunctionsDir(process.cwd());

		const result = await maybeDelegatePagesToWorkers({
			command: "deploy",
			projectPath: process.cwd(),
		});

		expect(result).toEqual({ delegate: false });
		expectIneligibleMetrics(expect, "unsupported_feature");
	});

	const unsupportedFileMarkers: [marker: string, reason: string][] = [
		["_worker.js", "advanced-mode _worker.js"],
		["_routes.json", "_routes.json file"],
	];

	for (const [marker] of unsupportedFileMarkers) {
		it(`does not delegate when project has a ${marker}`, async ({ expect }) => {
			createFile(process.cwd(), marker);

			const result = await maybeDelegatePagesToWorkers({
				command: "deploy",
				projectPath: process.cwd(),
				projectExists: false,
			});

			expect(result).toEqual({ delegate: false });
			expectIneligibleMetrics(expect, "unsupported_feature");
		});
	}

	it("does not delegate when the assets directory has unsupported markers", async ({
		expect,
	}) => {
		const assetsDirectory = join(process.cwd(), "dist");
		mkdirSync(assetsDirectory);
		createFile(assetsDirectory, "_routes.json");

		const result = await maybeDelegatePagesToWorkers({
			command: "deploy",
			projectPath: process.cwd(),
			assetsDirectory,
		});

		expect(result).toEqual({ delegate: false });
		expectIneligibleMetrics(expect, "unsupported_feature");
	});

	for (const marker of ["_redirects", "_headers"]) {
		it(`delegates when project has a supported ${marker} file`, async ({
			expect,
		}) => {
			createFile(process.cwd(), marker);

			const result = await maybeDelegatePagesToWorkers({
				command: "deploy",
				projectPath: process.cwd(),
				projectExists: false,
			});

			expect(result).toEqual({
				delegate: true,
				command: "deploy",
				agentId: "test-agent",
				deployArgs: {},
			});
		});

		it(`delegates when the assets directory has a supported ${marker} file`, async ({
			expect,
		}) => {
			const assetsDirectory = join(process.cwd(), "dist");
			mkdirSync(assetsDirectory);
			createFile(assetsDirectory, marker);

			const result = await maybeDelegatePagesToWorkers({
				command: "deploy",
				projectPath: process.cwd(),
				assetsDirectory,
				projectExists: false,
			});

			expect(result).toEqual({
				delegate: true,
				command: "deploy",
				agentId: "test-agent",
				deployArgs: {},
				assetsDirectory,
			});
		});
	}

	it("does not delegate when Pages-only args are present", async ({
		expect,
	}) => {
		const result = await maybeDelegatePagesToWorkers({
			command: "deploy",
			projectPath: process.cwd(),
			unsupportedArgs: ["--commit-hash"],
		});

		expect(result).toEqual({ delegate: false });
		expectIneligibleMetrics(expect, "unsupported_args");
	});

	it("delegates a brand-new static deploy to Workers", async ({ expect }) => {
		const result = await maybeDelegatePagesToWorkers({
			command: "deploy",
			projectPath: process.cwd(),
			projectExists: false,
		});

		expect(result).toEqual({
			delegate: true,
			command: "deploy",
			agentId: "test-agent",
			deployArgs: {},
		});
		expect(std.out).toContain(
			"Delegating to the latest version of Cloudflare Pages, now part of Cloudflare Workers"
		);
		expect(sendMetricsEvent).toHaveBeenCalledWith(
			"delegate pages to workers",
			expect.objectContaining({ command: "deploy", result: "delegated" }),
			expect.anything()
		);
	});

	it("carries the project name across to the Workers deploy", async ({
		expect,
	}) => {
		const result = await maybeDelegatePagesToWorkers({
			command: "deploy",
			projectPath: process.cwd(),
			projectExists: false,
			projectName: "my-app",
		});

		expect(result).toEqual({
			delegate: true,
			command: "deploy",
			agentId: "test-agent",
			deployArgs: { name: "my-app" },
		});
	});

	it("carries the requested assets directory across separately from the deploy argv", async ({
		expect,
	}) => {
		const assetsDirectory = join(process.cwd(), "dist");
		mkdirSync(assetsDirectory);

		const result = await maybeDelegatePagesToWorkers({
			command: "deploy",
			projectPath: process.cwd(),
			assetsDirectory,
			projectExists: false,
			projectName: "my-app",
		});

		expect(result).toEqual({
			delegate: true,
			command: "deploy",
			agentId: "test-agent",
			deployArgs: { name: "my-app" },
			assetsDirectory,
		});
		if (!result.delegate) {
			throw new Error("Expected delegation to be actioned");
		}
		// Regression guard: forwarding `--assets` would disable autoconfig, and a
		// non-interactive agent deploy would then have no compatibility date and
		// fail validation. The directory therefore travels as `assetsDirectory`
		// (used to pin autoconfig) and must never reach the deploy argv.
		expect(result.deployArgs).not.toHaveProperty("assets");
		expect(result.deployArgs).not.toHaveProperty("path");
	});

	it("carries the Pages account across separately from the deploy argv", async ({
		expect,
	}) => {
		const result = await maybeDelegatePagesToWorkers({
			command: "deploy",
			projectPath: process.cwd(),
			projectExists: false,
			projectName: "my-app",
			accountId: "pages-account",
		});

		expect(result).toEqual({
			delegate: true,
			command: "deploy",
			agentId: "test-agent",
			deployArgs: { name: "my-app" },
			accountId: "pages-account",
		});
	});

	it("carries name and compatibility settings across on create", async ({
		expect,
	}) => {
		const result = await maybeDelegatePagesToWorkers({
			command: "create",
			projectPath: process.cwd(),
			projectExists: false,
			projectName: "my-proj",
			compatibilityDate: "2024-01-01",
			compatibilityFlags: ["nodejs_compat"],
		});

		expect(result).toEqual({
			delegate: true,
			command: "create",
			agentId: "test-agent",
			deployArgs: {
				name: "my-proj",
				compatibilityDate: "2024-01-01",
				compatibilityFlags: ["nodejs_compat"],
			},
		});
	});

	it("records a new opt-out result when --force prevents an eligible delegation", async ({
		expect,
	}) => {
		const result = await maybeDelegatePagesToWorkers({
			command: "deploy",
			projectPath: process.cwd(),
			projectExists: false,
			force: true,
		});

		expect(result).toEqual({ delegate: false, forcedOptOut: true });
		expect(sendMetricsEvent).toHaveBeenCalledWith(
			"delegate pages to workers",
			expect.objectContaining({
				command: "deploy",
				result: "eligible_forced",
			}),
			expect.anything()
		);
	});

	it("records an ineligible --force command without flagging an opt-out", async ({
		expect,
	}) => {
		const result = await maybeDelegatePagesToWorkers({
			command: "deploy",
			projectPath: process.cwd(),
			projectExists: true,
			force: true,
		});

		expect(result).toEqual({ delegate: false });
		expectIneligibleMetrics(expect, "project_exists", true);
		expect(sendMetricsEvent).not.toHaveBeenCalledWith(
			"delegate pages to workers",
			expect.objectContaining({ result: "eligible_forced" }),
			expect.anything()
		);
	});

	it("emits a one-time, deploy-specific --force notice to stdout", ({
		expect,
	}) => {
		logPagesToWorkersForceOptOutNotice("deploy");

		expect(std.out).toContain("deployed directly on Cloudflare Pages");
		expect(std.out).toContain("This is the only time you need --force");
		expect(std.out).toContain("this project now exists");
		expect(std.out).toContain("Do not pass --force on future commands");
	});

	it("emits a one-time, create-specific --force notice to stdout", ({
		expect,
	}) => {
		logPagesToWorkersForceOptOutNotice("create");

		expect(std.out).toContain("created directly on Cloudflare Pages");
		expect(std.out).toContain("This is the only time you need --force");
	});

	it("records failure and gives explicit, loop-safe --force guidance", async ({
		expect,
	}) => {
		recordPagesToWorkersDelegateFailure(
			"deploy",
			{},
			"test-agent",
			new Error("boom")
		);

		expect(std.warn).toContain("nothing was deployed");
		expect(std.warn).toContain("do not retry it unchanged");
		expect(std.warn).toContain("wrangler pages deploy --force");
		expect(sendMetricsEvent).toHaveBeenCalledWith(
			"delegate pages to workers",
			expect.objectContaining({ command: "deploy", result: "failure" }),
			expect.anything()
		);
	});

	it("gives create-specific --force guidance when a create delegation fails", async ({
		expect,
	}) => {
		recordPagesToWorkersDelegateFailure(
			"create",
			{ name: "my-proj" },
			"test-agent",
			new Error("nope")
		);

		expect(std.warn).toContain("wrangler pages project create --force");
	});
});
