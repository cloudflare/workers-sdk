import childProcess from "node:child_process";
import { PassThrough } from "node:stream";
import { Runtime } from "miniflare";
import { test, vi } from "vitest";

async function startRuntime() {
	const stdin = new PassThrough();
	const stdout = new PassThrough();
	const stderr = new PassThrough();
	const control = new PassThrough();
	const child = new childProcess.ChildProcess();
	const kill = vi.fn(() => child.emit("exit", null, "SIGKILL"));
	const processWithStdio = Object.assign(child, {
		stdin,
		stdout,
		stderr,
		stdio: [stdin, stdout, stderr, control],
		kill,
	});
	stdin.on("finish", () => {
		control.end('{"event":"listen","socket":"entry","port":8787}\n');
	});
	const spawn = vi
		.spyOn(childProcess, "spawn")
		.mockReturnValue(processWithStdio);
	const runtime = new Runtime();
	const onUnexpectedWorkerdExit = vi.fn();
	try {
		await runtime.updateConfig(
			Buffer.alloc(0),
			{
				entryAddress: "127.0.0.1:8787",
				loopbackAddress: "127.0.0.1:1234",
				requiredSockets: ["entry"],
				onUnexpectedWorkerdExit,
			},
			[],
			new AbortController().signal
		);
	} finally {
		spawn.mockRestore();
	}
	return { child, kill, runtime, onUnexpectedWorkerdExit };
}

test.for([
	{ code: 23, signal: null },
	{ code: null, signal: "SIGABRT" as const },
])("reports workerd exit ($code, $signal)", async (outcome, { expect }) => {
	const { child, runtime, onUnexpectedWorkerdExit } = await startRuntime();
	child.emit("exit", outcome.code, outcome.signal);
	await Promise.resolve();
	expect(onUnexpectedWorkerdExit).toHaveBeenCalledExactlyOnceWith(
		outcome.code,
		outcome.signal
	);
	await runtime.dispose();
});

test("does not report the SIGKILL from intentional disposal", async ({
	expect,
}) => {
	const { kill, runtime, onUnexpectedWorkerdExit } = await startRuntime();
	await runtime.dispose();
	expect(kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
	expect(onUnexpectedWorkerdExit).not.toHaveBeenCalled();
});
