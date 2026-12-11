import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";
import { PassThrough, Writable } from "node:stream";
import { showCursor } from "@cloudflare/cli-shared-helpers";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { ApiError, DeploymentsService } from "../src/client";
import { shouldUseStdio, sshCommand } from "../src/ssh";
import type { ChildProcess } from "node:child_process";
import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import type { ServerOptions, WebSocket } from "ws";

const { spawn, promiseSpinner } = vi.hoisted(() => ({
	spawn: vi.fn(),
	promiseSpinner: vi.fn(<T>(promise: Promise<T>) => promise),
}));
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("../src/spinner", () => ({ promiseSpinner }));
vi.mock("@cloudflare/cli-shared-helpers", () => ({ showCursor: vi.fn() }));
const originalStdin = process.stdin;
const originalStdout = process.stdout;
const originalStderr = process.stderr;
const servers: WebSocketServer[] = [];

function failingStream(name: "stdout" | "stderr", code: string) {
	const stream = new Writable({
		write: (_chunk, _encoding, callback) =>
			callback(Object.assign(new Error(code), { code })),
	});
	Object.defineProperty(process, name, { value: stream, configurable: true });
}
function streams(tty = false, stdoutTty = tty) {
	const stdin = new PassThrough();
	const stdout = new PassThrough();
	Object.defineProperty(stdin, "isTTY", { value: tty });
	Object.defineProperty(stdout, "isTTY", { value: stdoutTty });
	Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
	Object.defineProperty(process, "stdout", {
		value: stdout,
		configurable: true,
	});
	const stderr = new PassThrough();
	Object.defineProperty(process, "stderr", {
		value: stderr,
		configurable: true,
	});
	return { stdin, stdout, stderr };
}
async function server(options: ServerOptions = {}) {
	const ws = new WebSocketServer({ port: 0, host: "127.0.0.1", ...options });
	servers.push(ws);
	await once(ws, "listening");
	const address = ws.address();
	if (typeof address === "string" || address === null) {
		throw new Error("No address");
	}
	vi.spyOn(DeploymentsService, "containerWranglerSsh").mockResolvedValue({
		url: `ws://127.0.0.1:${address.port}`,
		token: "ssh-token",
	});
	return ws;
}
beforeEach(() => {
	spawn.mockReset();
	promiseSpinner.mockClear();
	vi.mocked(showCursor).mockClear();
	streams();
});
afterEach(() => {
	Object.defineProperty(process, "stdin", {
		value: originalStdin,
		configurable: true,
	});
	Object.defineProperty(process, "stdout", {
		value: originalStdout,
		configurable: true,
	});
	Object.defineProperty(process, "stderr", {
		value: originalStderr,
		configurable: true,
	});
	for (const ws of servers.splice(0)) {
		for (const socket of ws.clients) {
			socket.terminate();
		}
		ws.close();
	}
	vi.restoreAllMocks();
});

describe("shared Container SSH", () => {
	it("detects stdio mode, lets --stdio override a terminal, and lets --tty opt out", ({
		expect,
	}) => {
		expect(shouldUseStdio({})).toBe(true);
		expect(shouldUseStdio({ legacyOpenssh: true })).toBe(true);
		expect(shouldUseStdio({ tty: true })).toBe(false);
		expect(shouldUseStdio({ command: ["ls"] })).toBe(false);
		expect(shouldUseStdio({ command: ["ls"], stdio: true })).toBe(true);
		expect(shouldUseStdio({ legacyOpenssh: true, command: ["22"] })).toBe(
			false
		);
		expect(shouldUseStdio({ identityFile: "/tmp/key", command: ["22"] })).toBe(
			false
		);
		expect(shouldUseStdio({ stdio: true, tty: true })).toBe(true);
		streams(true);
		expect(shouldUseStdio({})).toBe(false);
		expect(shouldUseStdio({ stdio: true })).toBe(true);
	});
	it("proxies binary traffic without launching OpenSSH and removes stdin listeners", async ({
		expect,
	}) => {
		const { stdin, stdout } = streams(true);
		const ws = await server();
		const connected = once(ws, "connection");
		const run = sshCommand({ id: "instance", stdio: true }, "test-cli");
		const [socket, request] = await connected;
		expect(request.headers.authorization).toBe("Bearer ssh-token");
		const received = once(socket, "message");
		// The client open event follows the server's connection event.
		await new Promise<void>((resolve) => setImmediate(resolve));
		stdin.write(Buffer.from([0, 255, 1]));
		expect((await received)[0]).toEqual(Buffer.from([0, 255, 1]));
		const output = once(stdout, "data");
		socket.send(Buffer.from([255, 0, 2]));
		expect((await output)[0]).toEqual(Buffer.from([255, 0, 2]));
		socket.close();
		await run;
		expect(spawn).not.toHaveBeenCalled();
		expect(stdin.isPaused()).toBe(true);
		for (const event of ["data", "end", "error"]) {
			expect(stdin.listenerCount(event)).toBe(0);
		}
	});
	it("closes the proxy when stdout is closed", async ({ expect }) => {
		failingStream("stdout", "EPIPE");
		const ws = await server();
		const connected = once(ws, "connection");
		const run = sshCommand({ id: "instance", stdio: true }, "test-cli");
		const [socket] = await connected;
		const closed = once(socket, "close");
		socket.send(Buffer.from("SSH-2.0-test\r\n"));
		await expect(run).resolves.toBeUndefined();
		await closed;
	});

	it("preserves API error messages and missing-instance diagnostics", async ({
		expect,
	}) => {
		const call = vi.spyOn(DeploymentsService, "containerWranglerSsh");
		for (const [status, body, message] of [
			[404, {}, "Instance missing not found"],
			[
				400,
				{ error: "INVALID_INSTANCE_ID" },
				"Error verifying SSH access: INVALID_INSTANCE_ID",
			],
		] as const) {
			call.mockRejectedValueOnce(
				new ApiError(
					{ method: "GET", url: "/instances/missing/ssh" },
					{ url: "", ok: false, status, statusText: "Error", body },
					"Error"
				)
			);
			await expect(sshCommand({ id: "missing" }, "test-cli")).rejects.toThrow(
				message
			);
		}
	});
	it("uses OpenSSH for OpenSSH options and forwards commands and options after the WebSocket opens", async ({
		expect,
	}) => {
		streams(true);
		const ws = await server();
		let closeChild: (() => void) | undefined;
		let childArgs: string[] = [];
		const connected = once(ws, "connection");
		spawn.mockImplementation((_command: string, args: string[]) => {
			const child = new EventEmitter() as ChildProcess;
			if (args[0] === "-V") {
				void connected.then(() => setTimeout(() => child.emit("close", 0), 20));
			} else {
				childArgs = args;
				const port = Number(args[args.indexOf("-p") + 1]);
				const tcp = connect(port, "127.0.0.1", () => tcp.write("client-ssh"));
				tcp.on("data", () => {
					tcp.end();
					child.emit("exit", 0);
					child.emit("close", 0);
				});
				closeChild = () => tcp.destroy();
			}
			return child;
		});
		const run = sshCommand(
			{
				id: "instance",
				identityFile: "/tmp/key",
				option: ["A=yes", "B=no"],
				tty: true,
				command: ["echo", "001"],
			},
			"test-cli"
		);
		const [socket] = await connected;
		const received = once(socket, "message");
		expect((await received)[0].toString()).toBe("client-ssh");
		socket.send("server-ssh");
		await run;
		closeChild?.();
		expect(showCursor).toHaveBeenLastCalledWith(true);
		expect(childArgs).toEqual(
			expect.arrayContaining([
				"-o",
				"RequestTTY=force",
				"-i",
				"/tmp/key",
				"-o",
				"A=yes",
				"-o",
				"B=no",
				"--",
				"echo",
				"001",
			])
		);
		expect(childArgs).not.toContain("ForwardAgent=no");
	});
	it("launches OpenSSH instead of proxying when --tty is passed with redirected streams, and returns its exit code", async ({
		expect,
	}) => {
		const ws = await server();
		const connected = once(ws, "connection");
		let childArgs: string[] = [];
		spawn.mockImplementation((_command: string, args: string[]) => {
			const child = new EventEmitter() as ChildProcess;
			const code = args[0] === "-V" ? 0 : 3;
			if (args[0] !== "-V") {
				childArgs = args;
			}
			void connected.then(() =>
				setImmediate(() => {
					child.emit("exit", code);
					child.emit("close", code);
				})
			);
			return child;
		});
		await expect(
			sshCommand(
				{ id: "instance", legacyOpenssh: true, tty: true, command: ["top"] },
				"test-cli"
			)
		).resolves.toBe(3);
		expect(childArgs).toContain("RequestTTY=force");
		expect(childArgs.slice(-2)).toEqual(["--", "top"]);
	});
	it("launches OpenSSH instead of proxying when --legacy-openssh is passed with a command and redirected streams", async ({
		expect,
	}) => {
		const { stdin } = streams();
		stdin.end();
		const ws = await server();
		const connected = once(ws, "connection");
		let childArgs: string[] = [];
		spawn.mockImplementation((_command: string, args: string[]) => {
			const child = new EventEmitter() as ChildProcess;
			if (args[0] !== "-V") {
				childArgs = args;
			}
			void connected.then(() =>
				setImmediate(() => {
					child.emit("exit", 0);
					child.emit("close", 0);
				})
			);
			return child;
		});
		await expect(
			sshCommand(
				{ id: "instance", legacyOpenssh: true, command: ["cat"] },
				"test-cli"
			)
		).resolves.toBe(0);
		expect(spawn).toHaveBeenCalled();
		expect(childArgs.slice(-2)).toEqual(["--", "cat"]);
		expect(childArgs).not.toContain("RequestTTY=force");
	});
	for (const failure of ["missing-binary", "ssh-failed"]) {
		it(`closes its WebSocket after ${failure}`, async ({ expect }) => {
			streams(true);
			const ws = await server();
			const connected = once(ws, "connection");
			spawn.mockImplementation((_command: string, args: string[]) => {
				const child = new EventEmitter() as ChildProcess;
				void connected.then(() =>
					setImmediate(() => {
						if (args[0] === "-V" && failure === "missing-binary") {
							child.emit("error", new Error("ENOENT"));
						} else {
							const code = args[0] === "-V" ? 0 : 255;
							child.emit("exit", code);
							child.emit("close", code);
						}
					})
				);
				return child;
			});
			const run = sshCommand(
				{ id: "instance", legacyOpenssh: true },
				"test-cli"
			);
			const rejection = expect(run).rejects.toThrow(
				failure === "missing-binary"
					? "Verifying SSH installation failed"
					: "SSH exited unsuccessfully"
			);
			const [socket] = await connected;
			const closed = once(socket, "close");
			await rejection;
			await closed;
			expect(showCursor).toHaveBeenLastCalledWith(true);
		});
	}
});

describe("Container shell", () => {
	/** Accepts a shell connection as the gateway. It records frames and acks. */
	async function connection(ws: WebSocketServer) {
		const [socket, request] = (await once(ws, "connection")) as [
			WebSocket,
			IncomingMessage,
		];
		const url = new URL(request.url ?? "", "http://localhost");
		const frames: string[] = [];
		const acks: number[] = [];
		const input = { bytes: 0, acked: 0 };
		socket.on("message", (data: Buffer) => {
			if (data[0] === 7) {
				acks.push(data.readUInt32BE(1));
				return;
			}
			if (data[0] === 0) {
				input.bytes += data.length - 1;
			}
			frames.push(data.toString());
		});
		const output = (channel: number, data: Buffer | string) =>
			socket.send(Buffer.concat([Buffer.from([channel]), Buffer.from(data)]));
		const ackInput = () => {
			const frame = Buffer.alloc(5);
			frame[0] = 7;
			frame.writeUInt32BE(input.bytes - input.acked, 1);
			input.acked = input.bytes;
			socket.send(frame);
		};
		return {
			socket,
			request,
			url,
			params: [...url.searchParams],
			frames,
			acks,
			output,
			input,
			ackInput,
		};
	}

	it("runs a command without a PTY, pipes stdio, and returns the exit code", async ({
		expect,
	}) => {
		const { stdin, stdout, stderr } = streams();
		const ws = await server();
		const connected = connection(ws);
		const run = sshCommand(
			{ id: "instance", command: ["echo", "hi"] },
			"test-cli"
		);
		const { socket, request, url, params, frames, output } = await connected;
		expect(url.pathname).toBe("/shell");
		expect(params).toEqual([]);
		expect(request.headers.authorization).toBe("Bearer ssh-token");
		expect(socket.protocol).toBe("cf-container-shell.v1");

		stdin.end("input");
		const start = '\x08{"command":["echo","hi"]}';
		await vi.waitFor(() => expect(frames).toEqual([start, "\0input", "\x06"]));
		process.emit("SIGINT");
		await vi.waitFor(() =>
			expect(frames).toEqual([start, "\0input", "\x06", '\x05{"signal":2}'])
		);

		const written = once(stdout, "data");
		output(1, "out");
		expect((await written)[0].toString()).toBe("out");
		output(2, "err");
		socket.send(Buffer.from('\x03{"exit_code":3}'));
		socket.close(1000);
		await expect(run).resolves.toBe(3);
		expect(stderr.read().toString()).toBe("err");
		expect(process.listenerCount("SIGINT")).toBe(0);
	});

	it("opens a PTY in raw mode, sends resizes, and restores the terminal on error", async ({
		expect,
	}) => {
		const { stdin, stdout } = streams(true);
		const setRawMode = vi.fn();
		Object.assign(stdin, { setRawMode });
		Object.assign(stdout, { columns: 100, rows: 30 });
		const ws = await server();
		const connected = connection(ws);
		const run = sshCommand({ id: "instance" }, "test-cli");
		const { socket, params, frames } = await connected;
		expect(params).toEqual([]);
		expect(promiseSpinner).toHaveBeenCalledOnce();
		await vi.waitFor(() =>
			expect(frames).toEqual(['\x08{"tty":true,"cols":100,"rows":30}'])
		);
		await vi.waitFor(() => expect(setRawMode).toHaveBeenCalledWith(true));

		Object.assign(stdout, { columns: 120 });
		stdout.emit("resize");
		await vi.waitFor(() =>
			expect(frames).toEqual([
				'\x08{"tty":true,"cols":100,"rows":30}',
				'\x04{"cols":120,"rows":30}',
			])
		);

		socket.send(Buffer.from('\x03{"error":"exec failed"}'));
		await expect(run).rejects.toThrow("exec failed");
		expect(setRawMode).toHaveBeenLastCalledWith(false);
		expect(showCursor).toHaveBeenLastCalledWith(true);
		expect(stdout.listenerCount("resize")).toBe(0);
	});

	it.for([
		{
			name: "a command in a terminal",
			terminal: [true, true],
			args: { command: ["top"] },
			start: { command: ["top"], tty: true, cols: 80, rows: 24 },
		},
		{
			name: "a shell with stdin redirected",
			terminal: [false, true],
			args: {},
			start: {},
		},
		{
			name: "a shell with stdout redirected",
			terminal: [true, false],
			args: {},
			start: {},
		},
		{
			name: "a shell with --no-tty",
			terminal: [true, true],
			args: { tty: false },
			start: {},
		},
	])(
		"uses a PTY only when stdin and stdout are terminals: $name",
		async ({ terminal: [stdinTty, stdoutTty], args, start }, { expect }) => {
			const { stdin } = streams(stdinTty, stdoutTty);
			Object.assign(stdin, { setRawMode: vi.fn() });
			const ws = await server();
			const connected = connection(ws);
			const run = sshCommand({ id: "instance", ...args }, "test-cli");
			const { socket, frames } = await connected;
			await vi.waitFor(() =>
				expect(frames).toEqual([`\x08${JSON.stringify(start)}`])
			);
			socket.send(Buffer.from('\x03{"exit_code":0}'));
			await expect(run).resolves.toBe(0);
		}
	);

	it("reports HTTP errors from the shell endpoint", async ({ expect }) => {
		streams();
		const body = JSON.stringify({ error: "SSH is disabled" });
		const http = createServer();
		http.on("upgrade", (_req, socket) => {
			socket.end(
				`HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`
			);
		});
		http.listen(0, "127.0.0.1");
		await once(http, "listening");
		const address = http.address();
		if (typeof address === "string" || address === null) {
			throw new Error("No address");
		}
		vi.spyOn(DeploymentsService, "containerWranglerSsh").mockResolvedValue({
			url: `ws://127.0.0.1:${address.port}`,
			token: "ssh-token",
		});
		try {
			await expect(
				sshCommand({ id: "instance", command: ["true"] }, "test-cli")
			).rejects.toThrow(
				"Shell connection failed with status 403: SSH is disabled"
			);
		} finally {
			http.close();
		}
	});

	/** Fakes OpenSSH, which exits once it connects through the proxy. */
	function fakeSsh(ws: WebSocketServer, exitCode = 0) {
		const proxied = new Promise<void>((resolve) =>
			ws.on("connection", (_socket, request) => {
				if (request.url !== "/shell") {
					resolve();
				}
			})
		);
		let args: string[] = [];
		spawn.mockImplementation((_command: string, spawnArgs: string[]) => {
			const child = new EventEmitter() as ChildProcess;
			if (spawnArgs[0] !== "-V") {
				args = spawnArgs;
			}
			const code = spawnArgs[0] === "-V" ? 0 : exitCode;
			void proxied.then(() =>
				setImmediate(() => {
					child.emit("exit", code);
					child.emit("close", code);
				})
			);
			return child;
		});
		return { args: () => args };
	}

	it.for([
		JSON.stringify({ error: "SHELL_NOT_SUPPORTED" }),
		JSON.stringify({ error: "SHELL_NOT_ALLOWED_IN_JURISDICTION" }),
		JSON.stringify({
			success: false,
			errors: [
				{
					code: 1000,
					message: JSON.stringify({ error: "SHELL_NOT_SUPPORTED" }),
				},
			],
		}),
	])(
		"connects with OpenSSH when the shell is refused with %s",
		async (refusal, { expect }) => {
			const ws = await server({
				verifyClient: (info, done) =>
					info.req.url === "/shell" ? done(false, 403, refusal) : done(true),
			});
			const ssh = fakeSsh(ws);
			await expect(
				sshCommand({ id: "instance", command: ["ls"] }, "test-cli")
			).resolves.toBe(0);
			expect(ssh.args().slice(-2)).toEqual(["--", "'ls'"]);
			expect(ssh.args()).toEqual(
				expect.arrayContaining([
					"RequestTTY=no",
					"ForwardAgent=no",
					"PasswordAuthentication=no",
				])
			);
			expect(DeploymentsService.containerWranglerSsh).toHaveBeenCalledOnce();
		}
	);

	const unsupportedExit = Buffer.from(
		"\x03" +
			JSON.stringify({
				error: "Restart the container to open a shell.",
				code: "SHELL_NOT_SUPPORTED",
			})
	);

	it("connects with OpenSSH when the container's launcher cannot run a shell, with the same command and terminal", async ({
		expect,
	}) => {
		const { stdin } = streams(true);
		Object.assign(stdin, { setRawMode: vi.fn() });
		const ws = await server();
		ws.on("connection", (socket, request) => {
			if (request.url === "/shell") {
				socket.once("message", () => socket.send(unsupportedExit));
			}
		});
		const ssh = fakeSsh(ws, 1);
		await expect(
			sshCommand(
				{ id: "instance", command: ["ls", "My Report", "", "it's"] },
				"test-cli"
			)
		).resolves.toBe(1);
		expect(ssh.args()).toContain("RequestTTY=force");
		expect(ssh.args().slice(-2)).toEqual([
			"--",
			"'ls' 'My Report' '' 'it'\\''s'",
		]);
	});

	it("does not connect with OpenSSH after it sent input to the shell", async ({
		expect,
	}) => {
		const { stdin } = streams();
		const ws = await server();
		ws.on("connection", (socket) =>
			socket.on("message", (data: Buffer) => {
				if (data[0] === 0) {
					socket.send(unsupportedExit);
				}
			})
		);
		const run = sshCommand({ id: "instance", command: ["cat"] }, "test-cli");
		stdin.write("input");
		await expect(run).rejects.toThrow(
			"Restart the container to open a shell. To connect with OpenSSH, run the command again with --legacy-openssh."
		);
		expect(spawn).not.toHaveBeenCalled();
	});

	it("pauses stdin until the Container takes it and keeps it paused after the session ends", async ({
		expect,
	}) => {
		const { stdin } = streams();
		const ws = await server();
		const connected = connection(ws);
		const run = sshCommand(
			{ id: "instance", command: ["head", "-n1"] },
			"test-cli"
		);
		const { socket, input, ackInput } = await connected;
		for (let i = 0; i < 64; i++) {
			stdin.write(Buffer.alloc(64 * 1024));
		}
		// Stdin pauses once more than 512 KiB is not acknowledged.
		const frame = 64 * 1024;
		await vi.waitFor(() => expect(input.bytes).toBe(9 * frame));
		expect(stdin.isPaused()).toBe(true);
		ackInput();
		await vi.waitFor(() => expect(input.bytes).toBe(18 * frame));
		expect(stdin.isPaused()).toBe(true);

		socket.send(Buffer.from('\x03{"exit_code":0}'));
		await expect(run).resolves.toBe(0);
		socket.terminate();
		await vi.waitFor(() => expect(stdin.listenerCount("data")).toBe(0));
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(stdin.isPaused()).toBe(true);
	});

	it("acknowledges output once stdout has taken it", async ({ expect }) => {
		const { stdout } = streams();
		const ws = await server();
		const connected = connection(ws);
		const run = sshCommand({ id: "instance", command: ["cat"] }, "test-cli");
		const { socket, output, acks } = await connected;
		output(1, Buffer.alloc(64 * 1024));
		output(1, Buffer.alloc(64 * 1024));
		// A PassThrough above its high-water mark holds the write callback until it is read.
		await vi.waitFor(() => expect(stdout.readableLength).toBeGreaterThan(0));
		expect(acks).toEqual([]);

		stdout.resume();
		await vi.waitFor(() => expect(acks).toEqual([65536, 65536]));
		socket.send(Buffer.from('\x03{"exit_code":0}'));
		await expect(run).resolves.toBe(0);
	});

	it("does not show the spinner when stdout is not a terminal", async ({
		expect,
	}) => {
		streams(true, false);
		const ws = await server();
		const connected = connection(ws);
		const run = sshCommand({ id: "instance", command: ["true"] }, "test-cli");
		const { socket } = await connected;
		socket.send(Buffer.from('\x03{"exit_code":0}'));
		await expect(run).resolves.toBe(0);
		expect(promiseSpinner).not.toHaveBeenCalled();
	});

	it("ends the session with 141 when stdout is closed", async ({ expect }) => {
		failingStream("stdout", "EPIPE");
		const ws = await server();
		const connected = connection(ws);
		const run = sshCommand({ id: "instance", command: ["yes"] }, "test-cli");
		const { socket, output } = await connected;
		const closed = once(socket, "close");
		output(1, "y\n");
		await expect(run).resolves.toBe(141);
		await closed;
	});

	it("ends the session with 141 when the last output is lost", async ({
		expect,
	}) => {
		let failWrite: (() => void) | undefined;
		const stdout = new Writable({
			write: (_chunk, _encoding, callback) => {
				failWrite = () =>
					callback(Object.assign(new Error("EPIPE"), { code: "EPIPE" }));
			},
		});
		Object.defineProperty(process, "stdout", {
			value: stdout,
			configurable: true,
		});
		const ws = await server();
		const connected = connection(ws);
		const run = sshCommand({ id: "instance", command: ["ls"] }, "test-cli");
		const { socket, output } = await connected;
		output(1, "file\n");
		output(3, '{"exit_code":0}');
		// The client answers the close frame after it handles the frames
		// before it, so the write is still pending when the exit arrives.
		const closed = once(socket, "close");
		socket.close();
		await closed;
		expect(failWrite).toBeDefined();
		failWrite?.();
		await expect(run).resolves.toBe(141);
	});

	it("ends the session with 141 when stdout was closed before it started", async ({
		expect,
	}) => {
		const { stdout } = streams();
		stdout.on("error", () => {});
		stdout.destroy(Object.assign(new Error("EPIPE"), { code: "EPIPE" }));
		const ws = await server();
		const connected = connection(ws);
		const run = sshCommand({ id: "instance", command: ["ls"] }, "test-cli");
		const { output } = await connected;
		output(1, "file\n");
		output(3, '{"exit_code":0}');
		await expect(run).resolves.toBe(141);
	});

	it("returns the exit code when stdout is closed but no output is lost", async ({
		expect,
	}) => {
		const { stdout } = streams();
		stdout.on("error", () => {});
		stdout.destroy(Object.assign(new Error("EPIPE"), { code: "EPIPE" }));
		const ws = await server();
		const connected = connection(ws);
		const run = sshCommand({ id: "instance", command: ["true"] }, "test-cli");
		const { output } = await connected;
		output(3, '{"exit_code":4}');
		await expect(run).resolves.toBe(4);
	});

	it("fails when stderr cannot be written", async ({ expect }) => {
		failingStream("stderr", "EIO");
		const ws = await server();
		const connected = connection(ws);
		const run = sshCommand({ id: "instance", command: ["ls"] }, "test-cli");
		const { output } = await connected;
		output(2, "error\n");
		await expect(run).rejects.toThrow("EIO");
	});

	it("fails when the connection closes without an exit status", async ({
		expect,
	}) => {
		streams();
		const ws = await server();
		const connected = connection(ws);
		const run = sshCommand({ id: "instance", command: ["true"] }, "test-cli");
		const { socket } = await connected;
		socket.close(1011);
		await expect(run).rejects.toThrow(
			"Shell connection closed before the process exited"
		);
	});

	it("closes the connection on Ctrl-C before it opens and on a second Ctrl-C", async ({
		expect,
	}) => {
		const { stdin } = streams();
		const http = createServer();
		const upgrade = once(http, "upgrade");
		http.listen(0, "127.0.0.1");
		await once(http, "listening");
		const address = http.address();
		if (typeof address === "string" || address === null) {
			throw new Error("No address");
		}
		vi.spyOn(DeploymentsService, "containerWranglerSsh").mockResolvedValue({
			url: `ws://127.0.0.1:${address.port}`,
			token: "ssh-token",
		});
		try {
			const hanging = sshCommand(
				{ id: "instance", command: ["true"] },
				"test-cli"
			);
			const [, socket] = (await upgrade) as [unknown, Socket];
			const aborted = once(socket.resume(), "end");
			process.emit("SIGINT");
			await expect(hanging).resolves.toBe(130);
			await aborted;
		} finally {
			http.closeAllConnections();
			http.close();
		}

		const ws = await server();
		const connected = connection(ws);
		const run = sshCommand({ id: "instance", command: ["true"] }, "test-cli");
		const { socket, frames } = await connected;
		stdin.write("x");
		const start = '\x08{"command":["true"]}';
		await vi.waitFor(() => expect(frames).toEqual([start, "\0x"]));
		process.emit("SIGINT");
		await vi.waitFor(() =>
			expect(frames).toEqual([start, "\0x", '\x05{"signal":2}'])
		);
		const closed = once(socket, "close");
		process.emit("SIGINT");
		await expect(run).resolves.toBe(130);
		await closed;
	});
});
