import { existsSync } from "node:fs";
import { join } from "node:path";
import { readFile, readJSON, writeFile, writeJSON } from "helpers/files";
import {
	appendPnpmOverrides,
	writePackageManagerOverrides,
} from "helpers/packageOverrides";
import { beforeEach, describe, test, vi } from "vitest";
import whichPMRuns from "which-pm-runs";
import { createTestContext } from "../../__tests__/helpers";
import { mockPackageManager } from "./mocks";

vi.mock("fs");
vi.mock("helpers/files");
vi.mock("which-pm-runs");

const overrides = {
	vite: "npm:@voidzero-dev/vite-plus-core@8.3.8001",
	vitest: "5.1.1",
};

const ctx = createTestContext("my-project");
const pkgJsonPath = join(ctx.project.path, "package.json");
const yamlPath = join(ctx.project.path, "pnpm-workspace.yaml");

describe("writePackageManagerOverrides", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		vi.mocked(existsSync).mockImplementation(
			(path) => path.toString() === pkgJsonPath
		);
		vi.mocked(readJSON).mockReturnValue({ name: "my-project", overrides });
	});

	test("leaves `overrides` in place for npm", ({ expect }) => {
		mockPackageManager("npm");

		writePackageManagerOverrides(ctx);

		expect(writeJSON).not.toHaveBeenCalled();
		expect(writeFile).not.toHaveBeenCalled();
	});

	test("leaves `overrides` in place for bun", ({ expect }) => {
		mockPackageManager("bun");

		writePackageManagerOverrides(ctx);

		expect(writeJSON).not.toHaveBeenCalled();
		expect(writeFile).not.toHaveBeenCalled();
	});

	test("moves `overrides` to `resolutions` for yarn", ({ expect }) => {
		mockPackageManager("yarn", "4.5.0");

		writePackageManagerOverrides(ctx);

		expect(writeJSON).toHaveBeenCalledWith(pkgJsonPath, {
			name: "my-project",
			resolutions: overrides,
		});
		expect(writeFile).not.toHaveBeenCalled();
	});

	test("keeps existing yarn `resolutions` entries", ({ expect }) => {
		mockPackageManager("yarn", "4.5.0");
		vi.mocked(readJSON).mockReturnValue({
			name: "my-project",
			overrides,
			resolutions: { vitest: "5.2.0" },
		});

		writePackageManagerOverrides(ctx);

		expect(writeJSON).toHaveBeenCalledWith(pkgJsonPath, {
			name: "my-project",
			resolutions: { ...overrides, vitest: "5.2.0" },
		});
	});

	test("moves `overrides` to `pnpm-workspace.yaml` for pnpm", ({ expect }) => {
		mockPackageManager("pnpm", "10.33.0");

		writePackageManagerOverrides(ctx);

		expect(writeFile).toHaveBeenCalledWith(
			yamlPath,
			[
				"overrides:",
				`  "vite": "npm:@voidzero-dev/vite-plus-core@8.3.8001"`,
				`  "vitest": "5.1.1"`,
				"",
			].join("\n")
		);
		expect(writeJSON).toHaveBeenCalledWith(pkgJsonPath, {
			name: "my-project",
		});
	});

	test("does not touch an existing pnpm `overrides` block", ({ expect }) => {
		mockPackageManager("pnpm", "10.33.0");
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(readFile).mockReturnValue("overrides:\n  vite: 8.0.0\n");

		writePackageManagerOverrides(ctx);

		expect(writeFile).not.toHaveBeenCalled();
		expect(writeJSON).not.toHaveBeenCalled();
	});

	test("is a no-op when there are no overrides", ({ expect }) => {
		mockPackageManager("pnpm", "10.33.0");
		vi.mocked(readJSON).mockReturnValue({ name: "my-project" });

		writePackageManagerOverrides(ctx);

		expect(writeFile).not.toHaveBeenCalled();
		expect(writeJSON).not.toHaveBeenCalled();
	});

	test("skips nested npm overrides that other package managers cannot express", ({
		expect,
	}) => {
		mockPackageManager("pnpm", "10.33.0");
		vi.mocked(readJSON).mockReturnValue({
			name: "my-project",
			overrides: { foo: { bar: "1.0.0" } },
		});

		writePackageManagerOverrides(ctx);

		expect(writeFile).not.toHaveBeenCalled();
		expect(writeJSON).not.toHaveBeenCalled();
	});

	test("is a no-op for framework templates", ({ expect }) => {
		mockPackageManager("pnpm", "10.33.0");

		writePackageManagerOverrides({
			...ctx,
			template: { ...ctx.template, frameworkCli: "create-vite" },
		});

		expect(whichPMRuns).not.toHaveBeenCalled();
		expect(writeFile).not.toHaveBeenCalled();
		expect(writeJSON).not.toHaveBeenCalled();
	});
});

describe("appendPnpmOverrides", () => {
	test("appends after existing content, preserving CRLF", ({ expect }) => {
		expect(
			appendPnpmOverrides("allowBuilds:\r\n  esbuild: true\r\n", {
				vitest: "5.1.1",
			})
		).toBe(
			'allowBuilds:\r\n  esbuild: true\r\n\r\noverrides:\r\n  "vitest": "5.1.1"\r\n'
		);
	});
});
