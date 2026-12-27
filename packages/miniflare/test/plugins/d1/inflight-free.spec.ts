import assert from "node:assert";
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface ChildResult {
	/** Whether the stub was collected while the call was in flight */
	collected?: boolean;
	/** Whether a `FREE` completed while the call was held back in flight */
	freedWhileInFlight?: boolean;
	/** Whether the proxied call completed successfully */
	callSucceeded?: boolean;
	/** The error the proxied call rejected with, if any */
	callError?: string;
	/** Unexpected failure of the child process itself */
	childError?: string;
}

function runChild(mode: "batch" | "fetch"): Promise<ChildResult> {
	return new Promise((resolve, reject) => {
		execFile(
			process.execPath,
			["--expose-gc", path.join(__dirname, "inflight-free-child.mjs"), mode],
			{ timeout: 60_000 },
			(error, stdout, stderr) => {
				const lines = stdout.split("\n");
				for (const line of lines.reverse()) {
					if (line.startsWith("RESULT ")) {
						try {
							resolve(JSON.parse(line.slice("RESULT ".length)));
							return;
						} catch {
							// Fall through to the reject below
						}
					}
				}
				reject(
					new Error(
						`child printed no result (exit: ${error ?? "0"}):\n` +
							`stdout:\n${stdout}\nstderr:\n${stderr}`
					)
				);
			}
		);
	});
}

// While an async proxied call is in flight, Miniflare must keep the stubs the
// call names reachable, so their finalizers cannot free them on the runtime
// side before the call revives them. If the `FREE` wins the race, workerd
// fails the call, such as with `AssertionError: false == true` in the
// `Native` reviver.
async function assertCallSucceeds(mode: "batch" | "fetch") {
	const result = await runChild(mode);
	assert.strictEqual(result.childError, undefined, result.childError ?? "");
	assert.strictEqual(
		result.callSucceeded,
		true,
		`call failed: ${result.callError ?? "unknown error"} ` +
			`(stub collected: ${result.collected}, freed while in flight: ` +
			`${result.freedWhileInFlight})`
	);
}

test("an in-flight proxied call keeps its argument stubs alive (#16230)", async () => {
	await assertCallSucceeds("batch");
});

test("an in-flight proxied fetch() keeps its target stub alive (#16230)", async () => {
	await assertCallSucceeds("fetch");
});
