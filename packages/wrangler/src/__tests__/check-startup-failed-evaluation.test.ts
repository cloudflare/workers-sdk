import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { FormData, Response } from "undici";
import { beforeEach, describe, it, vi } from "vitest";
import { mockConsoleMethods } from "./helpers/mock-console";
import { runWrangler } from "./helpers/run-wrangler";

// The spinner writes straight to the stream, so record the message it would end on.
const spinner = vi.hoisted(() => ({ endMessages: [] as string[] }));
vi.mock(
	"@cloudflare/cli-shared-helpers/interactive",
	async (importOriginal) => {
		const original =
			await importOriginal<
				typeof import("@cloudflare/cli-shared-helpers/interactive")
			>();
		return {
			...original,
			spinnerWhile: async (opts: {
				promise: Promise<unknown> | (() => Promise<unknown>);
				endMessage?: string | (() => string);
			}) => {
				try {
					return await (typeof opts.promise === "function"
						? opts.promise()
						: opts.promise);
				} finally {
					const message =
						typeof opts.endMessage === "function"
							? opts.endMessage()
							: opts.endMessage;
					spinner.endMessages.push(message ?? "");
				}
			},
		};
	}
);

/**
 * Writes an upload whose entry module imports a module the upload doesn't
 * contain, the way `wrangler deploy --dry-run --outfile` serializes it.
 */
async function writeBundleWithMissingModule(
	path: string,
	includeSibling = false
) {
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
	if (includeSibling) {
		workerBundle.set(
			"sibling.mjs",
			new File(["export const value = 1;\n"], "sibling.mjs", {
				type: "application/javascript+module",
			})
		);
	}
	await writeFile(
		path,
		Buffer.from(await new Response(workerBundle).arrayBuffer())
	);
}

describe("check startup with a failed module evaluation", () => {
	runInTempDir();
	const std = mockConsoleMethods();
	beforeEach(() => {
		spinner.endMessages.length = 0;
	});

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

	it("doesn't end the spinner on the success message when it fails", async ({
		expect,
	}) => {
		await writeBundleWithMissingModule("upload.bundle");

		await expect(
			runWrangler(
				"check startup --worker-bundle upload.bundle --outfile broken.cpuprofile"
			)
		).rejects.toThrow(/module evaluation/i);

		expect(spinner.endMessages).toHaveLength(1);
		expect(spinner.endMessages[0]).not.toContain("Startup phase analysed");
		expect(spinner.endMessages[0]).toContain("failed");
	});

	it("ends the spinner on the success message when the modules evaluate", async ({
		expect,
	}) => {
		await writeBundleWithMissingModule("upload.bundle", true);

		await runWrangler(
			"check startup --worker-bundle upload.bundle --outfile worker.cpuprofile"
		);

		expect(spinner.endMessages).toHaveLength(1);
		expect(spinner.endMessages[0]).toContain("Startup phase analysed");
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
