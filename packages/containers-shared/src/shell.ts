import { WebSocket } from "ws";
import type { WranglerSSHResponse } from "./client";
import type { IncomingMessage } from "node:http";
import type { Readable, Writable } from "node:stream";

const STDIN = 0;
const STDOUT = 1;
const STDERR = 2;
const EXIT = 3;
const RESIZE = 4;
const SIGNAL = 5;
const EOF = 6;
const ACK = 7;
const START = 8;

/** Output is acknowledged in steps of this many bytes. The gateway holds output past 1 MiB. */
const ACK_BYTES = 64 * 1024;

/** Error codes for containers that cannot run a shell yet. */
const SHELL_NOT_SUPPORTED = [
	"SHELL_NOT_SUPPORTED",
	"SHELL_NOT_ALLOWED_IN_JURISDICTION",
];

/** The container cannot run a shell, and no input was sent to it. */
export class ShellNotSupportedError extends Error {}

export interface TerminalSize {
	cols: number;
	rows: number;
}

export interface ShellRequest {
	/** The argv to run. Omit it for the default login shell. */
	command?: string[];
	/** Allocates a PTY with this initial size. */
	pty?: TerminalSize;
}

export interface ShellStreams {
	stdin: Readable;
	stdout: Writable;
	stderr: Writable;
}

export interface ShellSession {
	/** Resolves when the WebSocket opens. */
	opened: Promise<void>;
	/** Resolves with the remote exit code. */
	exited: Promise<number>;
	readonly isOpen: boolean;
	resize(size: TerminalSize): void;
	signal(signal: number): void;
	close(): void;
}

/** Stdin pauses while more than this many bytes are not acknowledged. The gateway disconnects at 1 MiB. */
const MAX_UNACKED_INPUT = 512 * 1024;

/**
 * Runs a process in a Container over the shell WebSocket and connects it to
 * `streams`. Byte 0 of each binary frame is the channel. The first frame
 * starts the process. It keeps the command out of the URL, which request logs
 * record. Closing the WebSocket kills the process.
 */
export function openShell(
	mint: WranglerSSHResponse,
	request: ShellRequest,
	streams: ShellStreams,
	userAgent: string
): ShellSession {
	const url = new URL("/shell", mint.url);
	const start = JSON.stringify({
		command: request.command,
		...(request.pty === undefined ? {} : { tty: true, ...request.pty }),
	});

	const ws = new WebSocket(url, ["cf-container-shell.v1"], {
		headers: {
			authorization: `Bearer ${mint.token}`,
			"user-agent": userAgent,
		},
	});

	let inputPaused = false;
	let unackedInput = 0;
	let sentInput = false;
	const send = (channel: number, payload: Uint8Array | string = "") => {
		if (ws.readyState !== WebSocket.OPEN) {
			return;
		}
		const body = Buffer.from(payload);
		ws.send(Buffer.concat([Buffer.from([channel]), body]));
		if (channel === STDIN) {
			sentInput = true;
			unackedInput += body.length;
			if (!inputPaused && unackedInput > MAX_UNACKED_INPUT) {
				inputPaused = true;
				streams.stdin.pause();
			}
		}
	};
	const inputAcknowledged = (bytes: number) => {
		unackedInput -= bytes;
		if (inputPaused && unackedInput <= MAX_UNACKED_INPUT) {
			inputPaused = false;
			streams.stdin.resume();
		}
	};
	const onData = (data: Buffer) => send(STDIN, data);
	const onEnd = () => send(EOF);
	const detachInput = () => {
		streams.stdin.off("data", onData);
		streams.stdin.off("end", onEnd);
		streams.stdin.pause();
		inputPaused = false;
	};
	const opened = new Promise<void>((resolve) =>
		ws.on("open", () => {
			send(START, start);
			streams.stdin.on("data", onData);
			streams.stdin.on("end", onEnd);
			streams.stdin.resume();
			resolve();
		})
	);

	// Output bytes written to the streams but not yet acknowledged.
	let handled = 0;
	const acknowledge = (bytes: number) => {
		handled += bytes;
		if (handled >= ACK_BYTES && ws.readyState === WebSocket.OPEN) {
			const frame = Buffer.alloc(5);
			frame[0] = ACK;
			frame.writeUInt32BE(handled, 1);
			handled = 0;
			ws.send(frame);
		}
	};

	const exited = new Promise<number>((resolve, reject) => {
		// Without a listener, a failed write would crash the CLI.
		const onOutputError = (err: Error) => {
			if ("code" in err && err.code === "EPIPE") {
				// The reader closed the pipe. Stop the process, as SIGPIPE would.
				resolve(128 + LINUX_SIGNALS.PIPE);
			} else {
				reject(err);
			}
		};
		streams.stdout.on("error", onOutputError);
		streams.stderr.on("error", onOutputError);
		let exiting = false;
		let pendingWrites = 0;
		let finish: (() => void) | undefined;
		const write = (stream: Writable, payload: Buffer) => {
			pendingWrites++;
			stream.write(payload, (err) => {
				pendingWrites--;
				if (err) {
					// A stream destroyed earlier emits no new error event.
					onOutputError(stream.errored ?? err);
				} else {
					acknowledge(payload.length);
				}
				if (pendingWrites === 0) {
					finish?.();
				}
			});
		};
		ws.on("message", (data: Buffer, isBinary) => {
			if (!isBinary || data.length === 0) {
				return;
			}
			const payload = data.subarray(1);
			switch (data[0]) {
				case ACK:
					if (payload.length === 4) {
						inputAcknowledged(payload.readUInt32BE(0));
					}
					break;
				case STDOUT:
					write(streams.stdout, payload);
					break;
				case STDERR:
					write(streams.stderr, payload);
					break;
				case EXIT: {
					let status: { exit_code?: number; error?: string; code?: string };
					try {
						status = JSON.parse(payload.toString());
					} catch {
						reject(new Error("Invalid exit status from the shell connection"));
						break;
					}
					if (status.error !== undefined) {
						if (
							status.code === undefined ||
							!SHELL_NOT_SUPPORTED.includes(status.code)
						) {
							reject(new Error(status.error));
						} else if (sentInput) {
							// Input already read from stdin cannot be sent to OpenSSH.
							reject(
								new Error(
									`${status.error} To connect with OpenSSH, run the command again with --legacy-openssh.`
								)
							);
						} else {
							reject(new ShellNotSupportedError(status.error));
						}
						break;
					}
					// Report the exit code after earlier output is written, so
					// that a failed write settles the session first.
					exiting = true;
					finish = () => resolve(status.exit_code ?? 0);
					if (pendingWrites === 0) {
						finish();
					}
					break;
				}
			}
		});
		ws.on("unexpected-response", (req, res: IncomingMessage) => {
			const chunks: Buffer[] = [];
			res.on("data", (chunk: Buffer) => chunks.push(chunk));
			res.on("end", () => {
				const body = Buffer.concat(chunks).toString();
				const message = `Shell connection failed with status ${res.statusCode}${errorDetail(body)}`;
				reject(
					res.statusCode === 403 &&
						SHELL_NOT_SUPPORTED.some((code) => body.includes(code))
						? new ShellNotSupportedError(message)
						: new Error(message)
				);
				req.destroy();
			});
		});
		ws.on("error", (err) => {
			if (!exiting) {
				reject(new Error(`Shell connection error: ${err.message}`));
			}
		});
		ws.on("close", () => {
			detachInput();
			if (!exiting) {
				reject(new Error("Shell connection closed before the process exited"));
			}
		});
	});

	return {
		opened,
		exited,
		get isOpen() {
			return ws.readyState === WebSocket.OPEN;
		},
		resize: (size) => send(RESIZE, JSON.stringify(size)),
		signal: (signal) => send(SIGNAL, JSON.stringify({ signal })),
		close: () => {
			detachInput();
			ws.close();
		},
	};
}

function errorDetail(body: string): string {
	try {
		const parsed = JSON.parse(body) as {
			error?: string;
			errors?: { message: string }[];
		};
		const message = parsed.error ?? parsed.errors?.[0]?.message;
		return message === undefined ? "" : `: ${message}`;
	} catch {
		return body === "" ? "" : `: ${body}`;
	}
}

/** POSIX signal numbers on Linux, keyed by SSH signal name (RFC 4254). */
export const LINUX_SIGNALS = {
	HUP: 1,
	INT: 2,
	QUIT: 3,
	ILL: 4,
	ABRT: 6,
	FPE: 8,
	KILL: 9,
	USR1: 10,
	SEGV: 11,
	USR2: 12,
	PIPE: 13,
	ALRM: 14,
	TERM: 15,
} as const;
