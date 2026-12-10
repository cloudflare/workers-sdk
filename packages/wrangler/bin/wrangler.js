#!/usr/bin/env node
const { spawn } = require("child_process");
const fs = require("node:fs");
const { constants } = require("node:os");
const path = require("path");

const MIN_NODE_VERSION = "22.12.0";
let wranglerProcess;

/**
 * Convert a child's exit result to the status expected by shell callers.
 *
 * @param {number | null | undefined} code
 * @param {string | null} signal
 * @returns {number}
 */
function getExitCode(code, signal) {
	if (code !== undefined && code !== null) {
		return code;
	}

	const signalNumber = signal && constants.signals[signal];
	return signalNumber ? 128 + signalNumber : 1;
}

/**
 * Executes ../wrangler-dist/cli.js
 */
function runWrangler() {
	if (semiver(process.versions.node, MIN_NODE_VERSION) < 0) {
		// Note Volta and nvm are also recommended in the official docs:
		// https://developers.cloudflare.com/workers/get-started/guide#2-install-the-workers-cli
		console.error(
			`Wrangler requires at least Node.js v${MIN_NODE_VERSION}. You are using v${process.versions.node}. Please update your version of Node.js.

Consider using a Node.js version manager such as https://volta.sh/ or https://github.com/nvm-sh/nvm.`
		);
		process.exitCode = 1;
		return;
	}

	return spawn(
		process.execPath,
		[
			"--no-warnings",
			...process.execArgv,
			path.join(__dirname, "../wrangler-dist/cli.js"),
			...process.argv.slice(2),
		],
		{
			stdio: getWranglerStdio(process.argv.slice(2)),
		}
	)
		.on("exit", (code, signal) => process.exit(getExitCode(code, signal)))
		.on("message", (message) => {
			if (process.send) {
				process.send(message);
			}
		})
		.on("disconnect", () => {
			if (process.disconnect) {
				process.disconnect();
			}
		});
}

/**
 * Builds the `stdio` option for the Wrangler CLI process.
 *
 * On macOS, a spawned process receives only the file descriptors listed in
 * `stdio`. An argument naming an open descriptor of this process, such as the
 * `/dev/fd/63` path that Bash process substitution passes for
 * `--secrets-file <(...)`, would otherwise name a closed descriptor in the CLI.
 * Those descriptors are forwarded at the same numbers so the paths stay valid.
 *
 * @param {string[]} args The arguments passed to Wrangler.
 * @returns {Array<"inherit" | "ipc" | "ignore" | number>} The `stdio` option.
 */
function getWranglerStdio(args) {
	/** @type {Array<"inherit" | "ipc" | "ignore" | number>} */
	const stdio = ["inherit", "inherit", "inherit", "ipc"];
	// Descriptors 0-2 are already inherited, and 3 is the IPC channel.
	const firstForwardedFd = 4;
	if (process.platform === "win32") {
		return stdio;
	}
	for (const arg of args) {
		const match = /^(?:-[^=]*=)?\/dev\/fd\/(\d+)$/.exec(arg);
		if (match === null) {
			continue;
		}
		const fd = Number(match[1]);
		if (fd < firstForwardedFd || !isOpenFileDescriptor(fd)) {
			continue;
		}
		while (stdio.length < fd) {
			stdio.push("ignore");
		}
		stdio[fd] = fd;
	}
	return stdio;
}

/**
 * @param {number} fd
 * @returns {boolean} Whether `fd` is an open file descriptor of this process.
 */
function isOpenFileDescriptor(fd) {
	try {
		fs.fstatSync(fd);
		return true;
	} catch {
		return false;
	}
}

// semiver implementation via https://github.com/lukeed/semiver/blob/ae7eebe6053c96be63032b14fb0b68e2553fcac4/src/index.js

/**
MIT License

Copyright (c) Luke Edwards <luke.edwards05@gmail.com> (lukeed.com)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

 */

var fn = new Intl.Collator(0, { numeric: 1 }).compare;

function semiver(a, b, bool) {
	a = a.split(".");
	b = b.split(".");

	return (
		fn(a[0], b[0]) ||
		fn(a[1], b[1]) ||
		((b[2] = b.slice(2).join(".")),
		(bool = /[.-]/.test((a[2] = a.slice(2).join(".")))),
		bool == /[.-]/.test(b[2]) ? fn(a[2], b[2]) : bool ? -1 : 1)
	);
}

// end semiver implementation

if (module === require.main) {
	wranglerProcess = runWrangler();
	for (const signal of ["SIGINT", "SIGTERM"]) {
		process.on(signal, () => {
			wranglerProcess && wranglerProcess.kill(signal);
		});
	}
}
