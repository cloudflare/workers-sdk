import { join } from "node:path";
import { stripAnsi } from "@cloudflare/cli-shared-helpers";
import { overrideConfigEnv } from "@cloudflare/mock-npm-registry/config-env";
import { spawn } from "cross-spawn";
import treeKill from "tree-kill";
import type {
	ChildProcess,
	ChildProcessWithoutNullStreams,
	SpawnOptionsWithoutStdio,
} from "node:child_process";
import type { Writable } from "node:stream";

const packageManagerCaches = new WeakMap<Writable, string>();

/**
 * Keep each attempt's package cache outside the project C3 commits to Git.
 * @param logStream The attempt's shared log stream.
 * @param projectPath Absolute path of the scaffolded project.
 */
export function registerPackageManagerCache(
	logStream: Writable,
	projectPath: string
) {
	packageManagerCaches.set(logStream, `${projectPath}-package-cache`);
}

function getSpawnEnv(logStream: Writable, env: NodeJS.ProcessEnv | undefined) {
	const inherited = { ...testEnv, ...env };
	const cache = packageManagerCaches.get(logStream);
	if (cache === undefined) {
		return inherited;
	}
	return {
		...overrideConfigEnv(inherited, {
			cache: join(cache, "npm"),
			"store-dir": join(cache, "pnpm", "store"),
		}).env,
		PNPM_HOME: join(cache, "pnpm"),
		YARN_CACHE_FOLDER: join(cache, "yarn"),
		// Generators such as create-hono download archives into an XDG cache.
		// Concurrent attempts must not extract an archive another is still writing.
		XDG_CACHE_HOME: join(cache, "xdg"),
	};
}

/**
 * Spawn a child process and attach a handler that will log any output from
 * `stdout` or errors from `stderr` to a dedicated log file.
 *
 * @param args The command and arguments as an array
 * @param opts Additional options to be passed to the `spawn` call
 * @param logStream A write stream to the log file for the test
 * @returns the child process that was created
 */

export const spawnWithLogging = (
	args: string[],
	opts: SpawnOptionsWithoutStdio,
	logStream: Writable
) => {
	const [cmd, ...argv] = args;

	if (overriddenConfigEnv.length > 0) {
		logStream.write(
			`\nInherited package manager config overridden: ${overriddenConfigEnv.join(", ")}\n`
		);
	}

	logStream.write(`\nRunning command: ${[cmd, ...argv].join(" ")}\n\n`);

	const proc = spawn(cmd, argv, {
		...opts,
		env: getSpawnEnv(logStream, opts.env),
	});

	proc.stdout.on("data", (data) => {
		// A timed-out attempt can close its log before the child stops emitting.
		if (logStream.writableEnded || logStream.destroyed) {
			return;
		}
		const lines: string[] = data.toString().split("\n");

		lines.forEach((line) => {
			const stripped = stripAnsi(line).trim();
			if (stripped.length > 0) {
				logStream.write(`${stripped}\n`);
			}
		});
	});

	proc.stderr.on("data", (data) => {
		if (!logStream.writableEnded && !logStream.destroyed) {
			logStream.write(data);
		}
	});

	return proc;
}; /**
 * An async function that waits on a spawned process to run to completion, collecting
 * any output or errors from `stdout` and `stderr`, respectively.
 *
 * @param proc The child process to wait for
 * @param onData An optional handler to be called on `stdout.on('data')`
 */

export const waitForExit = async (
	proc: ChildProcessWithoutNullStreams,
	onData?: (chunk: string) => void
) => {
	const stdout: string[] = [];
	const stderr: string[] = [];

	await new Promise((resolve, rejects) => {
		proc.stdout.on("data", (data) => {
			stdout.push(data);
			try {
				if (onData) {
					onData(data);
				}
			} catch (error) {
				// Close the input stream so the process can exit properly
				proc.stdin.end();
				throw error;
			}
		});

		proc.stderr.on("data", (data) => {
			stderr.push(data);
		});

		proc.on("close", (code) => {
			if (code === 0) {
				resolve(null);
			} else {
				rejects({
					code,
					output: stdout.join("\n").trim(),
					errors: stderr.join("\n").trim(),
				});
			}
		});

		proc.on("error", (exitCode) => {
			rejects({
				exitCode,
				output: stdout.join("\n").trim(),
				errors: stderr.join("\n").trim(),
			});
		});
	});

	return {
		output: stdout.join("\n").trim(),
		errors: stderr.join("\n").trim(),
	};
};

// Settings that would otherwise be inherited from the workers-sdk workspace,
// where they are wrong for the throwaway projects these tests scaffold.
// `overrideConfigEnv` is used rather than assignment because an inherited
// variable spelled differently to the override would still win, unpredictably,
// on Windows.
const configEnv = overrideConfigEnv(process.env, {
	// Scaffolded projects intentionally test the latest framework releases.
	"minimum-release-age": "0",
	// Give each project its own cache, so parallel installs don't race.
	cache: "./.npm/cache",
});

/** Inherited variables dropped above, logged with each test as a breadcrumb. */
const overriddenConfigEnv = configEnv.removed;

export const testEnv = {
	...configEnv.env,
	// Strip secrets that should never be accessible to spawned processes.
	// These tests scaffold third-party framework projects and run their code
	// (npm install, postinstall scripts, dev servers, etc.) which we do not control.
	CLOUDFLARE_API_TOKEN: undefined,
	CLOUDFLARE_ACCOUNT_ID: undefined,
	GITHUB_TOKEN: undefined,
	TURBO_API: undefined,
	TURBO_TEAM: undefined,
	TURBO_TOKEN: undefined,
	TURBO_REMOTE_CACHE_SIGNATURE_KEY: undefined,
	// The following env vars are set to ensure that package managers
	// do not use the same global cache and accidentally hit race conditions.
	YARN_CACHE_FOLDER: "./.yarn/cache",
	YARN_ENABLE_GLOBAL_CACHE: "false",
	PNPM_HOME: "./.pnpm",
	// unset the VITEST env variable as this causes e2e issues with some frameworks
	VITEST: undefined,
};

export function kill(proc: ChildProcess) {
	return new Promise<void>(
		(resolve) => proc.pid && treeKill(proc.pid, "SIGINT", () => resolve())
	);
}
