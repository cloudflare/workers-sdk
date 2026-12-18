import { mkdir, readFile, writeFile } from "node:fs/promises";
import * as cliPackages from "@cloudflare/cli-shared-helpers/packages";
import { NpmPackageManager } from "@cloudflare/workers-utils";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { describe, it, vi } from "vitest";
import { Waku } from "../../src/frameworks/waku";
import { createMockContext } from "../helpers/mock-context";

describe("Waku framework configure()", () => {
	runInTempDir();

	it.for([
		[
			"1.0.0-alpha.10",
			"import.meta.glob('./**/*.{tsx,ts}', { base: './pages' })",
		],
		["1.0.0-beta.0", "import.meta.glob('./pages/**/*.{tsx,ts}')"],
		["1.0.0-rc.6", "import.meta.glob('./pages/**/*.{tsx,ts}')"],
	])(
		"writes the page glob for Waku %s",
		async ([version, glob], { expect }) => {
			vi.spyOn(cliPackages, "installPackages").mockImplementation(
				async () => {}
			);
			await mkdir("src");
			await writeFile(
				"waku.config.ts",
				`import { defineConfig } from "waku/config";
export default defineConfig({ vite: { plugins: [] } });`
			);

			const projectPath = process.cwd();
			const framework = new Waku({ id: "waku", name: "Waku" });
			vi.spyOn(framework, "frameworkVersion", "get").mockReturnValue(version);
			await framework.configure({
				target: "wrangler",
				projectPath,
				outputDir: "dist/public",
				workerName: "my-waku-app",
				dryRun: false,
				packageManager: NpmPackageManager,
				isWorkspaceRoot: false,
				context: createMockContext(),
			});

			const server = await readFile("src/waku.server.tsx", "utf8");
			expect(server).toContain(`fsRouter(${glob})`);
		}
	);
});
