import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { FormData, Response } from "undici";
import { describe, it } from "vitest";
import { mockConsoleMethods } from "./helpers/mock-console";
import { runWrangler } from "./helpers/run-wrangler";

/**
 * Writes an upload whose entry module imports a module the upload doesn't
 * contain, the way `wrangler deploy --dry-run --outfile` serializes it.
 */
async function writeBundleWithMissingModule(path: string) {
	const workerBundle = new FormData();
	workerBundle.set(
		"metadata",
		JSON.stringify({
			main_module: "index.mjs",
			compatibility_date: "2025-01-01",
			bindings: [],
		})
	);
	workerBundle.set(
		"index.mjs",
		new File(
			[
				'import { value } from "./sibling.mjs";\nexport default { fetch() { return new Response("ok"); } };\n',
			],
			"index.mjs",
			{ type: "application/javascript+module" }
		)
	);
	await writeFile(
		path,
		Buffer.from(await new Response(workerBundle).arrayBuffer())
	);
}

describe("check startup with a failed module evaluation", () => {
	runInTempDir();
	const std = mockConsoleMethods();

	it("keeps the profile of the failed startup while failing", async ({
		expect,
	}) => {
		await writeBundleWithMissingModule("upload.bundle");

		await expect(
			runWrangler(
				"check startup --worker-bundle upload.bundle --outfile broken.cpuprofile"
			)
		).rejects.toThrow(/module evaluation/i);

		expect(existsSync("broken.cpuprofile")).toBe(true);
		expect(
			JSON.parse(readFileSync("broken.cpuprofile", "utf8")).nodes.length
		).toBeGreaterThan(0);
		expect(std.out).toContain(
			"CPU Profile of the failed startup has been written to broken.cpuprofile."
		);
	});

	it("reports the evaluation error when the profile can't be written", async ({
		expect,
	}) => {
		await writeBundleWithMissingModule("upload.bundle");

		await expect(
			runWrangler(
				"check startup --worker-bundle upload.bundle --outfile missing-dir/broken.cpuprofile"
			)
		).rejects.toThrow(/module evaluation/i);

		expect(existsSync("missing-dir/broken.cpuprofile")).toBe(false);
	});
});
