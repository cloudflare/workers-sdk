import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import * as cliPackages from "@cloudflare/cli-shared-helpers/packages";
import { NpmPackageManager } from "@cloudflare/workers-utils";
import {
	mockConsoleMethods,
	runInTempDir,
	seed,
} from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, it, vi } from "vitest";
import { NextJs } from "../src/frameworks/next";
import { runAutoConfig } from "../src/run";
import { createMockContext } from "./helpers/mock-context";
import type { RawConfig } from "@cloudflare/workers-utils/config";

vi.mock("@cloudflare/cli-shared-helpers/command");

// https://github.com/cloudflare/workers-sdk/issues/17252
describe("runAutoConfig() - Next.js with OpenNext and a Worker name that differs from package.json", () => {
	runInTempDir();
	mockConsoleMethods();

	beforeEach(() => {
		vi.spyOn(cliPackages, "installPackages").mockResolvedValue();
		vi.spyOn(cliPackages, "installWrangler").mockResolvedValue();

		// Simulate `@opennextjs/cloudflare migrate`, which writes a wrangler.jsonc
		// naming the Worker after package.json and adding a service binding that
		// references the Worker itself by that name.
		vi.mocked(runCommand).mockImplementation(async (_command, opts) => {
			const cwd = opts?.cwd ?? process.cwd();
			const pkg = JSON.parse(
				readFileSync(join(cwd, "package.json"), "utf8")
			) as { name: string };
			await writeFile(
				join(cwd, "wrangler.jsonc"),
				JSON.stringify({
					$schema: "node_modules/wrangler/config-schema.json",
					main: ".open-next/worker.js",
					name: pkg.name,
					compatibility_date: "2025-03-01",
					compatibility_flags: [
						"nodejs_compat",
						"global_fetch_strictly_public",
					],
					assets: { binding: "ASSETS", directory: ".open-next/assets" },
					services: [{ binding: "WORKER_SELF_REFERENCE", service: pkg.name }],
				})
			);
			return "";
		});
	});

	it("keeps the WORKER_SELF_REFERENCE service binding pointing at the Worker being configured", async ({
		expect,
	}) => {
		const packageJson = {
			name: "solutions",
			dependencies: { next: "15.5.0" },
		};
		await seed({
			"package.json": JSON.stringify(packageJson),
			"node_modules/next/package.json": JSON.stringify({
				name: "next",
				version: "15.5.0",
			}),
		});

		// The Worker name chosen by autoconfig, e.g. from WRANGLER_CI_OVERRIDE_NAME
		// in Workers Builds, differs from the package.json name.
		await runAutoConfig(
			{
				configured: false,
				projectPath: process.cwd(),
				workerName: "cloudnative",
				framework: new NextJs({ id: "next", name: "Next.js" }),
				outputDir: ".open-next",
				packageJson,
				packageManager: NpmPackageManager,
			},
			{
				target: "wrangler",
				context: createMockContext(),
				skipConfirmations: true,
				runBuild: false,
				enableTargetCliInstallation: false,
			}
		);

		const config = JSON.parse(
			readFileSync("wrangler.jsonc", "utf8")
		) as RawConfig;
		expect(config.name).toBe("cloudnative");
		// Deploying fails with "Service binding 'WORKER_SELF_REFERENCE' references
		// Worker 'solutions' which was not found" when this still names the
		// package.json name.
		expect(config.services).toEqual([
			{ binding: "WORKER_SELF_REFERENCE", service: "cloudnative" },
		]);
	});
});
