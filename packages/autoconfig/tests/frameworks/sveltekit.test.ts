import { existsSync, readFileSync } from "node:fs";
import * as cliCommand from "@cloudflare/cli-shared-helpers/command";
import * as cliPackages from "@cloudflare/cli-shared-helpers/packages";
import {
	NpmPackageManager,
	PnpmPackageManager,
} from "@cloudflare/workers-utils";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, it, vi } from "vitest";
import { SvelteKit } from "../../src/frameworks/sveltekit";
import { createMockContext } from "../helpers/mock-context";
import type { ConfigurationOptions } from "../../src/frameworks/framework-class";

function configure(
	options: Partial<ConfigurationOptions> = {},
	version = "3.5.2"
) {
	const framework = new SvelteKit({ id: "svelte-kit", name: "SvelteKit" });
	vi.spyOn(framework, "frameworkVersion", "get").mockReturnValue(version);
	return framework.configure({
		target: "wrangler",
		projectPath: process.cwd(),
		outputDir: "build",
		workerName: "my-svelte-app",
		dryRun: false,
		packageManager: PnpmPackageManager,
		isWorkspaceRoot: false,
		context: createMockContext(),
		...options,
	});
}

describe("SvelteKit", () => {
	runInTempDir();

	beforeEach(async () => {
		vi.spyOn(cliCommand, "runCommand").mockResolvedValue("");
		vi.spyOn(cliPackages, "installPackages").mockResolvedValue();
		await seed({ "static/robots.txt": "User-agent: *\nAllow: /" });
	});

	it.for([NpmPackageManager, PnpmPackageManager])(
		"configures the Wrangler-compatible adapter using $type",
		async (packageManager, { expect }) => {
			await expect(configure({ packageManager })).resolves.toMatchObject({
				buildTool: "wrangler",
				workerConfig: {
					entrypoint: ".svelte-kit/cloudflare/_worker.js",
					env: { ASSETS: { type: "assets" } },
				},
				buildConfig: { assetsDirectory: ".svelte-kit/cloudflare" },
			});

			expect(cliCommand.runCommand).toHaveBeenCalledExactlyOnceWith(
				[
					...packageManager.dlx,
					"sv",
					"add",
					"--no-install",
					"--no-git-check",
					"sveltekit-adapter=adapter:cloudflare",
				],
				expect.objectContaining({
					cwd: process.cwd(),
					doneText: expect.stringContaining("sv add"),
				})
			);
			expect(cliPackages.installPackages).toHaveBeenCalledExactlyOnceWith(
				packageManager.type,
				["@sveltejs/adapter-cloudflare@^8"],
				expect.objectContaining({
					cwd: process.cwd(),
					dev: true,
					isWorkspaceRoot: false,
				})
			);
			expect(cliPackages.installPackages).toHaveBeenCalledAfter(
				cliCommand.runCommand
			);
			expect(readFileSync("static/.assetsignore", "utf8")).toBe(
				"_worker.js\n_routes.json"
			);
		}
	);

	it.for([
		{ version: "2.20.3", adapter: "@sveltejs/adapter-cloudflare@^7" },
		{ version: "3.0.0-next.0", adapter: "@sveltejs/adapter-cloudflare@^8" },
	])(
		"installs a compatible adapter for SvelteKit $version",
		async ({ version, adapter }, { expect }) => {
			await configure({ isWorkspaceRoot: true }, version);
			expect(cliPackages.installPackages).toHaveBeenCalledExactlyOnceWith(
				"pnpm",
				[adapter],
				expect.objectContaining({ dev: true, isWorkspaceRoot: true })
			);
		}
	);

	it("does not run the adapter CLI, install packages, or write files in a dry run", async ({
		expect,
	}) => {
		await expect(configure({ dryRun: true })).resolves.toMatchObject({
			workerConfig: { entrypoint: ".svelte-kit/cloudflare/_worker.js" },
		});
		expect(cliCommand.runCommand).not.toHaveBeenCalled();
		expect(cliPackages.installPackages).not.toHaveBeenCalled();
		expect(existsSync("static/.assetsignore")).toBe(false);
	});
});
