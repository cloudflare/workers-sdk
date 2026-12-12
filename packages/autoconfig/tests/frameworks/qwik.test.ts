import { readFileSync } from "node:fs";
import * as cliCommand from "@cloudflare/cli-shared-helpers/command";
import * as cliPackages from "@cloudflare/cli-shared-helpers/packages";
import {
	NpmPackageManager,
	PnpmPackageManager,
} from "@cloudflare/workers-utils";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, it, vi } from "vitest";
import { Qwik } from "../../src/frameworks/qwik";
import { createMockContext } from "../helpers/mock-context";
import type { ConfigurationOptions } from "../../src/frameworks/framework-class";

const VITE_CONFIG = `import { qwikCity } from "@builder.io/qwik-city/vite";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [qwikCity()] });
`;

function configure(options: Partial<ConfigurationOptions> = {}) {
	return new Qwik({ id: "qwik", name: "Qwik" }).configure({
		target: "wrangler",
		projectPath: process.cwd(),
		outputDir: "dist",
		workerName: "my-qwik-app",
		workerConfig: { name: "my-qwik-app", compatibilityDate: "2026-01-01" },
		dryRun: false,
		packageManager: PnpmPackageManager,
		isWorkspaceRoot: false,
		context: createMockContext(),
		...options,
	});
}

describe("Qwik", () => {
	runInTempDir();

	beforeEach(async () => {
		vi.spyOn(cliCommand, "runCommand").mockResolvedValue("");
		vi.spyOn(cliPackages, "installPackages").mockResolvedValue();
		await seed({
			"package.json": JSON.stringify({ type: "module" }),
			"tsconfig.json": "{}",
			"vite.config.ts": VITE_CONFIG,
		});
	});

	it.for([
		{
			description: "a standalone npm project",
			packageManager: NpmPackageManager,
			isWorkspaceRoot: false,
		},
		{
			description: "a standalone pnpm project",
			packageManager: PnpmPackageManager,
			isWorkspaceRoot: false,
		},
		{
			description: "a pnpm workspace root",
			packageManager: PnpmPackageManager,
			isWorkspaceRoot: true,
		},
	])(
		"installs compatible Workers types after adding the adapter in $description",
		async ({ packageManager, isWorkspaceRoot }, { expect }) => {
			await configure({ packageManager, isWorkspaceRoot });

			expect(cliCommand.runCommand).toHaveBeenCalledExactlyOnceWith([
				packageManager.type === "pnpm" ? "pnpm" : packageManager.npx,
				"qwik",
				"add",
				"cloudflare-workers",
				"--skipConfirmation=true",
			]);
			expect(cliPackages.installPackages).toHaveBeenCalledExactlyOnceWith(
				packageManager.type,
				["@cloudflare/workers-types@^4.20251228.0"],
				{ cwd: process.cwd(), dev: true, isWorkspaceRoot }
			);
			expect(cliPackages.installPackages).toHaveBeenCalledAfter(
				cliCommand.runCommand
			);
			expect(readFileSync("vite.config.ts", "utf8")).toMatch(
				/qwikCity\(\{\s*platform\s*\}\)/
			);
		}
	);

	it("does not run setup, install packages, or change files in a dry run", async ({
		expect,
	}) => {
		await expect(configure({ dryRun: true })).resolves.toMatchObject({
			buildTool: "wrangler",
			workerConfig: { entrypoint: "./dist/_worker.js" },
		});
		expect(cliCommand.runCommand).not.toHaveBeenCalled();
		expect(cliPackages.installPackages).not.toHaveBeenCalled();
		expect(readFileSync("vite.config.ts", "utf8")).toBe(VITE_CONFIG);
	});
});
