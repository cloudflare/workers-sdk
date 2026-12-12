import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { installPackages } from "@cloudflare/cli-shared-helpers/packages";
import { NpmPackageManager } from "@cloudflare/workers-utils";
import { describe, it, vi } from "vitest";
import { SvelteKit } from "../../src/frameworks/sveltekit";
import { createMockContext } from "../helpers/mock-context";

vi.mock("@cloudflare/cli-shared-helpers/command");
vi.mock("@cloudflare/cli-shared-helpers/packages");

describe("SvelteKit", () => {
	it("adds the Cloudflare adapter with `sv add` when configuring for cf", async ({
		expect,
	}) => {
		const result = await new SvelteKit({
			id: "svelte-kit",
			name: "SvelteKit",
		}).configure({
			target: "cf",
			projectPath: "/project",
			outputDir: ".svelte-kit",
			workerName: "my-sveltekit-app",
			dryRun: false,
			packageManager: NpmPackageManager,
			isWorkspaceRoot: false,
			context: createMockContext(),
		});

		expect(result).toEqual({ buildTool: "vite", workerConfig: {} });
		expect(runCommand).toHaveBeenCalledWith(
			[
				"npx",
				"sv@^1.10.0",
				"add",
				"--no-install",
				"--no-git-check",
				"sveltekit-adapter=adapter:cloudflare",
			],
			expect.objectContaining({ cwd: "/project" })
		);
		expect(installPackages).toHaveBeenCalledWith(
			"npm",
			[],
			expect.objectContaining({ cwd: "/project" })
		);
	});
});
