import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { showCursor } from "@cloudflare/cli-shared-helpers";
import { bold } from "@cloudflare/cli-shared-helpers/colors";
import { WebSocket } from "ws";
import { ApiError, DeploymentsService } from "./client";
import { logger } from "./context";
import { LINUX_SIGNALS, openShell, ShellNotSupportedError } from "./shell";
import { promiseSpinner } from "./spinner";
import type { WranglerSSHResponse } from "./client";
import type { Server, Socket } from "node:net";
import type { RawData } from "ws";

export interface ContainerSshArgs {
	id: string;
	command?: string[];
	stdio?: boolean;
	tty?: boolean;
	legacyOpenssh?: boolean;
	cipher?: string;
	logFile?: string;
	escapeChar?: string;
	configFile?: string;
	pkcs11?: string;
	identityFile?: string;
	macSpec?: string;
	option?: string | string[];
	tag?: string;
}

// Deprecated SSH flags are hidden. They select the OpenSSH connection, which
// goes away once the shell connection supports port forwarding.
export const containersSshOptions = {
	cipher: {
		describe:
			"Sets `ssh -c`: Select the cipher specification for encrypting the session",
		type: "string",
		hidden: true,
		deprecated: true,
	},
	"log-file": {
		describe:
			"Sets `ssh -E`: Append debug logs to log_file instead of standard error",
		type: "string",
		hidden: true,
		deprecated: true,
	},
	"escape-char": {
		describe:
			"Sets `ssh -e`: Set the escape character for sessions with a pty (default: '~')",
		type: "string",
		hidden: true,
		deprecated: true,
	},
	"config-file": {
		alias: "F",
		describe:
			"Sets `ssh -F`: Specify an alternative per-user ssh configuration file",
		type: "string",
		hidden: true,
		deprecated: true,
	},
	pkcs11: {
		describe:
			"Sets `ssh -I`: Specify the PKCS#11 shared library ssh should use to communicate with a PKCS#11 token providing keys for user authentication",
		type: "string",
		hidden: true,
		deprecated: true,
	},
	"identity-file": {
		alias: "i",
		describe:
			"Sets `ssh -i`: Select a file from which the identity (private key) for public key authentication is read",
		type: "string",
		hidden: true,
		deprecated: true,
	},
	"mac-spec": {
		describe:
			"Sets `ssh -m`: A comma-separated list of MAC (message authentication code) algorithms, specified in order of preference",
		type: "string",
		hidden: true,
		deprecated: true,
	},
	option: {
		alias: "o",
		describe:
			"Sets `ssh -o`: Set options in the format used in the ssh configuration file. May be repeated",
		type: "string",
		hidden: true,
		deprecated: true,
	},
	tag: {
		describe:
			"Sets `ssh -P`: Specify a tag name that may be used to select configuration in ssh_config",
		type: "string",
		hidden: true,
		deprecated: true,
	},
	stdio: {
		describe: "Proxy SSH traffic over stdin/stdout",
		type: "boolean",
	},
	tty: {
		alias: "t",
		describe:
			"Allocate a pseudo-terminal. By default, one is allocated when stdin and stdout are terminals. With --legacy-openssh, the OpenSSH default applies",
		type: "boolean",
	},
	"legacy-openssh": {
		describe:
			"Connect with OpenSSH and the container's authorized keys. Needed for port forwarding. This option will be removed in a future release",
		type: "boolean",
		deprecated: true,
	},
} as const;

/**
 * Connect to a Container. Before calling, configure the OpenAPI client with
 * the account API base URL and authentication, and call
 * initContainersSharedContext to supply the CLI's logger.
 *
 * @returns the remote exit code of a shell or command
 */
export async function sshCommand(
	sshArgs: ContainerSshArgs,
	userAgent: string
): Promise<number | undefined> {
	const useStdio = shouldUseStdio(sshArgs);
	// The spinner writes to stdout, so it would mix with redirected output.
	const sshResponse = await (useStdio || process.stdout.isTTY !== true
		? mintSshToken(sshArgs.id)
		: promiseSpinner(mintSshToken(sshArgs.id), { message: "Authenticating" }));
	let fallback = false;
	if (!usesOpenssh(sshArgs) && !useStdio) {
		try {
			return await runShell(sshResponse, sshArgs, userAgent);
		} catch (e) {
			if (!(e instanceof ShellNotSupportedError)) {
				throw e;
			}
			// Containers that cannot run a shell yet keep the OpenSSH connection.
			logger.debug(`Connecting with OpenSSH: ${e.message}`);
			fallback = true;
		}
	}

	const ws = new WebSocket(sshResponse.url, {
		headers: {
			authorization: `Bearer ${sshResponse.token}`,
			"user-agent": userAgent,
		},
	});

	ws.binaryType = "arraybuffer";

	if (useStdio) {
		await stdioProxy(ws);
		return;
	}

	const proxy = tcpProxy(ws);
	const proxyController = new AbortController();
	try {
		proxy.listen({
			port: 0,
			host: "127.0.0.1",
			signal: proxyController.signal,
		});
		await once(proxy, "listening");

		const proxyAddress = proxy.address();
		if (proxyAddress === null || typeof proxyAddress !== "object") {
			throw new Error("Couldn't get local SSH TCP proxy address");
		}

		await verifySshInstalled("ssh");

		const child = spawn(
			"ssh",
			[
				"cloudchamber@127.0.0.1",
				"-p",
				`${proxyAddress.port}`,
				...(fallback
					? [
							...buildContainerSshArgs({ ...sshArgs, tty: usesPty(sshArgs) }),
							...FALLBACK_SSH_OPTIONS,
						]
					: buildContainerSshArgs(sshArgs)),
				"--",
				// OpenSSH joins the command for the remote shell. Quote it so the
				// fallback runs the same argv as the shell connection.
				...(fallback && sshArgs.command?.length
					? [sshArgs.command.map(shellQuote).join(" ")]
					: (sshArgs.command ?? [])),
			],
			{
				stdio: ["inherit", "inherit", "inherit"],
				detached: true,
				signal: proxyController.signal,
			}
		);

		const childKilled = new Promise<number | undefined>((resolve, reject) => {
			child.on("close", () => {
				resolve(undefined);
			});

			child.on("error", reject);

			child.on("exit", (code) => {
				// Ssh errors exit with code 255
				if (code !== 255) {
					resolve(code ?? undefined);
				} else {
					reject(
						new Error(
							[
								"SSH exited unsuccessfully. Is the container running?",
								`${bold("NOTE:")} SSH does not automatically wake a container or count as activity to keep a container alive`,
							].join("\n")
						)
					);
				}
			});
		});

		// Ensure the cursor is visible.
		showCursor(true);

		return await childKilled;
	} finally {
		// Restore terminal and transport state even when OpenSSH fails.
		showCursor(true);
		proxyController.abort();
		if (ws.readyState === WebSocket.CONNECTING) {
			ws.terminate();
		} else {
			ws.close();
		}
	}
}

async function mintSshToken(id: string): Promise<WranglerSSHResponse> {
	try {
		return await DeploymentsService.containerWranglerSsh(id);
	} catch (e) {
		if (e instanceof ApiError) {
			if (e.status === 404) {
				throw new Error(`Instance ${id} not found`);
			}

			let msg = `Error verifying SSH access`;
			if (e.body.error !== undefined) {
				msg += `: ${e.body.error}`;
			}

			throw new Error(msg);
		}

		throw e;
	}
}

function usesPty(sshArgs: ContainerSshArgs): boolean {
	return (
		sshArgs.tty ??
		(process.stdin.isTTY === true && process.stdout.isTTY === true)
	);
}

function shellQuote(arg: string): string {
	return `'${arg.replaceAll("'", `'\\''`)}'`;
}

/**
 * Runs a shell or command attached to this process's stdio. A PTY is used
 * when stdin and stdout are terminals, unless `--tty` or `--no-tty` says
 * otherwise.
 */
async function runShell(
	sshResponse: WranglerSSHResponse,
	sshArgs: ContainerSshArgs,
	userAgent: string
): Promise<number> {
	const { stdin, stdout, stderr } = process;
	const command = sshArgs.command?.length ? sshArgs.command : undefined;
	const usePty = usesPty(sshArgs);
	const terminal = [stdout, stderr].find((stream) => stream.isTTY === true);
	const size = () => ({
		cols: terminal?.columns || 80,
		rows: terminal?.rows || 24,
	});
	const shell = openShell(
		sshResponse,
		{ command, pty: usePty ? size() : undefined },
		{ stdin, stdout, stderr },
		userAgent
	);

	let interrupted = false;
	let stop = (_code: number) => {};
	const stopped = new Promise<number>((resolve) => (stop = resolve));
	// A second Ctrl-C, or one before the connection opens, closes the
	// connection, so a remote that ignores SIGINT cannot keep wrangler alive.
	// In a PTY, raw mode sends Ctrl-C to the remote terminal instead.
	const onInterrupt = () => {
		if (interrupted || !shell.isOpen) {
			stop(130);
		} else {
			interrupted = true;
			shell.signal(LINUX_SIGNALS.INT);
		}
	};
	const onResize = () => shell.resize(size());
	// Raw mode starts after the connection opens, so that Ctrl-C can still
	// interrupt a connection that does not open.
	let raw = false;
	let done = false;
	void shell.opened.then(() => {
		if (!done && usePty && stdin.isTTY === true) {
			raw = true;
			stdin.setRawMode(true);
		}
	});
	try {
		if (usePty) {
			terminal?.on("resize", onResize);
		}
		process.on("SIGINT", onInterrupt);
		return await Promise.race([shell.exited, stopped]);
	} finally {
		done = true;
		process.off("SIGINT", onInterrupt);
		terminal?.off("resize", onResize);
		stdin.pause();
		if (raw) {
			stdin.setRawMode(false);
		}
		shell.close();
		showCursor(true);
	}
}

export function verifySshInstalled(sshPath: string): Promise<undefined> {
	return new Promise<undefined>((resolve, reject) => {
		const child = spawn(sshPath, ["-V"]);

		let errorHandled = false;
		child.on("close", (code) => {
			if (code === 0) {
				resolve(undefined);
			} else if (!errorHandled) {
				errorHandled = true;
				reject(new Error(`ssh exited with status code: ${code}`));
			}
		});

		child.on("error", (err) => {
			if (!errorHandled) {
				errorHandled = true;
				reject(new Error(`Verifying SSH installation failed: ${err.message}`));
			}
		});
	});
}

/**
 * Creates a local TCP proxy that wraps data sent in a websocket binary
 * websocket message
 */
function tcpProxy(ws: WebSocket): Server {
	let inbound: Socket | undefined;
	const pending: Uint8Array[] = [];
	const proxy = createServer((socket) => {
		if (inbound !== undefined) {
			socket.end();
			return;
		}
		inbound = socket;
		socket.on("error", (err) => logger.error("Proxy error: ", err));
		socket.on("close", () => {
			ws.close();
			proxy.close();
		});
		// The WebSocket may already be open by the time OpenSSH connects.
		const start = () => socket.on("data", (data) => ws.send(data));
		if (ws.readyState === WebSocket.OPEN) {
			start();
		} else if (ws.readyState === WebSocket.CONNECTING) {
			ws.once("open", start);
		} else {
			socket.end();
		}
		for (const data of pending) {
			socket.write(data);
		}
		pending.length = 0;
	});
	ws.on("message", (data: ArrayBuffer) => {
		const bytes = new Uint8Array(data);
		if (inbound === undefined) {
			pending.push(bytes);
		} else {
			inbound.write(bytes);
		}
	});
	ws.on("error", (err) => {
		logger.error("Web socket error:", err.message);
		inbound?.end();
		proxy.close();
	});
	ws.on("close", () => {
		inbound?.end();
		proxy.close();
	});
	return proxy;
}

function stdioProxy(ws: WebSocket): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		const onData = (data: Buffer | string) => ws.send(data);
		const onEnd = () => ws.close();
		const onError = (err: Error) => {
			ws.close();
			reject(err);
		};
		const cleanup = () => {
			process.stdin.pause();
			process.stdin.off("data", onData);
			process.stdin.off("end", onEnd);
			process.stdin.off("error", onError);
		};

		ws.addEventListener("error", (err) => {
			cleanup();
			reject(new Error(`Web socket error: ${err.message}`));
		});

		ws.addEventListener("open", () => {
			process.stdin.on("data", onData);
			process.stdin.on("end", onEnd);
			process.stdin.on("error", onError);
			process.stdin.resume();
		});

		// OpenSSH closed the pipe. Without a listener, the error would crash the CLI.
		process.stdout.on("error", () => ws.close());
		ws.on("message", (data: RawData) => {
			process.stdout.write(formatWebSocketData(data));
		});

		ws.addEventListener("close", () => {
			cleanup();
			resolve(undefined);
		});
	});
}

function formatWebSocketData(data: RawData) {
	if (Array.isArray(data)) {
		return Buffer.concat(data);
	}
	return data instanceof ArrayBuffer ? new Uint8Array(data) : data;
}

/**
 * Detects OpenSSH `ProxyCommand` usage, which uses the OpenSSH path:
 * `--stdio`, or both stdin and stdout redirected without a command.
 */
export function shouldUseStdio(sshArgs: Omit<ContainerSshArgs, "id">) {
	return (
		sshArgs.stdio === true ||
		// An explicit --tty requests a terminal session, so it must not be
		// mistaken for ProxyCommand usage when both streams are redirected.
		(sshArgs.tty !== true &&
			!sshArgs.command?.length &&
			process.stdin.isTTY !== true &&
			process.stdout.isTTY !== true)
	);
}

const OPENSSH_OPTIONS = [
	"cipher",
	"logFile",
	"escapeChar",
	"configFile",
	"pkcs11",
	"identityFile",
	"macSpec",
	"option",
	"tag",
] as const;

/** --legacy-openssh or any OpenSSH option selects the OpenSSH connection. */
function usesOpenssh(sshArgs: Omit<ContainerSshArgs, "id">) {
	return (
		sshArgs.legacyOpenssh === true ||
		OPENSSH_OPTIONS.some((option) => sshArgs[option] !== undefined)
	);
}

// The container can make the shell fail and so choose the fallback. Do not
// give it the user's agent, forwardings or passwords.
const FALLBACK_SSH_OPTIONS = [
	"-o",
	"ForwardAgent=no",
	"-o",
	"ForwardX11=no",
	"-o",
	"ClearAllForwardings=yes",
	"-o",
	"PasswordAuthentication=no",
	"-o",
	"KbdInteractiveAuthentication=no",
];

function buildContainerSshArgs(sshArgs: ContainerSshArgs): string[] {
	const flags = [
		// Never use a control socket.
		"-o",
		"ControlMaster=no",
		"-o",
		"ControlPersist=no",
		// Disable writing host keys to user known hosts file.
		"-o",
		"UserKnownHostsFile=/dev/null",
		// Do not perform strict host key checking: we use the same IP
		// address to connect to every container, all of which can have
		// separate host keys.
		"-o",
		"StrictHostKeyChecking=no",
	];

	// Hide warnings from SSH unless debug logging is enabled
	if (process.env.WRANGLER_LOG !== "debug") {
		flags.push("-o", "LogLevel=ERROR");
	}

	if (sshArgs.tty === true) {
		flags.push("-o", "RequestTTY=force");
	} else if (sshArgs.tty === false) {
		flags.push("-o", "RequestTTY=no");
	}

	if (sshArgs.cipher !== undefined) {
		flags.push("-c", sshArgs.cipher);
	}

	if (sshArgs.logFile !== undefined) {
		flags.push("-E", sshArgs.logFile);
	}

	if (sshArgs.escapeChar !== undefined) {
		flags.push("-e", sshArgs.escapeChar);
	}

	if (sshArgs.configFile !== undefined) {
		flags.push("-F", sshArgs.configFile);
	}

	if (sshArgs.pkcs11 !== undefined) {
		flags.push("-I", sshArgs.pkcs11);
	}

	if (sshArgs.identityFile !== undefined) {
		flags.push("-i", sshArgs.identityFile);
	}

	if (sshArgs.macSpec !== undefined) {
		flags.push("-m", sshArgs.macSpec);
	}

	if (sshArgs.option !== undefined) {
		const options = Array.isArray(sshArgs.option)
			? sshArgs.option
			: [sshArgs.option];
		options.forEach((o) => flags.push("-o", o));
	}

	if (sshArgs.tag !== undefined) {
		flags.push("-P", sshArgs.tag);
	}

	return flags;
}
