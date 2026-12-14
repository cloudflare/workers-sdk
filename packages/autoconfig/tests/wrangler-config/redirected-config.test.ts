import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { removeDir } from "@cloudflare/workers-utils";
import { afterEach, describe, it, vi } from "vitest";
import { migrate } from "./migrate-helpers";

vi.mock("@cloudflare/cli-shared-helpers/packages", () => ({
	installPackages: vi.fn(),
}));

const temporaryDirectories: string[] = [];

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
	for (const directory of temporaryDirectories.splice(0)) {
		await removeDir(directory);
	}
});

// https://github.com/cloudflare/workers-sdk/issues/17643
describe("migrating a Wrangler config that a deploy redirect completes", () => {
	it("does not report a complete migration when the Worker has no entry point or assets", async ({
		expect,
	}) => {
		// A framework build (e.g. Blume with the Astro adapter) writes the Worker
		// entry point and assets directory to `dist/server/wrangler.json`, and
		// redirects Wrangler to it. The project's own `wrangler.json` has neither.
		const cwd = await createProject({
			"package.json": JSON.stringify({ devDependencies: { cf: "1.0.0" } }),
			"wrangler.json": JSON.stringify({
				compatibility_date: "2026-12-01",
				name: "docs-worker",
				preview_urls: true,
				workers_dev: false,
			}),
			".wrangler/deploy/config.json": JSON.stringify({
				configPath: "../../dist/server/wrangler.json",
			}),
			"dist/server/wrangler.json": JSON.stringify({
				assets: { directory: "../client" },
				compatibility_date: "2026-12-01",
				main: "blume-worker.mjs",
				name: "docs-worker",
			}),
		});

		const result = await migrate(path.join(cwd, "wrangler.json"), {
			bundler: "wrangler",
			installDependencies: false,
		});

		// The generated `cloudflare.config.ts` has no `main` or `assets`, so
		// `cf build` fails with "Missing entry-point to Worker script or to
		// assets directory". The migration must say so instead of completing.
		expect(result.status).toBe("needs-intervention");
		expect(result.followUps.some(({ blocking }) => blocking)).toBe(true);
	});
});
