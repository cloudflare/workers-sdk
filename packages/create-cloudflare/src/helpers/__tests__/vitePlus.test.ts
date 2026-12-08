import { existsSync } from "node:fs";
import { join } from "node:path";
import { warn } from "@cloudflare/cli-shared-helpers";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { CancelError } from "@cloudflare/cli-shared-helpers/error";
import { readFile, readJSON, writeFile } from "helpers/files";
import {
	assertVitePlusNodeVersion,
	formatVitePlusProject,
	usesVitePlus,
	writeYarnNodeLinker,
} from "helpers/vitePlus";
import { afterEach, beforeEach, describe, test, vi } from "vitest";
import whichPMRuns from "which-pm-runs";
import { createTestContext } from "../../__tests__/helpers";
import { mockPackageManager } from "./mocks";

vi.mock("fs");
vi.mock("helpers/files");
vi.mock("which-pm-runs");
vi.mock("@cloudflare/cli-shared-helpers");
vi.mock("@cloudflare/cli-shared-helpers/command");

const ctx = createTestContext("my-project");
const templatePath = "/templates/hello-world/ts";
const remoteCtx = {
	...ctx,
	args: { ...ctx.args, template: "someone/some-template" },
	template: { ...ctx.template, id: "remote-template" },
};

function mockNodeVersion(node: string) {
	Object.defineProperty(process, "versions", {
		value: { ...process.versions, node },
		configurable: true,
	});
}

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

describe("assertVitePlusNodeVersion", () => {
	const originalVersions = process.versions;

	beforeEach(() => {
		vi.resetAllMocks();
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(readJSON).mockReturnValue({
			devDependencies: { "vite-plus": "1.8.0" },
		});
	});

	afterEach(() => {
		Object.defineProperty(process, "versions", {
			value: originalVersions,
			configurable: true,
		});
	});

	test("throws on a Node.js version that Vite+ does not support", ({
		expect,
	}) => {
		mockNodeVersion("22.17.0");

		expect(() => assertVitePlusNodeVersion(ctx, templatePath)).toThrow(
			"uses Vite+, which requires Node.js ^22.18.0 || ^24.11.0 || >=26.0.0. You are using Node.js 22.17.0."
		);
	});

	test("accepts a supported Node.js version", ({ expect }) => {
		mockNodeVersion("22.18.0");

		expect(() => assertVitePlusNodeVersion(ctx, templatePath)).not.toThrow();
	});

	test("ignores remote templates, which may pin another Vite+ release", ({
		expect,
	}) => {
		mockNodeVersion("22.16.0");

		expect(() =>
			assertVitePlusNodeVersion(remoteCtx, templatePath)
		).not.toThrow();
	});

	test("ignores templates without Vite+", ({ expect }) => {
		mockNodeVersion("22.17.0");
		vi.mocked(readJSON).mockReturnValue({ devDependencies: {} });

		expect(() => assertVitePlusNodeVersion(ctx, templatePath)).not.toThrow();
	});
});

describe("writeYarnNodeLinker", () => {
	const yarnrcPath = join(ctx.project.path, ".yarnrc.yml");

	beforeEach(() => {
		vi.resetAllMocks();
		vi.mocked(existsSync).mockImplementation(
			(path) => path.toString() !== yarnrcPath
		);
		vi.mocked(readJSON).mockReturnValue({
			devDependencies: { "vite-plus": "1.8.0" },
		});
	});

	test("configures the `node-modules` linker for Yarn 2+", ({ expect }) => {
		mockPackageManager("yarn", "4.5.0");

		writeYarnNodeLinker(ctx);

		expect(writeFile).toHaveBeenCalledWith(
			yarnrcPath,
			"nodeLinker: node-modules\n"
		);
	});

	test("keeps other settings in an existing `.yarnrc.yml`", ({ expect }) => {
		mockPackageManager("yarn", "4.5.0");
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(readFile).mockReturnValue("enableTelemetry: false\n");

		writeYarnNodeLinker(ctx);

		expect(writeFile).toHaveBeenCalledWith(
			yarnrcPath,
			"enableTelemetry: false\n\nnodeLinker: node-modules\n"
		);
	});

	test("warns about an existing Plug'n'Play linker", ({ expect }) => {
		mockPackageManager("yarn", "4.5.0");
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(readFile).mockReturnValue("nodeLinker: pnp\n");

		writeYarnNodeLinker(ctx);

		expect(writeFile).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining("Vite+ does not support Yarn's `pnp` linker.")
		);
	});

	test("keeps an existing `node-modules` linker", ({ expect }) => {
		mockPackageManager("yarn", "4.5.0");
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(readFile).mockReturnValue("nodeLinker: node-modules\n");

		writeYarnNodeLinker(ctx);

		expect(writeFile).not.toHaveBeenCalled();
		expect(warn).not.toHaveBeenCalled();
	});

	test("is a no-op for Yarn Classic", ({ expect }) => {
		mockPackageManager("yarn", "1.22.22");

		writeYarnNodeLinker(ctx);

		expect(writeFile).not.toHaveBeenCalled();
	});

	test("is a no-op for other package managers", ({ expect }) => {
		mockPackageManager("pnpm", "10.33.0");

		writeYarnNodeLinker(ctx);

		expect(writeFile).not.toHaveBeenCalled();
	});

	test("is a no-op for projects without Vite+", ({ expect }) => {
		mockPackageManager("yarn", "4.5.0");
		vi.mocked(readJSON).mockReturnValue({ devDependencies: {} });

		writeYarnNodeLinker(ctx);

		expect(writeFile).not.toHaveBeenCalled();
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

	test("formats the files C3 wrote with the detected package manager", async ({
		expect,
	}) => {
		mockPackageManager("pnpm", "10.33.0");
		const written = ["package.json", "tsconfig.json", "wrangler.jsonc"];
		vi.mocked(existsSync).mockImplementation((path) =>
			[...written, "docs"].some(
				(file) => path.toString() === join(ctx.project.path, file)
			)
		);

		await formatVitePlusProject(ctx);

		expect(runCommand).toHaveBeenCalledWith(
			["pnpm", "vp", "fmt", ...written],
			expect.objectContaining({ cwd: ctx.project.path, silent: true })
		);
	});

	test("skips projects without Vite+", async ({ expect }) => {
		mockPackageManager("npm");
		vi.mocked(readJSON).mockReturnValue({ devDependencies: {} });

		await formatVitePlusProject(ctx);

		expect(runCommand).not.toHaveBeenCalled();
	});

	test("skips third-party remote templates to avoid running their Vite config", async ({
		expect,
	}) => {
		await formatVitePlusProject(remoteCtx);

		expect(whichPMRuns).not.toHaveBeenCalled();
		expect(runCommand).not.toHaveBeenCalled();
	});

	test("formats C3's own templates downloaded with `--template`", async ({
		expect,
	}) => {
		mockPackageManager("npm");

		await formatVitePlusProject({ ...remoteCtx, args: ctx.args });

		expect(runCommand).toHaveBeenCalledWith(
			expect.arrayContaining(["vp", "fmt", "wrangler.jsonc"]),
			expect.objectContaining({ cwd: ctx.project.path })
		);
	});

	test("rethrows cancellation instead of warning", async ({ expect }) => {
		mockPackageManager("npm");
		const cancelError = new CancelError("Command cancelled", "SIGINT");
		vi.mocked(runCommand).mockRejectedValue(cancelError);

		await expect(formatVitePlusProject(ctx)).rejects.toBe(cancelError);
		expect(warn).not.toHaveBeenCalled();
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
			expect.stringMatching(
				/^Failed to format your application\. Run `npx vp fmt .*package\.json.*` to format it\.$/
			)
		);
	});
});
