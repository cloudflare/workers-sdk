import { existsSync } from "node:fs";
import { join } from "node:path";
import { readFile, readJSON, writeFile, writeJSON } from "helpers/files";
import {
	appendYamlBlock,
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

	test("mirrors the `vite` override as a direct dependency for bun", ({
		expect,
	}) => {
		mockPackageManager("bun", "1.3.0");
		vi.mocked(readJSON).mockReturnValue({
			name: "my-project",
			devDependencies: { wrangler: "^4", "vite-plus": "1.8.0" },
			overrides,
		});

		writePackageManagerOverrides(ctx);

		expect(writeJSON).toHaveBeenCalledWith(pkgJsonPath, {
			name: "my-project",
			devDependencies: {
				vite: overrides.vite,
				"vite-plus": "1.8.0",
				wrangler: "^4",
			},
			overrides,
		});
		expect(writeFile).not.toHaveBeenCalled();
	});

	test("keeps an existing direct `vite` dependency for bun", ({ expect }) => {
		mockPackageManager("bun", "1.3.0");
		vi.mocked(readJSON).mockReturnValue({
			name: "my-project",
			devDependencies: { vite: "8.0.0" },
			overrides,
		});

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

	test("moves `overrides` to `package.json#pnpm.overrides` before pnpm 10.5.1", ({
		expect,
	}) => {
		mockPackageManager("pnpm", "9.15.0");
		vi.mocked(readJSON).mockReturnValue({
			name: "my-project",
			overrides,
			pnpm: {
				onlyBuiltDependencies: ["esbuild"],
				overrides: { vitest: "5.2.0" },
			},
		});

		writePackageManagerOverrides(ctx);

		expect(writeJSON).toHaveBeenCalledWith(pkgJsonPath, {
			name: "my-project",
			pnpm: {
				onlyBuiltDependencies: ["esbuild"],
				overrides: { ...overrides, vitest: "5.2.0" },
			},
		});
		expect(writeFile).not.toHaveBeenCalled();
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

	test("is a no-op for third-party remote templates", ({ expect }) => {
		mockPackageManager("yarn", "1.22.22");
		vi.mocked(readJSON).mockReturnValue({
			name: "my-project",
			dependencies: { lodash: "^4.17.21" },
			overrides: { lodash: "$lodash" },
		});

		writePackageManagerOverrides({
			...ctx,
			args: { ...ctx.args, template: "someone/some-template" },
			template: { ...ctx.template, id: "remote-template" },
		});

		expect(whichPMRuns).not.toHaveBeenCalled();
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

describe("appendYamlBlock", () => {
	test("creates a new file", ({ expect }) => {
		expect(appendYamlBlock("", ["nodeLinker: node-modules"])).toBe(
			"nodeLinker: node-modules\n"
		);
	});

	test("appends after existing content, preserving CRLF", ({ expect }) => {
		expect(
			appendYamlBlock("allowBuilds:\r\n  esbuild: true\r\n", [
				"overrides:",
				'  "vitest": "5.1.1"',
			])
		).toBe(
			'allowBuilds:\r\n  esbuild: true\r\n\r\noverrides:\r\n  "vitest": "5.1.1"\r\n'
		);
	});
});
