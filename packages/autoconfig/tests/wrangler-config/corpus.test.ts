import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { globSync } from "tinyglobby";
import { describe, it } from "vitest";
import { planWranglerMigration } from "../../src/wrangler-config/migrate";
import { getSyntaxErrors } from "./test-helpers";
import type { ExpectStatic } from "vitest";

const REPOSITORY_ROOT = path.resolve(__dirname, "../../../..");
const WRANGLER_CONFIG_PATHS = globSync(
	["**/wrangler.json", "**/wrangler.jsonc", "**/wrangler.toml"],
	{
		cwd: REPOSITORY_ROOT,
		ignore: [
			"**/.git/**",
			"**/.wrangler/**",
			"**/build/**",
			"**/dist/**",
			"**/node_modules/**",
			"packages/wrangler/wrangler.toml",
		],
	}
).sort();
const BUNDLERS = ["vite", "wrangler"] as const satisfies string[];
const MIGRATION_GUARD = `throw new Error("Migration incomplete. Resolve every cf migrate TODO in \`cloudflare.config.ts\`.");`;

function assertGeneratedConfig(source: string, expect: ExpectStatic): void {
	expect(getSyntaxErrors(source)).toEqual([]);
	expect(source).not.toContain("[object Object]");
}

describe("Wrangler configuration corpus", () => {
	runInTempDir();

	it("discovers the repository corpus", ({ expect }) => {
		expect(WRANGLER_CONFIG_PATHS.length).toBeGreaterThan(100);
	});

	it.for(WRANGLER_CONFIG_PATHS)(
		"migrates %s",
		async (configPath, { expect }) => {
			const sourcePath = path.join(REPOSITORY_ROOT, configPath);
			const source = await readFile(sourcePath, "utf8");

			for (const bundler of BUNDLERS) {
				const projectDirectory = path.join(process.cwd(), bundler);
				const targetConfigPath = path.join(
					projectDirectory,
					path.basename(configPath)
				);
				await mkdir(projectDirectory, { recursive: true });
				await writeFile(targetConfigPath, source);

				const { cloudflareConfig, wranglerConfig, result } =
					await planWranglerMigration(
						targetConfigPath,
						{},
						bundler,
						undefined,
						true
					);
				const hasBlockingFollowUp = result.followUps.some(
					({ blocking }) => blocking
				);

				expect(result.status).toBe(
					hasBlockingFollowUp ? "needs-intervention" : "complete"
				);
				expect(cloudflareConfig.includes(MIGRATION_GUARD)).toBe(
					hasBlockingFollowUp
				);
				assertGeneratedConfig(cloudflareConfig, expect);
				if (wranglerConfig !== null) {
					assertGeneratedConfig(wranglerConfig, expect);
				}
			}
		}
	);
});
