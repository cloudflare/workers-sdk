import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
	link,
	mkdir,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	rmdir,
	stat,
	writeFile,
} from "node:fs/promises";
import { createConnection } from "node:net";
import path from "node:path";

/**
 * Keep repository paths short: native Git adds long pack and lock filenames.
 * Hash the tuple rather than nesting namespace and repository hashes. Each
 * identifier retains 128 bits and no user input becomes a path component.
 */
export function repositoryDirectory(namespace: string, name: string): string {
	const id = createHash("sha256")
		.update(JSON.stringify([namespace, name]))
		.digest("hex")
		.slice(0, 32);
	return `${id}.git`;
}

export function repositoryPath(
	root: string,
	namespace: string,
	name: string
): string {
	return path.join(root, repositoryDirectory(namespace, name));
}

/** Do not quietly abandon repositories written by earlier unreleased layouts. */
export async function assertSupportedGitLayout(root: string): Promise<void> {
	const entries = await readdir(root, { withFileTypes: true });
	if (
		entries.some(
			(entry) =>
				entry.isDirectory() &&
				(/^[0-9a-f]{64}$/.test(entry.name) || /^artifacts[-:]/.test(entry.name))
		)
	) {
		throw new Error(
			"Local Artifacts storage uses an older draft layout. Back up your local repositories, then reset the Artifacts persistence directory before restarting."
		);
	}
}

const NAMESPACE_MARKER = "namespace.json";
const OWNER_MARKER = "owner.json";
const OWNER_MUTEX_DIR = "owner.lock";
const OWNER_MUTEX_STALE_MS = 10_000;
const OWNER_MUTEX_RETRY_MS = 25;
const OWNER_MUTEX_MAX_ATTEMPTS =
	2 * Math.ceil(OWNER_MUTEX_STALE_MS / OWNER_MUTEX_RETRY_MS);
const OWNER_STARTUP_WINDOW_MS = 10_000;
const OWNER_PROBE_TIMEOUT_MS = 250;
const OWNER_WAIT_RETRY_MS = 50;

export interface NamespaceOwnerRecord {
	pid: number;
	ownerId: string;
	token: string;
	acquiredAt: number;
	port?: number;
}

export interface NamespaceOwnershipLease {
	setPort(port: number): Promise<void>;
	release(): Promise<void>;
}

export interface AcquireNamespaceOwnershipOptions {
	namespace?: string;
	waitTimeoutMs?: number;
}

export class NamespaceOwnedByOtherProcessError extends Error {
	constructor(
		public readonly ownerPath: string,
		public readonly ownerPid: number,
		public readonly namespace?: string
	) {
		const target = namespace
			? `Local Artifacts namespace "${namespace}"`
			: `Local Artifacts namespace at ${path.dirname(ownerPath)}`;
		super(
			`${target} is currently owned by another running process (PID ${ownerPid}, lock file: ${ownerPath}). Stop the other session before retrying, or remove the lock file if that process is no longer running.`
		);
		this.name = "NamespaceOwnedByOtherProcessError";
	}
}

function isErrnoException(error: unknown, code: string): boolean {
	return (
		error instanceof Error &&
		"code" in error &&
		(error as NodeJS.ErrnoException).code === code
	);
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM means the process exists under another user; ESRCH means it exited.
		return isErrnoException(error, "EPERM");
	}
}

function isLoopbackPortReachable(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = createConnection({ host: "127.0.0.1", port });
		let settled = false;
		const finish = (reachable: boolean) => {
			if (settled) {
				return;
			}
			settled = true;
			socket.destroy();
			resolve(reachable);
		};
		socket.setTimeout(OWNER_PROBE_TIMEOUT_MS);
		socket.once("connect", () => finish(true));
		socket.once("timeout", () => finish(false));
		socket.once("error", () => finish(false));
	});
}

async function isOwnerRecordAlive(
	record: NamespaceOwnerRecord
): Promise<boolean> {
	if (!isProcessAlive(record.pid)) {
		return false;
	}
	if (record.port !== undefined) {
		return isLoopbackPortReachable(record.port);
	}
	// Before the relay binds and publishes its loopback port, treat the record as
	// live only within the bounded startup window so a crash mid-startup clears.
	return Date.now() - record.acquiredAt < OWNER_STARTUP_WINDOW_MS;
}

async function readOwnerRecord(
	ownerPath: string
): Promise<NamespaceOwnerRecord | undefined> {
	try {
		const raw = await readFile(ownerPath, "utf8");
		try {
			const parsed = JSON.parse(raw) as unknown;
			if (
				typeof parsed === "object" &&
				parsed !== null &&
				"pid" in parsed &&
				typeof parsed.pid === "number" &&
				Number.isInteger(parsed.pid) &&
				parsed.pid > 0 &&
				"ownerId" in parsed &&
				typeof parsed.ownerId === "string" &&
				"token" in parsed &&
				typeof parsed.token === "string" &&
				"acquiredAt" in parsed &&
				typeof parsed.acquiredAt === "number" &&
				Number.isFinite(parsed.acquiredAt) &&
				(!("port" in parsed) ||
					parsed.port === undefined ||
					(typeof parsed.port === "number" &&
						Number.isInteger(parsed.port) &&
						parsed.port > 0 &&
						parsed.port <= 65535))
			) {
				return {
					pid: parsed.pid,
					ownerId: parsed.ownerId,
					token: parsed.token,
					acquiredAt: parsed.acquiredAt,
					...("port" in parsed && typeof parsed.port === "number"
						? { port: parsed.port }
						: {}),
				};
			}
		} catch {}
		return undefined;
	} catch (error) {
		if (isErrnoException(error, "ENOENT")) {
			return undefined;
		}
		throw error;
	}
}

async function writeOwnerRecordAtomically(
	ownerPath: string,
	record: NamespaceOwnerRecord
): Promise<void> {
	const tempPath = `${ownerPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
	const payload = `${JSON.stringify(record)}\n`;
	try {
		await writeFile(tempPath, payload, { mode: 0o600 });
		await rename(tempPath, ownerPath);
	} catch (error) {
		await rm(tempPath, { force: true }).catch(() => {});
		throw error;
	}
}

/**
 * Serializes updates to `owner.json` across processes using an atomic `mkdir`
 * mutex so stale-lock reclaim and lease release never race with a concurrent
 * winner.
 */
async function withOwnerMutex<T>(
	persistPath: string,
	fn: () => Promise<T>
): Promise<T> {
	const mutexPath = path.join(persistPath, OWNER_MUTEX_DIR);
	for (let attempt = 0; attempt < OWNER_MUTEX_MAX_ATTEMPTS; attempt++) {
		try {
			await mkdir(mutexPath);
			try {
				return await fn();
			} finally {
				await rmdir(mutexPath).catch(() => {});
			}
		} catch (error) {
			if (!isErrnoException(error, "EEXIST")) {
				throw error;
			}
			try {
				const stats = await stat(mutexPath);
				if (stats.mtimeMs < Date.now() - OWNER_MUTEX_STALE_MS) {
					await rmdir(mutexPath).catch(() => {});
					continue;
				}
			} catch (statError) {
				if (isErrnoException(statError, "ENOENT")) {
					continue;
				}
			}
			await delay(OWNER_MUTEX_RETRY_MS);
		}
	}
	throw new Error(
		`Timed out waiting for local Artifacts ownership mutex at ${mutexPath}`
	);
}

/**
 * Returns whether `persistPath` currently has an ownership lock held by a live
 * external process or another controller in this process, without creating any
 * directories.
 */
export async function hasLiveExternalNamespaceOwner(
	persistPath: string,
	selfOwnerId: string
): Promise<boolean> {
	const existing = await readOwnerRecord(path.join(persistPath, OWNER_MARKER));
	if (!existing || existing.ownerId === selfOwnerId) {
		return false;
	}
	return isOwnerRecordAlive(existing);
}

/**
 * Atomically acquires exclusive cross-process ownership of a local Artifacts
 * namespace directory. Throws {@link NamespaceOwnedByOtherProcessError} when
 * another live owner holds the namespace past `waitTimeoutMs`; reclaims stale
 * or corrupt locks left by crashed processes.
 */
export async function acquireNamespaceOwnership(
	persistPath: string,
	ownerId: string,
	options: AcquireNamespaceOwnershipOptions = {}
): Promise<NamespaceOwnershipLease> {
	await mkdir(persistPath, { recursive: true });
	const ownerPath = path.join(persistPath, OWNER_MARKER);
	const deadline = Date.now() + (options.waitTimeoutMs ?? 0);

	while (true) {
		const outcome = await withOwnerMutex(persistPath, async () => {
			const existing = await readOwnerRecord(ownerPath);
			if (existing && (await isOwnerRecordAlive(existing))) {
				if (existing.ownerId === ownerId) {
					return { kind: "same-owner" as const };
				}
				return { kind: "busy" as const, pid: existing.pid };
			}
			const record: NamespaceOwnerRecord = {
				pid: process.pid,
				ownerId,
				token: randomUUID(),
				acquiredAt: Date.now(),
			};
			await writeOwnerRecordAtomically(ownerPath, record);
			return { kind: "acquired" as const, record };
		});

		if (outcome.kind === "same-owner") {
			return {
				async setPort(): Promise<void> {
					// Ownership is held by an earlier lease on the same controller.
				},
				async release(): Promise<void> {
					// Ownership is held by an earlier lease on the same controller.
				},
			};
		}

		if (outcome.kind === "acquired") {
			const { record } = outcome;
			let released = false;
			return {
				async setPort(port: number): Promise<void> {
					if (released) {
						return;
					}
					await withOwnerMutex(persistPath, async () => {
						if (released) {
							return;
						}
						const current = await readOwnerRecord(ownerPath);
						if (current?.token === record.token) {
							await writeOwnerRecordAtomically(ownerPath, {
								...record,
								port,
							});
						}
					}).catch(() => {});
				},
				async release(): Promise<void> {
					if (released) {
						return;
					}
					released = true;
					await withOwnerMutex(persistPath, async () => {
						const current = await readOwnerRecord(ownerPath);
						if (current?.token === record.token) {
							await rm(ownerPath, { force: true });
						}
					}).catch(() => {});
				},
			};
		}

		const remaining = deadline - Date.now();
		if (remaining <= 0) {
			throw new NamespaceOwnedByOtherProcessError(
				ownerPath,
				outcome.pid,
				options.namespace
			);
		}
		await delay(Math.min(OWNER_WAIT_RETRY_MS, remaining));
	}
}

export interface LocalNamespaceRecord {
	namespace: string;
	createdAt: string;
}

/**
 * Resolves a path to its canonical real path without creating missing
 * directories, so processes sharing a persistence root agree on the same scope
 * even across symlinks or before `<persist>/artifacts` exists on disk.
 */
export async function canonicaliseArtifactsRoot(root: string): Promise<string> {
	const resolved = path.resolve(root);
	const missingSegments: string[] = [];
	let current = resolved;
	while (true) {
		try {
			const real = await realpath(current);
			const canonical = path.join(real, ...missingSegments.reverse());
			return process.platform === "win32" ? canonical.toLowerCase() : canonical;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				throw error;
			}
			const parent = path.dirname(current);
			if (parent === current) {
				return process.platform === "win32" ? resolved.toLowerCase() : resolved;
			}
			missingSegments.push(path.basename(current));
			current = parent;
		}
	}
}

/**
 * Namespace directories are hashed, so record the name beside them. Tools
 * without an Artifacts binding, such as `cf --local`, find namespaces this way.
 * Returns the namespace's recorded creation time.
 */
export async function recordLocalNamespace(
	persistPath: string,
	namespace: string
): Promise<LocalNamespaceRecord> {
	const marker = path.join(persistPath, NAMESPACE_MARKER);
	const existing = await readNamespaceMarker(marker);
	if (existing?.namespace === namespace) {
		return existing;
	}
	const record = { namespace, createdAt: new Date().toISOString() };
	const payload = `${JSON.stringify(record)}\n`;
	// Write to a sibling temp file first so readers never see a half-written
	// marker, then atomically link into place without clobbering a concurrent
	// creator's `createdAt`.
	const temp = path.join(
		persistPath,
		`.${NAMESPACE_MARKER}.${randomBytes(8).toString("hex")}.tmp`
	);
	await writeFile(temp, payload);
	try {
		try {
			await link(temp, marker);
			return record;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "EEXIST") {
				const winner = await readNamespaceMarker(marker);
				if (winner?.namespace === namespace) {
					return winner;
				}
			} else if (code !== "EXDEV" && code !== "EPERM" && code !== "ENOTSUP") {
				throw error;
			}
		}
		// Existing file was unreadable/corrupt or hard links are unsupported:
		// replace atomically via rename.
		await rename(temp, marker);
		return record;
	} finally {
		await rm(temp, { force: true }).catch(() => {});
	}
}

/**
 * Lists namespaces recorded under the Artifacts persistence root. A directory
 * only counts when its recorded name hashes back to it.
 */
export async function findLocalNamespaces(
	root: string,
	namespaceDirectory: (namespace: string) => string
): Promise<string[]> {
	let entries;
	try {
		entries = await readdir(root, { withFileTypes: true });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return [];
		}
		throw error;
	}
	const namespaces: string[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory() || !/^[0-9a-f]{32}$/.test(entry.name)) {
			continue;
		}
		const record = await readNamespaceMarker(
			path.join(root, entry.name, NAMESPACE_MARKER)
		);
		if (record && namespaceDirectory(record.namespace) === entry.name) {
			namespaces.push(record.namespace);
		}
	}
	return namespaces.sort();
}

async function readNamespaceMarker(
	marker: string
): Promise<LocalNamespaceRecord | undefined> {
	try {
		const value = JSON.parse(await readFile(marker, "utf8")) as unknown;
		if (
			typeof value === "object" &&
			value !== null &&
			"namespace" in value &&
			typeof value.namespace === "string" &&
			"createdAt" in value &&
			typeof value.createdAt === "string"
		) {
			return { namespace: value.namespace, createdAt: value.createdAt };
		}
	} catch {}
	return undefined;
}
