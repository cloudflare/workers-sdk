import { existsSync } from "node:fs";
import { warn } from "@cloudflare/cli-shared-helpers";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { readJSON } from "helpers/files";
import { formatVitePlusProject, usesVitePlus } from "helpers/vitePlus";
import { beforeEach, describe, test, vi } from "vitest";
import whichPMRuns from "which-pm-runs";
import { createTestContext } from "../../__tests__/helpers";
import { mockPackageManager } from "./mocks";

vi.mock("fs");
vi.mock("helpers/files");
vi.mock("which-pm-runs");
vi.mock("@cloudflare/cli-shared-helpers");
vi.mock("@cloudflare/cli-shared-helpers/command");

const ctx = createTestContext("my-project");

describe("usesVitePlus", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		vi.mocked(existsSync).mockReturnValue(true);
	});

	test("detects `vite-plus` in devDependencies", ({ expect }) => {
		vi.mocked(readJSON).mockReturnValue({
			devDependencies: { "vite-plus": "1.8.0" },
		});

		expect(usesVitePlus(ctx.project.path)).toBe(true);
	});

	test("detects `vite-plus` in dependencies", ({ expect }) => {
		vi.mocked(readJSON).mockReturnValue({
			dependencies: { "vite-plus": "1.8.0" },
		});

		expect(usesVitePlus(ctx.project.path)).toBe(true);
	});

	test("returns false without `vite-plus`", ({ expect }) => {
		vi.mocked(readJSON).mockReturnValue({
			devDependencies: { vite: "8.0.0" },
		});

		expect(usesVitePlus(ctx.project.path)).toBe(false);
	});

	test("returns false without a package.json", ({ expect }) => {
		vi.mocked(existsSync).mockReturnValue(false);

		expect(usesVitePlus(ctx.project.path)).toBe(false);
		expect(readJSON).not.toHaveBeenCalled();
	});
});

describe("formatVitePlusProject", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(readJSON).mockReturnValue({
			devDependencies: { "vite-plus": "1.8.0" },
		});
	});

	test("runs `vp fmt` with the detected package manager", async ({
		expect,
	}) => {
		mockPackageManager("pnpm", "10.33.0");

		await formatVitePlusProject(ctx);

		expect(runCommand).toHaveBeenCalledWith(
			["pnpm", "vp", "fmt"],
			expect.objectContaining({ cwd: ctx.project.path, silent: true })
		);
	});

	test("skips projects without Vite+", async ({ expect }) => {
		mockPackageManager("npm");
		vi.mocked(readJSON).mockReturnValue({ devDependencies: {} });

		await formatVitePlusProject(ctx);

		expect(runCommand).not.toHaveBeenCalled();
	});

	test("skips framework templates", async ({ expect }) => {
		await formatVitePlusProject({
			...ctx,
			template: { ...ctx.template, frameworkCli: "create-vite" },
		});

		expect(whichPMRuns).not.toHaveBeenCalled();
		expect(runCommand).not.toHaveBeenCalled();
	});

	test("warns instead of failing when formatting fails", async ({ expect }) => {
		mockPackageManager("npm");
		vi.mocked(runCommand).mockRejectedValue(new Error("boom"));

		await expect(formatVitePlusProject(ctx)).resolves.toBeUndefined();
		expect(warn).toHaveBeenCalledWith(
			"Failed to format your application. Run `npx vp fmt` to format it."
		);
	});
});
