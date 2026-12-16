import { Buffer } from "node:buffer";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdtemp, open, rename, unlink } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { removeDir } from "@cloudflare/workers-utils/fs-helpers";
import type { FileHandle } from "node:fs/promises";

const decoder = new TextDecoder();
type GitOptions = {
	allowFailure?: boolean;
	timeout?: number;
	httpAuthorization?: { origin: string; value: string };
	signal?: AbortSignal;
	/** Bytes written to Git's standard input. */
	input?: Uint8Array;
};
type GitResult = { stdout: Buffer; stderr: Buffer; status: number };

// Git runs on the host, never in the user's Worker. Do not inherit Cloudflare
// tokens, Git config overrides, or credential helpers from the invoking shell.
export function gitEnvironment(
	source: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
	const keep = [
		"PATH",
		"SystemRoot",
		"WINDIR",
		"PATHEXT",
		"TMP",
		"TEMP",
		"TMPDIR",
		"LANG",
		// Explicit host CA bundles may be used to trust a private HTTPS Git origin.
		// Do not inherit other Git TLS overrides (especially GIT_SSL_NO_VERIFY),
		// credential helpers, or HTTP headers from the host environment.
		"GIT_SSL_CAINFO",
	];
	const env: NodeJS.ProcessEnv = {};
	for (const key of keep) {
		const value = source[key];
		if (value !== undefined) {
			env[key] = value;
		}
	}
	return {
		...env,
		// libcurl can consult ~/.netrc even with Git credential helpers disabled.
		// Point HOME at a unique, nonexistent path rather than the host account.
		HOME: path.join(tmpdir(), `miniflare-artifacts-home-${randomUUID()}`),
		GIT_CONFIG_NOSYSTEM: "1",
		// Git for Windows cannot read null-device paths. A unique, nonexistent
		// config path prevents it from falling back to the host's Git settings.
		GIT_CONFIG_GLOBAL:
			process.platform === "win32"
				? path.join(tmpdir(), `miniflare-artifacts-empty-${randomUUID()}`)
				: devNull,
		GIT_CONFIG_COUNT: "1",
		GIT_CONFIG_KEY_0: "credential.helper",
		GIT_CONFIG_VALUE_0: "",
		GIT_TERMINAL_PROMPT: "0",
	};
}

/**
 * Stop a Git invocation's process tree so HTTPS helpers cannot keep its pipes open.
 * POSIX invocations own a process group; Windows requires taskkill /T.
 */
export function stopGitProcess(child: ChildProcessWithoutNullStreams): void {
	if (process.platform === "win32" && child.pid !== undefined) {
		// Git for Windows can spawn git-remote-https; killing only git leaves it alive.
		const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
			windowsHide: true,
			stdio: "ignore",
		});
		killer.once("error", () => child.kill());
		killer.unref();
	} else if (child.pid !== undefined) {
		try {
			process.kill(-child.pid, "SIGTERM");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
				child.kill();
			}
		}
	} else {
		child.kill();
	}
	child.stdin.destroy();
	child.stdout.destroy();
	child.stderr.destroy();
}

/** Require Git 2.32's GIT_CONFIG_GLOBAL to isolate native Git subprocesses. */
export function assertSupportedGitVersion(output: string): void {
	const match = /^git version (\d+)\.(\d+)(?:\.\d+)?(?:[.+ -][^\r\n]*)?$/.exec(
		output.trim()
	);
	const major = Number(match?.[1]);
	const minor = Number(match?.[2]);
	const supported =
		match !== null &&
		Number.isSafeInteger(major) &&
		Number.isSafeInteger(minor) &&
		(major > 2 || (major === 2 && minor >= 32));
	if (!supported) {
		const found =
			match && Number.isSafeInteger(major) && Number.isSafeInteger(minor)
				? ` Found ${match[0]}.`
				: " Could not determine Git version from `git --version`.";
		throw new Error(
			`Local Artifacts requires Git 2.32 or newer.${found} Upgrade Git, then restart your dev server or test runner.`
		);
	}
}

/** Verify host Git at startup and report how to install or upgrade it. */
export async function assertGitAvailable(): Promise<void> {
	let version: string;
	try {
		const result = await runGit(["--version"], { timeout: 30_000 });
		version = decoder.decode(result.stdout);
	} catch (error) {
		throw new Error(
			"Local Artifacts requires Git 2.32 or newer on PATH. Install Git, then restart your dev server or test runner.",
			{ cause: error }
		);
	}
	assertSupportedGitVersion(version);
}

/** Override repository-local hook configuration for any host Git command. */
export function gitArgumentsWithoutHooks(args: string[]): string[] {
	// Command-line config outranks repository-local config; environment config
	// does not. Use a nonexistent path that is unique for each invocation.
	const noHooks = path.join(
		tmpdir(),
		`miniflare-artifacts-no-hooks-${randomUUID()}`
	);
	return ["-c", `core.hooksPath=${noHooks}`, ...args];
}

export async function runGit(
	args: string[],
	options: GitOptions = {}
): Promise<GitResult> {
	return new Promise((resolve, reject) => {
		const env = gitEnvironment();
		if (options.httpAuthorization) {
			env.GIT_CONFIG_COUNT = "2";
			env.GIT_CONFIG_KEY_1 = `http.${options.httpAuthorization.origin}/.extraHeader`;
			env.GIT_CONFIG_VALUE_1 = options.httpAuthorization.value;
		}
		const child = spawn("git", gitArgumentsWithoutHooks(args), {
			env,
			stdio: ["pipe", "pipe", "pipe"],
			detached: process.platform !== "win32",
			signal: options.signal,
		});
		if (options.signal?.aborted) {
			stopGitProcess(child);
		} else {
			options.signal?.addEventListener("abort", stop, { once: true });
		}
		function stop() {
			stopGitProcess(child);
		}
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		const timeout = setTimeout(
			() => stopGitProcess(child),
			options.timeout ?? 300_000
		);
		timeout.unref();
		child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
		child.once("error", (error) => {
			// Node emits AbortError before other abort listeners can stop Git's
			// process group. Keep that listener until the abort finishes.
			if ((error as NodeJS.ErrnoException).code !== "ABORT_ERR") {
				options.signal?.removeEventListener("abort", stop);
			}
			clearTimeout(timeout);
			reject(error);
		});
		child.once("close", (status) => {
			options.signal?.removeEventListener("abort", stop);
			clearTimeout(timeout);
			const result = {
				stdout: Buffer.concat(stdout),
				stderr: Buffer.concat(stderr),
				status: status ?? 1,
			};
			if (result.status === 0 || options.allowFailure) {
				resolve(result);
			} else {
				reject(
					new Error(
						decoder.decode(result.stderr).trim() ||
							`git ${args[0]} exited with status ${result.status}`
					)
				);
			}
		});
		// Git may exit before reading all its input; that surfaces as its status.
		child.stdin.on("error", () => {});
		child.stdin.end(options.input);
	});
}

export interface RepositoryState {
	defaultBranch: string;
	refs: Record<string, string>;
}

export interface GitPerson {
	name: string;
	email: string;
}

export interface CommitMetadata {
	hash: string;
	treeHash: string;
	message: string;
	author: GitPerson;
	committer: GitPerson;
	parents: string[];
	authoredAt: number;
	committedAt: number;
}

export type GitTreeEntryType = "tree" | "blob" | "symlink" | "gitlink" | "exec";

export interface GitTreeEntry {
	name: string;
	mode: string;
	hash: string;
	type: GitTreeEntryType;
	size?: number;
}

export interface GitTreePathEntry extends GitTreeEntry {
	path: string;
}

export interface GitTreeLookup {
	ref?: string;
	path?: string;
	recursive?: boolean;
	limit?: number;
	maxDepth?: number;
	cursor?: string;
}

export interface GitTreeListing {
	treeHash: string;
	path: string;
	truncated: boolean;
	entries: GitTreePathEntry[];
	cursor?: string;
	incomplete?: boolean;
}

export type GitRefKind = "branch" | "tag" | "other";

export interface GitRefEntry {
	name: string;
	shortName: string;
	kind: GitRefKind;
	hash: string;
	peeledHash?: string;
}

export interface GitHeadRef {
	target: string;
	hash: string | null;
}

export interface GitListRefsOptions {
	prefix?: string;
	limit?: number;
	cursor?: string;
}

export interface GitListRefsResult {
	head: GitHeadRef;
	refs: GitRefEntry[];
	cursor?: string;
}

type GitObjectType = "blob" | "tree" | "commit" | "tag";

export const DEFAULT_LIST_REFS_LIMIT = 100;
export const MAX_LIST_REFS_LIMIT = 100;
export const MAX_REF_PREFIX_LENGTH = 256;
export const MAX_REF_CURSOR_LENGTH = 16384;

export const DEFAULT_TREE_LIMIT = 1000;
export const MAX_TREE_LIMIT = 1000;
export const MAX_TREE_DEPTH = 64;
export const MAX_TREE_CURSOR_LENGTH = 8192;

const EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const HEX40_PATTERN = /^[0-9a-f]{40}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const textEncoder = new TextEncoder();
const strictUtf8Decoder = new TextDecoder("utf-8", {
	fatal: true,
	ignoreBOM: false,
});

/**
 * Artifacts' documented per-file limit (32 MiB). Larger blobs cannot be
 * pushed, and reading one reports `MEMORY_LIMIT`.
 */
export const MAX_BLOB_BYTES = 32 * 1024 * 1024;

/** A Git object too large to return through the binding (`MEMORY_LIMIT`). */
export class GitObjectTooLargeError extends Error {
	constructor(hash: string) {
		super(`Git object ${hash} exceeds the ${MAX_BLOB_BYTES} byte limit`);
	}
}

/** Caller input rejected by a Git read operation (`INVALID_INPUT`). */
export class GitInvalidInputError extends Error {
	constructor(message: string) {
		super(message);
	}
}

export class LocalRepositoryStorageError extends Error {
	constructor(
		readonly kind: "creation-lock" | "on-disk-conflict",
		message: string
	) {
		super(message);
	}
}

/** Only one host process may publish a repository at this path at a time. */
export async function withRepositoryCreationLock<T>(
	repository: string,
	action: () => Promise<T>
): Promise<T> {
	const name = createHash("sha256")
		.update(path.basename(repository))
		.digest("hex")
		.slice(0, 32);
	const lockPath = path.join(
		path.dirname(repository),
		`.artifacts-create-${name}.lock`
	);
	let lock: FileHandle;
	try {
		lock = await open(lockPath, "wx", 0o600);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") {
			throw new LocalRepositoryStorageError(
				"creation-lock",
				`Another local process is creating this Git repository. Stop it and retry; if it crashed, remove "${lockPath}" only after confirming no process uses this storage path.`
			);
		}
		throw error;
	}
	try {
		return await action();
	} finally {
		await lock.close();
		await unlink(lockPath);
	}
}

/** Repository-scoped Git operations; clone/init are supported before it exists. */
export class GitClient {
	constructor(
		readonly repository: string,
		private readonly signal?: AbortSignal
	) {}

	/** Create a client for another repository with the same cancellation signal. */
	withRepository(repository: string): GitClient {
		return new GitClient(repository, this.signal);
	}

	private git(args: string[], options?: GitOptions): Promise<GitResult> {
		return runGit(["-C", this.repository, ...args], {
			...options,
			signal: this.signal,
		});
	}

	async init(defaultBranch: string): Promise<void> {
		await runGit(
			["init", "--bare", `--initial-branch=${defaultBranch}`, this.repository],
			{ signal: this.signal }
		);
	}

	async forkFrom(
		source: GitClient,
		branch: string,
		defaultBranchOnly: boolean
	): Promise<void> {
		const sourceBranch = `refs/heads/${branch}`;
		const validBranch = await runGit(["check-ref-format", sourceBranch], {
			allowFailure: true,
			signal: this.signal,
		});
		if (validBranch.status !== 0) {
			throw new Error("Git fork source branch is invalid");
		}
		const sourceRepository = await source.git(
			["rev-parse", "--is-bare-repository"],
			{ allowFailure: true }
		);
		if (sourceRepository.status !== 0) {
			throw new Error("Git fork source is not a repository");
		}
		const sourceHasBranch = await source.git(
			["rev-parse", "--verify", "--quiet", sourceBranch],
			{ allowFailure: true }
		);
		if (defaultBranchOnly && sourceHasBranch.status === 0) {
			await runGit(
				[
					"clone",
					"--bare",
					"--local",
					"--single-branch",
					"--branch",
					branch,
					source.repository,
					this.repository,
				],
				{ signal: this.signal }
			);
		} else if (defaultBranchOnly) {
			// Only an unborn HEAD on the requested branch permits an empty fork.
			// A typo or a missing source must never create a repository instead.
			const head = await source.git(["symbolic-ref", "HEAD"], {
				allowFailure: true,
			});
			if (
				head.status !== 0 ||
				decoder.decode(head.stdout).trim() !== sourceBranch
			) {
				throw new Error("Git fork source branch does not exist");
			}
			await this.init(branch);
		} else {
			await runGit(
				["clone", "--bare", "--local", source.repository, this.repository],
				{ signal: this.signal }
			);
		}
	}

	async importFrom(
		url: string,
		branch?: string,
		depth?: number
	): Promise<void> {
		return withRepositoryCreationLock(this.repository, async () => {
			await assertImportTargetAvailable(this.repository);
			const source = importSource(url);
			if (depth !== undefined && (!Number.isSafeInteger(depth) || depth < 1)) {
				throw new RangeError("Git import depth must be a positive integer");
			}
			// Clone into a private, atomically reserved sibling. Even if another
			// process creates the final path during the clone, cleanup only touches
			// the directory we own, never that other process's repository.
			const staged = await mkdtemp(
				path.join(path.dirname(this.repository), ".artifacts-import-")
			);
			// An import may carry credentials. Never let Git redirect them to a
			// different destination (or silently expand the requested network access).
			const args = [
				"-c",
				"http.followRedirects=false",
				"-c",
				"protocol.ext.allow=never",
				"-c",
				"protocol.ssh.allow=never",
				"clone",
				"--bare",
			];
			if (branch) {
				args.push("--branch", branch, "--single-branch");
			}
			if (depth !== undefined) {
				// Git's local-path optimization ignores --depth. Use its transport
				// instead; --no-local has no effect on network remotes.
				args.push("--depth", String(depth), "--no-local");
			}
			args.push(source.url, staged);
			try {
				await runGit(args, {
					httpAuthorization: source.authorization,
					signal: this.signal,
				});
				// A bare clone records remote.origin.url in its local Git config. It may
				// include credentials used only for the import. Never retain the remote.
				await new GitClient(staged, this.signal).git([
					"remote",
					"remove",
					"origin",
				]);
				await assertImportTargetAvailable(this.repository);
				await rename(staged, this.repository);
			} catch (error) {
				// Git errors can echo URL credentials; do not propagate the raw error.
				// A failed clone can also leave a config containing the import URL.
				try {
					await removeDir(staged);
				} catch {
					throw new Error(
						`Git import failed and the partial repository at "${staged}" could not be removed. Delete it before retrying.`
					);
				}
				throw safeImportError(error);
			}
		});
	}

	async configure(generation: string): Promise<void> {
		await this.git(["config", "http.receivepack", "true"]);
		await this.git(["config", "local-artifacts.generation", generation]);
	}

	async generation(): Promise<string | null> {
		const result = await this.git(
			["config", "--get", "local-artifacts.generation"],
			{ allowFailure: true }
		);
		return result.status === 0 ? decoder.decode(result.stdout).trim() : null;
	}

	/** Counts the objects reachable from every ref, as a fork reports them. */
	async objectCount(): Promise<number> {
		const result = await this.git([
			"rev-list",
			"--objects",
			"--all",
			"--count",
		]);
		return Number.parseInt(decoder.decode(result.stdout).trim(), 10) || 0;
	}

	async state(): Promise<RepositoryState> {
		const refsOutput = await this.git([
			"for-each-ref",
			"--format=%(refname)%00%(objectname)",
		]);
		const refs: Record<string, string> = {};
		for (const line of decoder.decode(refsOutput.stdout).trim().split("\n")) {
			if (!line) {
				continue;
			}
			const [name, oid] = line.split("\0");
			if (name && oid) {
				refs[name] = oid;
			}
		}
		const head = await this.git(["symbolic-ref", "HEAD"], {
			allowFailure: true,
		});
		const defaultBranch =
			decoder
				.decode(head.stdout)
				.trim()
				.replace(/^refs\/heads\//, "") || "main";
		return { defaultBranch, refs };
	}

	async readBlob(hash: string): Promise<{ data: string } | null> {
		if ((await this.objectType(hash)) !== "blob") {
			return null;
		}
		return this.readBlobData(hash);
	}

	async readTree(hash: string): Promise<GitTreeEntry[] | null> {
		const type = await this.objectType(hash);
		if (type === null) {
			return null;
		}
		if (type !== "tree" && type !== "commit") {
			throw new GitInvalidInputError(
				`Invalid object requested. SHA must identify a commit or a tree. ${hash} is a ${type}.`
			);
		}
		let treeHash = hash;
		if (type === "commit") {
			const resolved = await this.git(
				["rev-parse", "--verify", "--quiet", `${hash}^{tree}`],
				{ allowFailure: true }
			);
			if (resolved.status !== 0) {
				return null;
			}
			treeHash = decoder.decode(resolved.stdout).trim();
		}
		const tree = await this.git(["ls-tree", "-z", treeHash]);
		return parseLsTree(decoder.decode(tree.stdout), false);
	}

	async readTreeAtPath(
		options: GitTreeLookup = {}
	): Promise<GitTreeListing | null> {
		const recursive = options.recursive === true;
		const limit = options.limit ?? DEFAULT_TREE_LIMIT;
		if (
			typeof limit !== "number" ||
			!Number.isSafeInteger(limit) ||
			limit < 1 ||
			limit > MAX_TREE_LIMIT
		) {
			throw new GitInvalidInputError(
				`Invalid limit: must be between 1 and ${MAX_TREE_LIMIT}.`
			);
		}
		const maxDepth = options.maxDepth ?? MAX_TREE_DEPTH;
		if (
			typeof maxDepth !== "number" ||
			!Number.isSafeInteger(maxDepth) ||
			maxDepth < 1 ||
			maxDepth > MAX_TREE_DEPTH
		) {
			throw new GitInvalidInputError(
				`Invalid maxDepth: must be between 1 and ${MAX_TREE_DEPTH}.`
			);
		}
		if (
			options.ref !== undefined &&
			(typeof options.ref !== "string" || options.ref.length === 0)
		) {
			throw new GitInvalidInputError("Invalid ref: must not be empty.");
		}
		if (options.path !== undefined && typeof options.path !== "string") {
			throw new GitInvalidInputError("Invalid path: must be a string.");
		}
		const normalizedPath = normalizeTreePath(options.path);
		if (normalizedPath === null) {
			throw new GitInvalidInputError(
				'Invalid path: must not contain ".." or invalid Unicode.'
			);
		}

		const decodedCursor =
			options.cursor !== undefined
				? decodeTreeCursor(options.cursor, {
						ref: options.ref,
						path: normalizedPath,
						recursive,
						maxDepth,
					})
				: null;

		let targetTreeHash: string | null;
		if (decodedCursor !== null) {
			targetTreeHash = decodedCursor.tree;
			if (targetTreeHash !== EMPTY_TREE_HASH) {
				const type = await this.objectType(targetTreeHash);
				if (type === null) {
					return null;
				}
				if (type !== "tree") {
					throw new GitInvalidInputError("Invalid cursor.");
				}
			}
		} else {
			const commit = await this.resolveCommit(options.ref ?? "HEAD");
			if (!commit) {
				return null;
			}
			const rootTreeResult = await this.git(
				["rev-parse", "--verify", "--quiet", `${commit}^{tree}`],
				{ allowFailure: true }
			);
			if (rootTreeResult.status !== 0) {
				return null;
			}
			const rootTreeHash = decoder.decode(rootTreeResult.stdout).trim();
			if (normalizedPath === "") {
				targetTreeHash = rootTreeHash;
			} else {
				targetTreeHash = await this.resolveSubtreeHash(
					rootTreeHash,
					normalizedPath.split("/")
				);
				if (!targetTreeHash) {
					return null;
				}
			}
		}

		const entries: GitTreePathEntry[] = [];
		let hasMore = false;
		let depthTruncated = decodedCursor?.depthTruncated === true;
		let pastCursor = decodedCursor === null;
		const afterPath = decodedCursor?.after ?? "";
		const afterDir = decodedCursor?.afterDir ?? false;
		const afterSegments = afterPath === "" ? [] : afterPath.split("/");

		const walk = async (
			treeHash: string,
			prefix: string,
			depth: number
		): Promise<void> => {
			if (hasMore || treeHash === EMPTY_TREE_HASH) {
				return;
			}
			const listed = await this.listTreeEntriesWithSizes(treeHash);
			for (const entry of listed) {
				if (hasMore) {
					return;
				}
				const entryPath = prefix ? `${prefix}/${entry.name}` : entry.name;
				const isDir = entry.type === "tree";

				if (!pastCursor) {
					if (entryPath === afterPath) {
						if (
							isDir &&
							afterDir &&
							recursive &&
							entry.hash !== EMPTY_TREE_HASH
						) {
							if (depth < maxDepth) {
								pastCursor = true;
								await walk(entry.hash, entryPath, depth + 1);
							} else {
								depthTruncated = true;
							}
						}
						continue;
					}
					if (isDir && afterPath.startsWith(`${entryPath}/`)) {
						if (recursive && depth < maxDepth) {
							await walk(entry.hash, entryPath, depth + 1);
						}
						continue;
					}
					const afterSegment = afterSegments[depth - 1];
					const afterSegmentIsDir =
						depth < afterSegments.length ? true : afterDir;
					if (
						afterSegment !== undefined &&
						compareGitTreeOrder(
							entry.name,
							isDir,
							afterSegment,
							afterSegmentIsDir
						) <= 0
					) {
						continue;
					}
					pastCursor = true;
				}

				if (entries.length >= limit) {
					hasMore = true;
					return;
				}

				entries.push({
					...entry,
					path: entryPath,
				});

				if (recursive && isDir && entry.hash !== EMPTY_TREE_HASH) {
					if (depth < maxDepth) {
						await walk(entry.hash, entryPath, depth + 1);
					} else {
						depthTruncated = true;
					}
				}
			}
		};

		await walk(targetTreeHash, "", 1);

		const lastEntry = entries.at(-1);
		const cursor =
			hasMore && lastEntry !== undefined
				? encodeTreeCursor({
						tree: targetTreeHash,
						ref: options.ref ?? "HEAD",
						after: lastEntry.path,
						afterDir: lastEntry.type === "tree",
						path: normalizedPath,
						recursive,
						maxDepth,
						depthTruncated,
					})
				: undefined;

		return {
			treeHash: targetTreeHash,
			path: normalizedPath,
			truncated: hasMore || depthTruncated,
			entries,
			...(cursor !== undefined ? { cursor } : {}),
		};
	}

	async listRefs(options: GitListRefsOptions = {}): Promise<GitListRefsResult> {
		const prefix = options.prefix;
		if (prefix !== undefined && !isValidRefPrefix(prefix)) {
			throw new GitInvalidInputError(
				'Invalid prefix: must be a valid git ref prefix starting with "refs/".'
			);
		}
		const limit = options.limit ?? DEFAULT_LIST_REFS_LIMIT;
		if (
			typeof limit !== "number" ||
			!Number.isSafeInteger(limit) ||
			limit < 1 ||
			limit > MAX_LIST_REFS_LIMIT
		) {
			throw new GitInvalidInputError(
				`Invalid limit: must be an integer between 1 and ${MAX_LIST_REFS_LIMIT}.`
			);
		}
		const after =
			options.cursor !== undefined
				? decodeRefCursor(options.cursor, prefix)
				: undefined;

		const headResult = await this.git(["symbolic-ref", "HEAD"], {
			allowFailure: true,
		});
		let headTarget: string;
		let detachedHeadHash: string | null = null;
		if (headResult.status === 0) {
			headTarget =
				decoder.decode(headResult.stdout).trim() || "refs/heads/main";
		} else {
			const detached = await this.git(
				["rev-parse", "--verify", "--quiet", "HEAD"],
				{
					allowFailure: true,
				}
			);
			const detachedSha =
				detached.status === 0 ? decoder.decode(detached.stdout).trim() : "";
			if (HEX40_PATTERN.test(detachedSha)) {
				headTarget = "HEAD";
				detachedHeadHash = detachedSha;
			} else {
				headTarget = "refs/heads/main";
			}
		}

		const refsOutput = await this.git([
			"for-each-ref",
			"--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)",
		]);

		const allRefs: GitRefEntry[] = [];
		let headHash: string | null = detachedHeadHash;
		for (const line of decoder.decode(refsOutput.stdout).split("\n")) {
			if (!line) {
				continue;
			}
			const [name, hash, objectType, peeledHash, peeledType] = line.split("\0");
			if (!name || !hash) {
				continue;
			}
			if (name === headTarget) {
				headHash = hash;
			}
			if (prefix !== undefined && !name.startsWith(prefix)) {
				continue;
			}
			const { kind, shortName } = classifyRef(name);
			const entry: GitRefEntry = {
				name,
				shortName,
				kind,
				hash,
				...(objectType === "tag" &&
				peeledType === "commit" &&
				peeledHash &&
				HEX40_PATTERN.test(peeledHash)
					? { peeledHash }
					: {}),
			};
			allRefs.push(entry);
		}

		allRefs.sort((left, right) => compareUtf8Strings(left.name, right.name));

		const filtered =
			after === undefined
				? allRefs
				: allRefs.filter((ref) => compareUtf8Strings(ref.name, after) > 0);

		const page = filtered.slice(0, limit);
		const hasMore = filtered.length > limit;
		const lastRef = page.at(-1);
		const cursor =
			hasMore && lastRef !== undefined
				? encodeRefCursor(lastRef.name, prefix)
				: undefined;

		return {
			head: { target: headTarget, hash: headHash },
			refs: page,
			...(cursor !== undefined ? { cursor } : {}),
		};
	}

	async readCommit(hash: string): Promise<CommitMetadata | null> {
		if ((await this.objectType(hash)) !== "commit") {
			return null;
		}
		const object = await this.git(["cat-file", "commit", hash]);
		return parseCommit(hash, decoder.decode(object.stdout));
	}

	private async listTreeEntriesWithSizes(
		treeHash: string
	): Promise<GitTreeEntry[]> {
		const tree = await this.git(["ls-tree", "-z", "-l", treeHash]);
		return parseLsTree(decoder.decode(tree.stdout), true);
	}

	private async resolveSubtreeHash(
		rootTreeHash: string,
		segments: string[]
	): Promise<string | null> {
		let currentHash = rootTreeHash;
		for (const segment of segments) {
			const tree = await this.git(["ls-tree", "-z", currentHash]);
			const entries = parseLsTree(decoder.decode(tree.stdout), false);
			const match = entries.find((entry) => entry.name === segment);
			if (!match || match.type !== "tree") {
				return null;
			}
			currentHash = match.hash;
		}
		return currentHash;
	}

	async readFile(ref: string, path: string): Promise<{ data: string } | null> {
		const commit = await this.resolveCommit(ref);
		if (!commit) {
			return null;
		}
		const entry = await this.git(
			["--literal-pathspecs", "ls-tree", "-z", commit, "--", path],
			{ allowFailure: true }
		);
		if (entry.status !== 0 || entry.stdout.length === 0) {
			return null;
		}
		const line = decoder.decode(entry.stdout).split("\0", 1)[0] ?? "";
		const match = /^(\d+) \w+ ([0-9a-f]{40})\t([\s\S]+)$/.exec(line);
		if (
			!match?.[1] ||
			!match[2] ||
			match[3] !== path ||
			match[1] === "040000"
		) {
			return null;
		}
		// Read the matched object, not a revision expression built from a path.
		if ((await this.objectType(match[2])) !== "blob") {
			return null;
		}
		return this.readBlobData(match[2]);
	}

	private async readBlobData(hash: string): Promise<{ data: string }> {
		const size = await this.git(["cat-file", "-s", hash]);
		if (Number(decoder.decode(size.stdout).trim()) > MAX_BLOB_BYTES) {
			throw new GitObjectTooLargeError(hash);
		}
		const object = await this.git(["cat-file", "blob", hash]);
		return { data: Buffer.from(object.stdout).toString("base64") };
	}

	/**
	 * Lists the commits a push added to a branch, as production does: walk the
	 * first-parent chain from `after` until `before`, reading at most `limit`
	 * commits and counting at most `maxWalk`.
	 *
	 * @param after - The branch's new commit
	 * @param before - The branch's previous commit, or the zero ID for a new branch
	 * @returns The commits, newest first, and how many were walked
	 */
	async commitRange(
		after: string,
		before: string,
		limit: number,
		maxWalk: number
	): Promise<{ commits: CommitMetadata[]; totalCount: number }> {
		if (
			!Number.isSafeInteger(limit) ||
			!Number.isSafeInteger(maxWalk) ||
			limit < 0 ||
			maxWalk < limit ||
			maxWalk > 1000
		) {
			throw new RangeError("Invalid commit range bounds");
		}
		// A branch can point at a tag or other object; production lists nothing.
		if ((await this.objectType(after)) !== "commit") {
			return { commits: [], totalCount: 0 };
		}
		const revs = await this.git([
			"rev-list",
			"--first-parent",
			`--max-count=${maxWalk}`,
			after,
		]);
		const walked: string[] = [];
		for (const hash of decoder.decode(revs.stdout).trim().split("\n")) {
			// `before` ends the walk; it is not part of what the push added.
			if (!hash || hash === before) {
				break;
			}
			walked.push(hash);
		}
		// One process reads every listed commit; a push can change many refs.
		const listed = walked.slice(0, limit);
		const objects =
			listed.length === 0
				? []
				: parseCatFileBatch(
						(
							await this.git(["cat-file", "--batch"], {
								input: Buffer.from(listed.map((hash) => `${hash}\n`).join("")),
							})
						).stdout
					);
		const commits: CommitMetadata[] = [];
		for (const [index, hash] of listed.entries()) {
			const object = objects[index];
			// Production ends its walk at a commit it cannot read.
			if (object?.hash !== hash || object.type !== "commit") {
				return { commits, totalCount: commits.length };
			}
			commits.push(parseCommit(hash, decoder.decode(object.content)));
		}
		return { commits, totalCount: walked.length };
	}

	async log(ref?: string, limit = 50, offset = 0): Promise<CommitMetadata[]> {
		if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
			throw new RangeError(
				"Git log limit must be an integer between 1 and 1000"
			);
		}
		if (!Number.isSafeInteger(offset) || offset < 0) {
			throw new RangeError("Git log offset must be a non-negative integer");
		}
		const commit = await this.resolveCommit(ref ?? "HEAD");
		if (!commit) {
			return [];
		}
		const revs = await this.git(
			[
				"rev-list",
				"--first-parent",
				`--max-count=${limit}`,
				`--skip=${offset}`,
				commit,
			],
			{ allowFailure: true }
		);
		if (revs.status !== 0) {
			return [];
		}
		const hashes = decoder
			.decode(revs.stdout)
			.trim()
			.split("\n")
			.filter(Boolean);
		const commits: CommitMetadata[] = [];
		// Each read starts a native process. Bound concurrent reads even for the
		// largest valid history page so one request cannot exhaust host resources.
		for (let start = 0; start < hashes.length; start += 8) {
			const batch = await Promise.all(
				hashes.slice(start, start + 8).map(async (hash) => {
					const commit = await this.readCommit(hash);
					if (!commit) {
						throw new Error(`Commit disappeared: ${hash}`);
					}
					return commit;
				})
			);
			commits.push(...batch);
		}
		return commits;
	}

	private async objectType(hash: string): Promise<GitObjectType | null> {
		const result = await this.git(["cat-file", "-t", hash], {
			allowFailure: true,
		});
		return result.status === 0
			? parseGitObjectType(decoder.decode(result.stdout).trim())
			: null;
	}

	private async resolveCommit(ref: string): Promise<string | null> {
		let candidates: string[];
		if (ref === "HEAD" || /^[0-9a-f]{40}$/.test(ref)) {
			candidates = [ref];
		} else if (ref.startsWith("refs/")) {
			if (!ref.startsWith("refs/heads/") && !ref.startsWith("refs/tags/")) {
				return null;
			}
			candidates = [ref];
		} else {
			candidates = [`refs/heads/${ref}`, `refs/tags/${ref}`];
		}
		for (const candidate of candidates) {
			if (candidate.startsWith("refs/")) {
				const valid = await this.git(["check-ref-format", candidate], {
					allowFailure: true,
				});
				if (valid.status !== 0) {
					continue;
				}
			}
			const result = await this.git(
				["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`],
				{ allowFailure: true }
			);
			if (result.status === 0) {
				return decoder.decode(result.stdout).trim();
			}
		}
		return null;
	}
}

function importSource(url: string): {
	url: string;
	authorization?: { origin: string; value: string };
} {
	// SSH reads host config and private keys outside the sanitized Git env.
	// Local paths remain supported, but never hand an SSH source to Git.
	if (/^ext::/i.test(url)) {
		throw new Error("Git import protocol ext is not supported");
	}
	if (/^[a-z][a-z\d+.-]*::/i.test(url)) {
		throw new Error("Git import remote helpers are not supported");
	}
	if (isSshSource(url)) {
		throw new Error("Git import SSH sources are not supported");
	}
	if (
		/^[a-z][a-z\d+.-]*:\/\//i.test(url) &&
		!/^(?:https?|file|git):\/\//i.test(url)
	) {
		throw new Error("Git import protocol is not supported");
	}
	// Only parse HTTP(S) URLs, where userinfo can be written into Git config.
	if (!/^https?:\/\//i.test(url)) {
		return { url };
	}
	let source: URL;
	try {
		source = new URL(url);
	} catch {
		throw new Error("Git import source URL is invalid");
	}
	if (!source.username && !source.password) {
		return { url };
	}
	if (source.protocol !== "https:") {
		throw new Error("Git import credentials require HTTPS");
	}
	const value = `Authorization: Basic ${Buffer.from(
		`${decodeURIComponent(source.username)}:${decodeURIComponent(source.password)}`
	).toString("base64")}`;
	const origin = source.origin;
	source.username = "";
	source.password = "";
	// The sanitized URL is what Git records in config even if the host process
	// exits mid-clone. The one-time HTTP header is passed through process env.
	return { url: source.href, authorization: { origin, value } };
}

function isSshSource(source: string): boolean {
	if (/^(?:ssh|git\+ssh|ssh\+git):\/\//i.test(source)) {
		return true;
	}
	// Git interprets a colon before the first slash as scp-style SSH. Only
	// Windows treats drive-relative and drive-absolute names as local paths.
	return (
		!(process.platform === "win32" && /^[a-z]:/i.test(source)) &&
		/^[^/]+:/.test(source) &&
		!/^[a-z][a-z\d+.-]*:\/\//i.test(source)
	);
}

async function assertImportTargetAvailable(repository: string): Promise<void> {
	try {
		await lstat(repository);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return;
		}
		throw error;
	}
	throw new Error("Git import target already exists");
}

function safeImportError(error: unknown): Error {
	const detail = error instanceof Error ? error.message.toLowerCase() : "";
	if (detail === "git import target already exists") {
		return new Error("Git import target already exists");
	}
	if (
		detail.includes("authentication failed") ||
		detail.includes("could not read username") ||
		detail.includes("http 401") ||
		detail.includes("returned error: 401")
	) {
		return new Error("Git import authentication failed. Check credentials.");
	}
	if (detail.includes("remote branch") && detail.includes("not found")) {
		return new Error("Git import remote branch not found.");
	}
	if (detail.includes("does not appear to be a git repository")) {
		return new Error("Git import URL does not appear to be a git repository.");
	}
	if (detail.includes("not found")) {
		return new Error("Git import remote repository not found.");
	}
	return new Error(
		"Git import failed. Check the source URL, credentials, TLS certificate, and network access."
	);
}

function parseGitObjectType(value: string): GitObjectType {
	switch (value) {
		case "blob":
		case "tree":
		case "commit":
		case "tag":
			return value;
		default:
			throw new Error(`Unsupported Git object type: ${value}`);
	}
}

function commitHeader(headers: string[], name: string): string | undefined {
	return headers
		.find((line) => line.startsWith(`${name} `))
		?.slice(name.length + 1);
}

function parseCommitIdentity(
	headers: string[],
	name: string
): {
	person: GitPerson;
	time: number;
} {
	const match = /^(.*) <([^<>]*)> (-?\d+) [+-]\d{4}$/.exec(
		commitHeader(headers, name) ?? ""
	);
	if (!match?.[1] || match[2] === undefined || !match[3]) {
		throw new Error(`Invalid commit ${name}`);
	}
	return {
		person: { name: match[1], email: match[2] },
		time: Number(match[3]),
	};
}

/** One object from `git cat-file --batch`; `missing` objects have no content. */
type BatchObject = { hash: string; type: string; content: Uint8Array };

/**
 * Parses `git cat-file --batch` output: `<oid> <type> <size>\n<content>\n`
 * for each object, or `<oid> missing\n`.
 */
export function parseCatFileBatch(output: Uint8Array): BatchObject[] {
	const objects: BatchObject[] = [];
	let offset = 0;
	while (offset < output.length) {
		const end = output.indexOf(0x0a, offset);
		if (end < 0) {
			throw new Error("Truncated git cat-file output");
		}
		const [hash = "", type = "", size] = decoder
			.decode(output.subarray(offset, end))
			.split(" ");
		offset = end + 1;
		if (size === undefined) {
			objects.push({ hash, type, content: new Uint8Array() });
			continue;
		}
		const length = Number(size);
		if (!Number.isSafeInteger(length) || offset + length >= output.length) {
			throw new Error("Truncated git cat-file output");
		}
		objects.push({
			hash,
			type,
			content: output.subarray(offset, offset + length),
		});
		// Skip the newline that ends each object's content.
		offset += length + 1;
	}
	return objects;
}

function parseCommit(hash: string, value: string): CommitMetadata {
	const split = value.indexOf("\n\n");
	const headers = value.slice(0, split < 0 ? value.length : split).split("\n");
	const author = parseCommitIdentity(headers, "author");
	const committer = parseCommitIdentity(headers, "committer");
	const treeHash = commitHeader(headers, "tree");
	if (!treeHash) {
		throw new Error("Invalid commit tree");
	}
	return {
		hash,
		treeHash,
		message: (split < 0 ? "" : value.slice(split + 2)).replace(/\n$/, ""),
		author: author.person,
		committer: committer.person,
		parents: headers
			.filter((line) => line.startsWith("parent "))
			.map((line) => line.slice(7)),
		authoredAt: author.time,
		committedAt: committer.time,
	};
}

function treeEntryType(mode: string): GitTreeEntryType {
	if (mode === "40000") {
		return "tree";
	}
	if (mode === "120000") {
		return "symlink";
	}
	if (mode === "160000") {
		return "gitlink";
	}
	if (mode === "100755") {
		return "exec";
	}
	return "blob";
}

function parseLsTree(output: string, withSizes: boolean): GitTreeEntry[] {
	return output
		.split("\0")
		.filter(Boolean)
		.map((line) => {
			if (withSizes) {
				const match = /^(\d+) \w+ ([0-9a-f]{40})\s+(-|\d+)\t([\s\S]+)$/.exec(
					line
				);
				if (
					!match?.[1] ||
					!match[2] ||
					match[3] === undefined ||
					match[4] === undefined
				) {
					throw new Error("Invalid git tree output");
				}
				const mode = match[1] === "040000" ? "40000" : match[1];
				const type = treeEntryType(mode);
				const parsedSize = match[3] === "-" ? undefined : Number(match[3]);
				return {
					name: match[4],
					mode,
					hash: match[2],
					type,
					...(parsedSize !== undefined &&
					Number.isSafeInteger(parsedSize) &&
					type !== "tree" &&
					type !== "gitlink"
						? { size: parsedSize }
						: {}),
				};
			}
			const match = /^(\d+) \w+ ([0-9a-f]{40})\t([\s\S]+)$/.exec(line);
			if (!match?.[1] || !match[2] || match[3] === undefined) {
				throw new Error("Invalid git tree output");
			}
			const mode = match[1] === "040000" ? "40000" : match[1];
			return {
				name: match[3],
				mode,
				hash: match[2],
				type: treeEntryType(mode),
			};
		});
}

function compareUtf8Strings(left: string, right: string): number {
	return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function compareGitTreeOrder(
	leftName: string,
	leftIsDir: boolean,
	rightName: string,
	rightIsDir: boolean
): number {
	return compareUtf8Strings(
		leftIsDir ? `${leftName}/` : leftName,
		rightIsDir ? `${rightName}/` : rightName
	);
}

export function normalizeTreePath(rawPath: string | undefined): string | null {
	if (rawPath !== undefined && !rawPath.isWellFormed()) {
		return null;
	}
	const parts = (rawPath ?? "")
		.split("/")
		.filter((part) => part !== "" && part !== ".");
	if (parts.some((part) => part === "..")) {
		return null;
	}
	return parts.join("/");
}

function classifyRef(refName: string): { kind: GitRefKind; shortName: string } {
	if (refName.startsWith("refs/heads/")) {
		return { kind: "branch", shortName: refName.slice("refs/heads/".length) };
	}
	if (refName.startsWith("refs/tags/")) {
		return { kind: "tag", shortName: refName.slice("refs/tags/".length) };
	}
	return { kind: "other", shortName: refName };
}

export function isValidRefPrefix(prefix: string): boolean {
	if (
		typeof prefix !== "string" ||
		!prefix.startsWith("refs/") ||
		!prefix.isWellFormed()
	) {
		return false;
	}
	const bytes = textEncoder.encode(prefix);
	if (bytes.byteLength > MAX_REF_PREFIX_LENGTH) {
		return false;
	}
	if (
		prefix.includes("..") ||
		prefix.includes("//") ||
		prefix.includes("@{") ||
		prefix.includes(".lock/") ||
		/[~^:?*[\\\s]/.test(prefix)
	) {
		return false;
	}
	for (const byte of bytes) {
		if (byte < 0x20 || byte === 0x7f) {
			return false;
		}
	}
	const segments = prefix.split("/");
	for (const segment of segments) {
		if (segment.startsWith(".")) {
			return false;
		}
	}
	return true;
}

function encodeBase64UrlJson(value: unknown): string {
	return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function decodeBase64UrlJson(cursor: string, maxLength: number): unknown {
	if (
		typeof cursor !== "string" ||
		cursor.length === 0 ||
		cursor.length > maxLength ||
		!BASE64URL_PATTERN.test(cursor)
	) {
		throw new GitInvalidInputError("Invalid cursor.");
	}
	const mod = cursor.length % 4;
	if (mod === 1) {
		throw new GitInvalidInputError("Invalid cursor.");
	}
	try {
		const bytes = Buffer.from(cursor, "base64url");
		return JSON.parse(strictUtf8Decoder.decode(bytes));
	} catch {
		throw new GitInvalidInputError("Invalid cursor.");
	}
}

type RefCursorPayload = {
	v: 1;
	after: string;
	prefix?: string;
};

function encodeRefCursor(after: string, prefix?: string): string {
	const payload: RefCursorPayload =
		prefix === undefined ? { v: 1, after } : { v: 1, after, prefix };
	return encodeBase64UrlJson(payload);
}

function decodeRefCursor(cursor: string, expectedPrefix?: string): string {
	const parsed = decodeBase64UrlJson(cursor, MAX_REF_CURSOR_LENGTH);
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		Array.isArray(parsed) ||
		!("v" in parsed) ||
		parsed.v !== 1 ||
		!("after" in parsed) ||
		typeof parsed.after !== "string" ||
		parsed.after.length === 0 ||
		!parsed.after.isWellFormed()
	) {
		throw new GitInvalidInputError("Invalid cursor.");
	}
	const cursorPrefix = "prefix" in parsed ? parsed.prefix : undefined;
	if (cursorPrefix !== undefined && typeof cursorPrefix !== "string") {
		throw new GitInvalidInputError("Invalid cursor.");
	}
	if (cursorPrefix !== expectedPrefix) {
		throw new GitInvalidInputError(
			"Invalid cursor: does not match the requested prefix."
		);
	}
	return parsed.after;
}

type TreeCursorPayload = {
	v: 1;
	tree: string;
	ref: string;
	after: string;
	afterDir: boolean;
	path: string;
	recursive: boolean;
	maxDepth: number;
	depthTruncated?: boolean;
};

type TreeCursorContext = {
	ref?: string;
	path: string;
	recursive: boolean;
	maxDepth: number;
};

function encodeTreeCursor(payload: Omit<TreeCursorPayload, "v">): string {
	const full: TreeCursorPayload = {
		v: 1,
		tree: payload.tree,
		ref: payload.ref,
		after: payload.after,
		afterDir: payload.afterDir,
		path: payload.path,
		recursive: payload.recursive,
		maxDepth: payload.maxDepth,
		...(payload.depthTruncated ? { depthTruncated: true } : {}),
	};
	return encodeBase64UrlJson(full);
}

function decodeTreeCursor(
	cursor: string,
	context: TreeCursorContext
): TreeCursorPayload {
	const parsed = decodeBase64UrlJson(cursor, MAX_TREE_CURSOR_LENGTH);
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		Array.isArray(parsed) ||
		!("v" in parsed) ||
		parsed.v !== 1
	) {
		throw new GitInvalidInputError("Invalid cursor.");
	}
	const record = parsed as Record<string, unknown>;
	if (
		typeof record.tree !== "string" ||
		!HEX40_PATTERN.test(record.tree) ||
		typeof record.ref !== "string" ||
		typeof record.after !== "string" ||
		record.after.length === 0 ||
		!record.after.isWellFormed() ||
		typeof record.afterDir !== "boolean" ||
		typeof record.path !== "string" ||
		typeof record.recursive !== "boolean" ||
		typeof record.maxDepth !== "number" ||
		!Number.isSafeInteger(record.maxDepth) ||
		(record.depthTruncated !== undefined &&
			typeof record.depthTruncated !== "boolean")
	) {
		throw new GitInvalidInputError("Invalid cursor.");
	}
	const expectedRef = context.ref ?? "HEAD";
	if (
		record.ref !== expectedRef ||
		record.path !== context.path ||
		record.recursive !== context.recursive ||
		record.maxDepth !== context.maxDepth
	) {
		throw new GitInvalidInputError(
			"Invalid cursor: does not match the requested tree query."
		);
	}
	return {
		v: 1,
		tree: record.tree,
		ref: record.ref,
		after: record.after,
		afterDir: record.afterDir,
		path: record.path,
		recursive: record.recursive,
		maxDepth: record.maxDepth,
		...(record.depthTruncated ? { depthTruncated: true } : {}),
	};
}
