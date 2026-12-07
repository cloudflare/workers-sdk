import fs from "node:fs";
import path from "node:path";
import { onExit } from "signal-exit";
import { removeDirSync } from "./fs-helpers";

/**
 * A short-lived directory. Automatically removed when the process exits, but
 * can be removed earlier by calling `remove()`.
 */
export interface EphemeralDirectory {
	path: string;
	remove(): void;
}

/**
 * Gets the path to the project's `.wrangler` folder.
 */
export function getWranglerHiddenDirPath(
	projectRoot: string | undefined
): string {
	projectRoot ??= process.cwd();
	return path.join(projectRoot, ".wrangler");
}

/**
 * Maximum age of a `.wrangler/tmp/*` entry before we treat it as orphaned and
 * eligible for the startup sweep. Tuned to avoid touching any directory a
 * concurrent wrangler session might still own.
 */
const STALE_WRANGLER_TMP_DIR_MS = 24 * 60 * 60 * 1000;

/**
 * How often a running owner refreshes its owner file. It must stay well below
 * `STALE_WRANGLER_TMP_DIR_MS`, so an owner that is still running never looks
 * stale to the sweep.
 */
const OWNER_HEARTBEAT_MS = 60 * 60 * 1000;

/**
 * Tracks tmp roots already swept by this process so repeated
 * `getWranglerTmpDir` calls within one wrangler invocation only scan once.
 */
const sweptTmpRoots = new Set<string>();

/**
 * Suffix of the sibling file that records the PID of the process owning a
 * temporary directory. The directory name itself is unchanged, because it can
 * appear in user-facing output such as the startup profile path.
 */
const OWNER_FILE_SUFFIX = ".pid";

/**
 * Path of the owner file for the temporary directory at `dirPath`.
 */
function ownerFilePath(dirPath: string): string {
	return `${dirPath}${OWNER_FILE_SUFFIX}`;
}

/**
 * Reads the PID of the process that owns a temporary directory. Returns
 * `undefined` for directories without a valid owner file, such as those made
 * by older versions of wrangler.
 */
function readOwnerPid(dirPath: string): number | undefined {
	try {
		const pid = Number(fs.readFileSync(ownerFilePath(dirPath), "utf8").trim());
		return Number.isInteger(pid) && pid > 0 ? pid : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Whether a process with the given ID is still running. `EPERM` means it
 * exists but belongs to another user, so it still counts as alive.
 */
function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * Whether the directory's owner is still running. A PID alone is not enough:
 * the OS can reuse it for an unrelated process after a crash, so the owner
 * must also have refreshed its owner file within the staleness threshold.
 */
function isLiveOwner(dirPath: string): boolean {
	const pid = readOwnerPid(dirPath);
	if (pid === undefined || !isProcessAlive(pid)) {
		return false;
	}
	try {
		const heartbeatMs = fs.statSync(ownerFilePath(dirPath)).mtimeMs;
		return heartbeatMs >= Date.now() - STALE_WRANGLER_TMP_DIR_MS;
	} catch {
		return false;
	}
}

/**
 * Refreshes the owner file's modification time, which the sweep uses as the
 * owner's heartbeat. Best effort: the directory may already be gone.
 */
function touchOwnerFile(dirPath: string): void {
	try {
		const now = new Date();
		fs.utimesSync(ownerFilePath(dirPath), now, now);
	} catch {
		/* best effort */
	}
}

/**
 * Removes stale `.wrangler/tmp/*` entries left behind by previous wrangler
 * sessions that exited abnormally (SIGKILL, OOM, host crash) and so missed
 * the `signal-exit` cleanup. Runs at most once per tmp root per process.
 *
 * Exported for tests.
 */
export function sweepStaleWranglerTmpDirs(tmpRoot: string): void {
	if (sweptTmpRoots.has(tmpRoot)) {
		return;
	}
	sweptTmpRoots.add(tmpRoot);

	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(tmpRoot, { withFileTypes: true });
	} catch {
		return;
	}

	const dirNames = new Set(
		entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
	);
	const cutoff = Date.now() - STALE_WRANGLER_TMP_DIR_MS;
	for (const entry of entries) {
		// Owner files whose directory has already been removed are orphans.
		if (entry.isFile() && entry.name.endsWith(OWNER_FILE_SUFFIX)) {
			const dirName = entry.name.slice(0, -OWNER_FILE_SUFFIX.length);
			if (!dirNames.has(dirName)) {
				removeFileQuietly(path.join(tmpRoot, entry.name));
			}
			continue;
		}
		if (!entry.isDirectory()) {
			continue;
		}
		// An idle session's directory keeps an old mtime while it is still in
		// use, so a live owner must be checked before the age.
		const entryPath = path.join(tmpRoot, entry.name);
		if (isLiveOwner(entryPath)) {
			continue;
		}
		try {
			if (fs.statSync(entryPath).mtimeMs < cutoff) {
				removeDirSync(entryPath);
				removeFileQuietly(ownerFilePath(entryPath));
			}
		} catch {
			/* best effort - another process may have removed it first */
		}
	}
}

/**
 * Deletes a file, ignoring errors such as the file already being gone.
 */
function removeFileQuietly(filePath: string): void {
	try {
		fs.rmSync(filePath, { force: true });
	} catch {
		/* best effort */
	}
}

/**
 * Gets a temporary directory in the project's `.wrangler` folder with the
 * specified prefix. We create temporary directories in `.wrangler` as opposed
 * to the OS's temporary directory to avoid issues with different drive letters
 * on Windows. For example, when `esbuild` outputs a file to a different drive
 * than the input sources, the generated source maps are incorrect.
 */
export function getWranglerTmpDir(
	projectRoot: string | undefined,
	prefix: string,
	cleanup = true
): EphemeralDirectory {
	const tmpRoot = path.join(getWranglerHiddenDirPath(projectRoot), "tmp");
	fs.mkdirSync(tmpRoot, { recursive: true });
	sweepStaleWranglerTmpDirs(tmpRoot);

	const tmpPrefix = path.join(tmpRoot, `${prefix}-`);
	const tmpDir = fs.realpathSync(fs.mkdtempSync(tmpPrefix));
	// Record the owner so the startup sweep skips this directory while we run.
	fs.writeFileSync(ownerFilePath(tmpDir), String(process.pid));
	// Unref'd so the heartbeat alone never keeps the process alive.
	const heartbeat = setInterval(
		() => touchOwnerFile(tmpDir),
		OWNER_HEARTBEAT_MS
	);
	heartbeat.unref();

	const cleanupDir = () => {
		clearInterval(heartbeat);
		if (cleanup) {
			try {
				removeDirSync(tmpDir);
			} catch {
				/* best effort */
			}
			removeFileQuietly(ownerFilePath(tmpDir));
		}
	};
	const removeExitListener = onExit(cleanupDir);

	return {
		path: tmpDir,
		remove() {
			removeExitListener();
			cleanupDir();
		},
	};
}
