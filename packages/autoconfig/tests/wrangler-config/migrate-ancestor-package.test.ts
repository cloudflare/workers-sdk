import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installPackages } from "@cloudflare/cli-shared-helpers/packages";
import { afterEach, describe, it, vi } from "vitest";
import { migrate } from "./migrate-helpers";

const temporaryDirectories: string[] = [];

vi.mock("@cloudflare/cli-shared-helpers/packages", () => ({
	installPackages: vi.fn(),
}));

async function createProject(files: Record<string, string>): Promise<string> {
	const directory = await mkdtemp(path.join(tmpdir(), "wrangler-to-cf-"));
	temporaryDirectories.push(directory);

	for (const [filePath, contents] of Object.entries(files)) {
		const absolutePath = path.join(directory, filePath);
		await mkdir(path.dirname(absolutePath), { recursive: true });
		await writeFile(absolutePath, contents);
	}

	return directory;
}

afterEach(async () => {
	vi.clearAllMocks();
	for (const directory of temporaryDirectories.splice(0)) {
		await rm(directory, { force: true, recursive: true });
	}
});

describe("migrating a Worker whose package.json is in an ancestor directory", () => {
	it("reports the skipped dependency install without adding the migration guard to cloudflare.config.ts", async ({
		expect,
	}) => {
		// Reproduces https://github.com/cloudflare/workers-sdk/issues/17739
		const cwd = await createProject({
			"package.json": JSON.stringify({ name: "parent-project" }),
			"worker/wrangler.json": JSON.stringify({
				compatibility_date: "2026-09-23",
				name: "example-worker",
			}),
		});

		const result = await migrate(path.join(cwd, "worker/wrangler.json"));

		expect(vi.mocked(installPackages)).not.toHaveBeenCalled();
		// The follow-up is still reported to the caller...
		expect(result.followUps).toMatchObject([{ code: "cf-install-skipped" }]);
		// ...but nothing in cloudflare.config.ts needs editing, so it must not be guarded.
		const cloudflareConfig = await readFile(
			path.join(cwd, "worker/cloudflare.config.ts"),
			"utf8"
		);
		expect(cloudflareConfig).not.toContain("Migration incomplete");
		expect(cloudflareConfig).not.toContain("throw new Error");
		expect(result.followUps).toMatchObject([{ blocking: false }]);
		expect(result.status).toBe("complete");
	});
});
