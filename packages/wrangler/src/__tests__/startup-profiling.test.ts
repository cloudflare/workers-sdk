import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { afterEach, beforeEach, describe, test } from "vitest";
import { logger } from "../logger";
import { collectCLIOutput } from "./helpers/collect-cli-output";
import { mockConsoleMethods } from "./helpers/mock-console";
import { useMockIsTTY } from "./helpers/mock-istty";
import { runWrangler } from "./helpers/run-wrangler";
import { writeWorkerSource } from "./helpers/write-worker-source";

describe("wrangler check startup", () => {
	mockConsoleMethods();
	const std = collectCLIOutput();
	runInTempDir();
	const { setIsTTY } = useMockIsTTY();
	beforeEach(() => {
		setIsTTY(false);
	});
	afterEach(() => {
		logger.resetLoggerLevel();
	});

	test("generates profile for basic worker", async ({ expect }) => {
		writeWranglerConfig({ main: "index.js" });
		writeWorkerSource();

		await runWrangler("check startup");

		expect(std.out).toContain("Startup phase analysed");
		expect(std.out).toContain(
			`CPU Profile has been written to worker-startup.cpuprofile`
		);
		expect(std.out).toMatch(/Bundle: \d+\.\d{2} KiB \/ gzip: \d+\.\d{2} KiB/);
		expect(std.out).toContain("Local startup profile:");
		expect(std.out).toContain("Profile window:");
		expect(std.out).toContain("Sampled time:");
		expect(std.out).toContain("Active:");
		expect(std.out).toContain("Idle:");
		expect(std.out).toContain("Samples:");

		await expect(
			readFile("worker-startup.cpuprofile", "utf8")
		).resolves.toContain("callFrame");
	});
	test("generates profile for basic worker w/ sourcemaps", async ({
		expect,
	}) => {
		writeWranglerConfig({ main: "index.js", upload_source_maps: true });
		writeWorkerSource();

		await runWrangler("check startup");

		expect(std.out).toContain(
			`CPU Profile has been written to worker-startup.cpuprofile`
		);

		await expect(
			readFile("worker-startup.cpuprofile", "utf8")
		).resolves.toContain("callFrame");
	});
	test("--outfile works", async ({ expect }) => {
		writeWranglerConfig({ main: "index.js" });
		writeWorkerSource();

		await runWrangler("check startup --outfile worker.cpuprofile");

		expect(std.out).toContain(
			`CPU Profile has been written to worker.cpuprofile`
		);
	});
	test("--args passed through to deploy", async ({ expect }) => {
		writeWranglerConfig({ main: "index.js" });
		writeWorkerSource();

		await expect(
			runWrangler("check startup --args 'abc'")
		).rejects.toThrowErrorMatchingInlineSnapshot(
			`
			[Error: The entry-point file at "abc" was not found.

			This might mean that your entry-point file needs to be generated (which is the general case when a framework is being used).
			If that's the case please run your project's build command and try again.]
		`
		);
	});

	test("--worker-bundle is used instead of building", async ({ expect }) => {
		writeWranglerConfig({ main: "index.js" });
		writeWorkerSource();

		await runWrangler("deploy --dry-run --outfile worker.bundle");

		await expect(readFile("worker.bundle", "utf8")).resolves.toContain(
			"main_module"
		);
		await runWrangler("check startup --worker-bundle worker.bundle");
		expect(std.out).not.toContain(`Building your Worker`);

		await expect(
			readFile("worker-startup.cpuprofile", "utf8")
		).resolves.toContain("callFrame");
	});

	test("fails when module evaluation fails, but still writes the profile", async ({
		expect,
	}) => {
		writeWorkerThatFailsToStart();

		await expect(runWrangler("check startup")).rejects.toThrow(
			"Worker startup profiling failed during module evaluation (status 500)."
		);

		expect(std.out).toContain("Startup phase analysis failed");
		expect(std.out).not.toContain("Startup phase analysed");
		expect(std.out).toContain(
			"CPU Profile of the failed startup has been written to worker-startup.cpuprofile."
		);
		await expect(
			readFile("worker-startup.cpuprofile", "utf8")
		).resolves.toContain("callFrame");
	});

	test("reports the failed module evaluation when the profile can't be written", async ({
		expect,
	}) => {
		writeWorkerThatFailsToStart();

		await expect(
			runWrangler("check startup --outfile missing-dir/worker.cpuprofile")
		).rejects.toThrow(
			"Worker startup profiling failed during module evaluation (status 500)."
		);
	});

	test("pages (config file)", async ({ expect }) => {
		mkdirSync("public");
		writeFileSync("public/README.md", "This is a readme");

		mkdirSync("functions");
		writeFileSync(
			"functions/hello.js",
			`

				export async function onRequest() {
					return new Response("Hello, world!");
				}
				`
		);
		writeWranglerConfig({ pages_build_output_dir: "public" });

		await runWrangler("check startup");

		expect(std.out).toContain(`Pages project detected`);

		expect(std.out).toContain(
			`CPU Profile has been written to worker-startup.cpuprofile`
		);

		await expect(
			readFile("worker-startup.cpuprofile", "utf8")
		).resolves.toContain("callFrame");
	});

	test("pages (args)", async ({ expect }) => {
		mkdirSync("public");
		writeFileSync("public/README.md", "This is a readme");

		mkdirSync("functions");
		writeFileSync(
			"functions/hello.js",
			`

				export async function onRequest() {
					return new Response("Hello, world!");
				}
				`
		);

		await runWrangler(
			'check startup --args="--build-output-directory=public" --pages'
		);

		expect(std.out).toContain(`Pages project detected`);

		expect(std.out).toContain(
			`CPU Profile has been written to worker-startup.cpuprofile`
		);

		await expect(
			readFile("worker-startup.cpuprofile", "utf8")
		).resolves.toContain("callFrame");
	});
});

/** Writes a Worker whose top-level code throws while its module is evaluated. */
function writeWorkerThatFailsToStart() {
	writeWranglerConfig({ main: "index.js" });
	writeFileSync(
		"index.js",
		`
		const a = true;
		a();
		export default { fetch() { return new Response("ok"); } };
		`
	);
}
