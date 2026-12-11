import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { describe, it } from "vitest";

const wranglerBin = path.resolve(
	import.meta.dirname,
	"../../../bin/wrangler.js"
);

async function runWranglerWithSignal(
	signal: "SIGINT" | "SIGTERM"
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
	mkdirSync("bin");
	copyFileSync(wranglerBin, "bin/wrangler.js");
	writeFileSync(
		"mock-child-process.cjs",
		`const { EventEmitter } = require("node:events");
const childProcess = require("node:child_process");

childProcess.spawn = () => {
	const child = new EventEmitter();
	child.kill = (signal) => {
		process.nextTick(() => child.emit("exit", null, signal));
	};
	return child;
};

const originalProcessOn = process.on;
process.on = function (eventName, listener) {
	const result = originalProcessOn.call(this, eventName, listener);
	if (eventName === "${signal}") {
		setImmediate(listener);
	}
	return result;
};
`
	);

	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [
			"--require",
			path.resolve("mock-child-process.cjs"),
			path.resolve("bin/wrangler.js"),
		]);
		child.on("error", reject);
		child.on("exit", (code, childSignal) =>
			resolve({ code, signal: childSignal })
		);
	});
}

/**
 * Runs `bin/wrangler.js deploy --dry-run <secretsFileArg>` from Bash, with a
 * stand-in CLI that prints the secrets file it was given.
 *
 * On macOS, Node spawns child processes with `POSIX_SPAWN_CLOEXEC_DEFAULT`, so a
 * child receives only the file descriptors listed in its `stdio` option. The
 * launcher must therefore pass on the descriptor behind a `/dev/fd/<n>` path.
 */
async function runWranglerFromBash(
	secretsFileArg: string
): Promise<{ code: number | null; stdout: string; stderr: string }> {
	mkdirSync("bin");
	copyFileSync(wranglerBin, "bin/wrangler.js");
	mkdirSync("wrangler-dist");
	writeFileSync(
		"wrangler-dist/cli.js",
		`const fs = require("node:fs");
const args = process.argv.slice(2);
const secretsFile = args.includes("--secrets-file")
	? args[args.indexOf("--secrets-file") + 1]
	: args.find((arg) => arg.startsWith("--secrets-file=")).slice("--secrets-file=".length);
try {
	process.stdout.write(fs.readFileSync(secretsFile, "utf8"));
} catch (e) {
	process.stderr.write(\`Could not read file: \${secretsFile}\\n\${e.message}\\n\`);
	process.exitCode = 1;
}
`
	);
	return new Promise((resolve, reject) => {
		const child = spawn(
			"bash",
			[
				"-c",
				`"$0" "$1" deploy --dry-run ${secretsFileArg}`,
				process.execPath,
				path.resolve("bin/wrangler.js"),
			],
			{ stdio: ["ignore", "pipe", "pipe"] }
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => (stdout += chunk));
		child.stderr.on("data", (chunk) => (stderr += chunk));
		child.on("error", reject);
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
}

describe("Wrangler executable", () => {
	runInTempDir();

	describe.skipIf(process.platform !== "darwin")(
		"--secrets-file on macOS",
		() => {
			it("reads a regular file", async ({ expect }) => {
				writeFileSync("secrets.env", "DUMMY_SECRET=value\n");

				const result = await runWranglerFromBash("--secrets-file secrets.env");

				expect(result).toEqual({
					code: 0,
					stdout: "DUMMY_SECRET=value\n",
					stderr: "",
				});
			});

			// https://github.com/cloudflare/workers-sdk/issues/16425
			it("reads a /dev/fd path from Bash process substitution", async ({
				expect,
			}) => {
				const result = await runWranglerFromBash(
					`--secrets-file <(printf "DUMMY_SECRET=value\\n")`
				);

				expect(result).toEqual({
					code: 0,
					stdout: "DUMMY_SECRET=value\n",
					stderr: "",
				});
			});

			it("reads a /dev/fd path passed as --secrets-file=<path>", async ({
				expect,
			}) => {
				const result = await runWranglerFromBash(
					`--secrets-file=<(printf "DUMMY_SECRET=value\\n")`
				);

				expect(result).toEqual({
					code: 0,
					stdout: "DUMMY_SECRET=value\n",
					stderr: "",
				});
			});
		}
	);

	it("forwards SIGINT and exits with its shell status", async ({ expect }) => {
		const result = await runWranglerWithSignal("SIGINT");

		expect(result).toEqual({ code: 130, signal: null });
	});

	it("forwards SIGTERM and exits with its shell status", async ({ expect }) => {
		const result = await runWranglerWithSignal("SIGTERM");

		expect(result).toEqual({ code: 143, signal: null });
	});
});
