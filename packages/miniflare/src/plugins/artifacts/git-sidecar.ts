import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	chmod,
	mkdir,
	mkdtemp,
	readdir,
	rename,
	stat,
	writeFile,
} from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { parentPort, workerData } from "node:worker_threads";
import { gunzipSync } from "node:zlib";
import { removeDir } from "@cloudflare/workers-utils/fs-helpers";
import { z } from "zod";
import {
	getUploadPackEventType,
	type UploadPackEventType,
} from "../../workers/artifacts/events";
import { ArtifactsHeaders } from "../../workers/artifacts/headers";
import {
	assertGitAvailable,
	GitClient,
	GitInvalidInputError,
	GitObjectTooLargeError,
	MAX_BLOB_BYTES,
	gitEnvironment,
	LocalRepositoryStorageError,
	stopGitProcess,
	withRepositoryCreationLock,
} from "./git-client";
import {
	assertSupportedGitLayout,
	repositoryDirectory,
	repositoryPath,
} from "./storage";
import type { RepositoryState } from "./git-client";

const adminPath = "/__local_artifacts__";
const componentPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
type RepositoryLocks = Map<string, Promise<void>>;
type InFlightGitRequest = {
	path: string;
	generation: string;
	abort: () => void;
};
/** Refs before and after a push, recorded under the repository lock. */
type PushRefs = {
	path: string;
	generation: string;
	before: Record<string, string>;
	after: Record<string, string>;
};
/** Pushes whose refs the Worker has not read yet, by request ID. */
type CompletedPushes = Map<string, PushRefs>;
/** The Worker reads each push's refs straight away; this only bounds a leak. */
const MAX_COMPLETED_PUSHES = 1000;
/** Upload-pack requests only list ref OIDs; cap classification memory. */
const MAX_UPLOAD_PACK_CAPTURE_BYTES = 16 * 1024 * 1024;
const decoder = new TextDecoder();

if (parentPort) {
	const port = parentPort;
	void startGitSidecar(workerData.root).then(
		(sidecar) => {
			port.postMessage({ address: sidecar.address, secret: sidecar.secret });
			port.once("message", () => {
				void sidecar.close().then(
					() => port.close(),
					() => port.close()
				);
			});
		},
		(error: unknown) => {
			port.postMessage({
				error:
					error instanceof Error
						? error.message
						: "Unable to start local Artifacts Git backend",
			});
			port.close();
		}
	);
}

export interface GitSidecar {
	address: string;
	secret: string;
	close(): Promise<void>;
}

const adminBase = z.object({
	namespace: z.string().regex(componentPattern),
	name: z.string().regex(componentPattern),
});
const generatedRepo = adminBase.extend({ generation: z.string().min(1) });
const AdminRequestSchema = z.discriminatedUnion("action", [
	generatedRepo.extend({
		action: z.literal("create"),
		defaultBranch: z.string().optional(),
	}),
	generatedRepo.extend({ action: z.literal("delete") }),
	generatedRepo.extend({
		action: z.literal("fork"),
		sourceName: z.string().regex(componentPattern),
		sourceBranch: z.string().min(1),
		defaultBranchOnly: z.boolean().optional(),
	}),
	generatedRepo.extend({
		action: z.literal("import"),
		sourceUrl: z.string().min(1),
		branch: z.string().optional(),
		depth: z.number().optional(),
	}),
	generatedRepo.extend({ action: z.literal("refs") }),
	generatedRepo.extend({
		action: z.literal("readBlob"),
		hash: z.string().min(1),
	}),
	generatedRepo.extend({
		action: z.literal("readTree"),
		hash: z.string().min(1),
	}),
	generatedRepo.extend({
		action: z.literal("readTreeAtPath"),
		ref: z.string().optional(),
		path: z.string().optional(),
		recursive: z.boolean().optional(),
		limit: z.number().optional(),
		maxDepth: z.number().optional(),
		cursor: z.string().optional(),
	}),
	generatedRepo.extend({
		action: z.literal("listRefs"),
		prefix: z.string().optional(),
		limit: z.number().optional(),
		cursor: z.string().optional(),
	}),
	generatedRepo.extend({
		action: z.literal("readCommit"),
		hash: z.string().min(1),
	}),
	generatedRepo.extend({
		action: z.literal("file"),
		ref: z.string().min(1),
		path: z.string().min(1),
	}),
	generatedRepo.extend({
		action: z.literal("log"),
		ref: z.string().optional(),
		limit: z.number().optional(),
		offset: z.number().optional(),
	}),
	generatedRepo.extend({
		action: z.literal("commitRange"),
		after: z.string().regex(/^[0-9a-f]{40}$/),
		before: z.string().regex(/^[0-9a-f]{40}$/),
		limit: z.number().int().min(0),
		maxWalk: z.number().int().min(0),
	}),
	generatedRepo.extend({
		action: z.literal("abortPush"),
		requestId: z.uuid(),
	}),
	generatedRepo.extend({
		action: z.literal("pushRefs"),
		requestId: z.uuid(),
	}),
]);

type AdminRequest = z.infer<typeof AdminRequestSchema>;
type GitAction = Exclude<
	AdminRequest,
	{ action: "abortPush" } | { action: "pushRefs" }
>;
type CreateRequest = Extract<AdminRequest, { action: "create" }>;
type ForkRequest = Extract<AdminRequest, { action: "fork" }>;
type ImportRequest = Extract<AdminRequest, { action: "import" }>;
type NewRepositoryRequest = CreateRequest | ForkRequest | ImportRequest;

// Native Git has no per-file push limit, so a trusted hook enforces the
// Artifacts one. `--not --all` checks only objects new to this repository.
const PRE_RECEIVE_HOOK = `#!/bin/sh
# Installed by Miniflare's local Artifacts simulator.
zero=0000000000000000000000000000000000000000
while read -r old new ref; do
	[ "$new" = "$zero" ] && continue
	large=$(git rev-list --objects --filter=blob:limit=${MAX_BLOB_BYTES + 1} --filter-print-omitted "$new" --not --all | sed -n 's/^~//p' | head -n 1)
	if [ -n "$large" ]; then
		echo "Artifacts does not accept files larger than 32 MiB ($ref contains blob $large)." >&2
		exit 1
	fi
done
`;

/** Hooks for http-backend only. Repository-local hooks never run. */
async function createPushHooks(): Promise<string> {
	const hooks = await mkdtemp(
		path.join(tmpdir(), "miniflare-artifacts-hooks-")
	);
	const hook = path.join(hooks, "pre-receive");
	await writeFile(hook, PRE_RECEIVE_HOOK);
	await chmod(hook, 0o755);
	return hooks;
}

function createGitSecret(): string {
	return randomBytes(32).toString("hex");
}

export async function startGitSidecar(root: string): Promise<GitSidecar> {
	await mkdir(root, { recursive: true });
	await assertSupportedGitLayout(root);
	await assertGitAvailable();
	await cleanupInterruptedRepositories(root);
	const secret = createGitSecret();
	const hooks = await createPushHooks();
	try {
		return await startGitServer(root, hooks, secret);
	} catch (error) {
		// close() removes the hooks; a failed start never returns a sidecar.
		await removeDir(hooks);
		throw error;
	}
}

/** Shared state for one Git sidecar server instance. */
type SidecarContext = {
	root: string;
	hooks: string;
	locks: RepositoryLocks;
	inFlight: Map<string, InFlightGitRequest>;
	completedPushes: CompletedPushes;
	signal: AbortSignal;
};

type GitRoute = {
	kind: "infoRefs" | "uploadPack" | "receivePack";
	namespace: string;
	repository: string;
	suffix: string;
};

type SidecarRoute = { kind: "admin" } | GitRoute;

type GitRequestEnv = {
	root: string;
	hooks: string;
	repoPath: string;
	generation: string;
	git: GitClient;
	request: IncomingMessage;
	response: ServerResponse;
	pathInfo: string;
	query: string;
	signal: AbortSignal;
};

async function startGitServer(
	root: string,
	hooks: string,
	secret: string
): Promise<GitSidecar> {
	const shutdown = new AbortController();
	const ctx: SidecarContext = {
		root,
		hooks,
		locks: new Map(),
		inFlight: new Map(),
		completedPushes: new Map(),
		signal: shutdown.signal,
	};
	const server = createServer((request, response) => {
		if (request.headers[ArtifactsHeaders.BACKEND_SECRET] !== secret) {
			response.writeHead(403).end("Forbidden");
			return;
		}
		void handleRequest(ctx, request, response).catch((error: unknown) => {
			if (response.headersSent) {
				response.destroy(error instanceof Error ? error : undefined);
			} else {
				const storageError = error instanceof LocalRepositoryStorageError;
				const tooLarge = error instanceof GitObjectTooLargeError;
				const invalidInput = error instanceof GitInvalidInputError;
				response.writeHead(
					storageError ? 409 : tooLarge ? 413 : invalidInput ? 400 : 500,
					{
						"Content-Type": "text/plain",
						...(storageError
							? { [ArtifactsHeaders.STORAGE_ERROR]: error.kind }
							: {}),
						...(tooLarge
							? { [ArtifactsHeaders.OBJECT_ERROR]: "memory-limit" }
							: {}),
						...(invalidInput
							? { [ArtifactsHeaders.OBJECT_ERROR]: "invalid-input" }
							: {}),
					}
				);
				response.end(
					error instanceof Error ? error.message : "Native Git backend failed"
				);
			}
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
	// The listener outlives this function; ArtifactsController closes it on disposal.
	// `using` here would close it before workerd could make any requests.
	server.unref();
	const addressInfo = server.address();
	if (!addressInfo || typeof addressInfo === "string") {
		throw new Error("Unable to start native Git backend");
	}
	const address = `127.0.0.1:${addressInfo.port}`;
	return {
		address,
		secret,
		async close() {
			shutdown.abort();
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) => {
				server.close((error) => (error ? reject(error) : resolve()));
			});
			await removeDir(hooks);
		},
	};
}

function parseGitPath(pathname: string): {
	namespace: string;
	repository: string;
	suffix: string;
} | null {
	const match = pathname.match(/^\/git\/([^/]+)\/([^/]+\.git)(\/.*)?$/);
	if (!match?.[1] || !match[2]) {
		return null;
	}
	const namespace = decodeURIComponent(match[1]);
	const repository = decodeURIComponent(match[2].slice(0, -4));
	validateComponent(namespace, "namespace");
	validateComponent(repository, "repository");
	return { namespace, repository, suffix: match[3] ?? "" };
}

function parseSidecarRoute(
	method: string | undefined,
	pathname: string
): SidecarRoute | null {
	if (pathname === adminPath) {
		return { kind: "admin" };
	}
	const gitPath = parseGitPath(pathname);
	if (!gitPath) {
		return null;
	}
	if (method === "GET" && gitPath.suffix === "/info/refs") {
		return { kind: "infoRefs", ...gitPath };
	}
	if (method === "POST" && gitPath.suffix === "/git-upload-pack") {
		return { kind: "uploadPack", ...gitPath };
	}
	if (method === "POST" && gitPath.suffix === "/git-receive-pack") {
		return { kind: "receivePack", ...gitPath };
	}
	return null;
}

// Native Git's CGI backend needs streaming Node requests and responses; keep
// packfiles on node:http rather than buffering them through a Worker router.
async function handleRequest(
	ctx: SidecarContext,
	request: IncomingMessage,
	response: ServerResponse
): Promise<void> {
	const url = new URL(request.url ?? "/", "http://local-artifacts.invalid");
	const route = parseSidecarRoute(request.method, url.pathname);
	if (!route) {
		response.writeHead(404).end("Not found");
		return;
	}
	switch (route.kind) {
		case "admin":
			return handleAdmin(ctx, request, response);
		case "infoRefs":
			return handleGitRequest(ctx, route, url, request, response, (gitReq) =>
				runGitHttpBackend(gitReq)
			);
		case "uploadPack":
			return handleGitRequest(ctx, route, url, request, response, (gitReq) =>
				runGitHttpBackend({ ...gitReq, classifyUploadPack: true })
			);
		case "receivePack":
			return handleGitRequest(ctx, route, url, request, response, (gitReq) =>
				handleReceivePack(ctx, gitReq)
			);
	}
}

async function handleGitRequest(
	ctx: SidecarContext,
	route: GitRoute,
	url: URL,
	request: IncomingMessage,
	response: ServerResponse,
	handler: (gitReq: GitRequestEnv) => Promise<void>
): Promise<void> {
	const contentLength = Number(request.headers["content-length"] ?? 0);
	if (!Number.isFinite(contentLength) || contentLength > 256 * 1024 * 1024) {
		response.writeHead(413).end("Request body too large");
		return;
	}
	const repoPath = repositoryPath(ctx.root, route.namespace, route.repository);
	await withRepositoryLocks(ctx.locks, [repoPath], async () => {
		const generation = request.headers[ArtifactsHeaders.GENERATION];
		const git = new GitClient(repoPath, ctx.signal);
		if (
			typeof generation !== "string" ||
			generation !== (await git.generation())
		) {
			response.writeHead(409).end("Repository generation changed");
			return;
		}
		await handler({
			root: ctx.root,
			hooks: ctx.hooks,
			repoPath,
			generation,
			git,
			request,
			response,
			pathInfo: `/${repositoryDirectory(route.namespace, route.repository)}${route.suffix}`,
			query: url.search.slice(1),
			signal: ctx.signal,
		});
	});
}

async function handleReceivePack(
	ctx: SidecarContext,
	gitReq: GitRequestEnv
): Promise<void> {
	const requestId = gitReq.request.headers[ArtifactsHeaders.REQUEST_ID];
	const validRequestId =
		typeof requestId === "string" && /^[0-9a-f-]{36}$/.test(requestId)
			? requestId
			: undefined;
	if (!validRequestId) {
		return runGitHttpBackend(gitReq);
	}
	// Refs read under the repository lock belong to this push alone: pushes to
	// the same repository wait here, so a concurrent push cannot blur them.
	const refsBefore = (await gitReq.git.state()).refs;
	try {
		await runGitHttpBackend({
			...gitReq,
			registerAbort: (abort) =>
				ctx.inFlight.set(validRequestId, {
					path: gitReq.repoPath,
					generation: gitReq.generation,
					abort,
				}),
		});
	} finally {
		ctx.inFlight.delete(validRequestId);
		// Record the refs even if the push failed or was aborted: Git may
		// already have updated some of them.
		const refsAfter = await gitReq.git.state().then(
			(state) => state.refs,
			// Never mask the push's own outcome; its events are best-effort.
			() => undefined
		);
		if (refsAfter !== undefined) {
			recordPush(ctx.completedPushes, validRequestId, {
				path: gitReq.repoPath,
				generation: gitReq.generation,
				before: refsBefore,
				after: refsAfter,
			});
		}
	}
}

function recordPush(
	completedPushes: CompletedPushes,
	requestId: string,
	refs: PushRefs
): void {
	completedPushes.set(requestId, refs);
	for (const oldest of completedPushes.keys()) {
		if (completedPushes.size <= MAX_COMPLETED_PUSHES) {
			break;
		}
		completedPushes.delete(oldest);
	}
}

async function handleAdmin(
	ctx: SidecarContext,
	request: IncomingMessage,
	response: ServerResponse
): Promise<void> {
	if (request.method !== "POST") {
		response.writeHead(405).end("Method not allowed");
		return;
	}
	const body = AdminRequestSchema.parse(
		JSON.parse(decoder.decode(await readRequest(request)))
	);
	const repository = repositoryPath(ctx.root, body.namespace, body.name);
	if (body.action === "abortPush") {
		const active = ctx.inFlight.get(body.requestId);
		if (active?.path === repository && active.generation === body.generation) {
			active.abort();
		}
		response.writeHead(200, { "Content-Type": "application/json" });
		response.end("true");
		return;
	}
	if (body.action === "pushRefs") {
		// The push holds this lock until its refs are recorded, so waiting for
		// it here means a finished push is never missed.
		const refs = await withRepositoryLocks(
			ctx.locks,
			[repository],
			async () => {
				const recorded = ctx.completedPushes.get(body.requestId);
				ctx.completedPushes.delete(body.requestId);
				return recorded?.path === repository &&
					recorded.generation === body.generation
					? { before: recorded.before, after: recorded.after }
					: null;
			}
		);
		response.writeHead(200, { "Content-Type": "application/json" });
		response.end(JSON.stringify(refs));
		return;
	}
	const lockPaths = [repository];
	if (body.action === "fork") {
		lockPaths.push(repositoryPath(ctx.root, body.namespace, body.sourceName));
	}
	await withRepositoryLocks(ctx.locks, lockPaths, async () => {
		const result = await handleAction(
			ctx.root,
			body,
			new GitClient(repository, ctx.signal)
		);
		response.writeHead(200, { "Content-Type": "application/json" });
		response.end(JSON.stringify(result));
	});
}

async function handleAction(
	root: string,
	body: GitAction,
	git: GitClient
): Promise<unknown> {
	// This check runs under the repository lock: a delayed read must not see
	// a different generation after the Worker checked its handle ID.
	if (
		body.action !== "create" &&
		body.action !== "delete" &&
		body.action !== "fork" &&
		body.action !== "import" &&
		(await git.generation()) !== body.generation
	) {
		throw new Error("Repository generation changed");
	}
	switch (body.action) {
		case "create":
			return handleCreate(root, body, git);
		case "delete":
			if (!(await exists(git.repository))) {
				return true;
			}
			// A retried tombstone must never delete a replacement repository.
			// An unreadable ownership marker must not clear the tombstone either.
			const generation = await git.generation();
			if (generation === null) {
				throw new Error("Unable to verify Git repository ownership");
			}
			if (generation === body.generation) {
				await retireRepository(git.repository);
			}
			return true;
		case "fork":
			return handleFork(root, body, git);
		case "import":
			return handleImport(root, body, git);
		case "refs":
			return git.state();
		case "readBlob":
			return git.readBlob(body.hash);
		case "readTree":
			return git.readTree(body.hash);
		case "readTreeAtPath":
			return git.readTreeAtPath({
				ref: body.ref,
				path: body.path,
				recursive: body.recursive,
				limit: body.limit,
				maxDepth: body.maxDepth,
				cursor: body.cursor,
			});
		case "listRefs":
			return git.listRefs({
				prefix: body.prefix,
				limit: body.limit,
				cursor: body.cursor,
			});
		case "readCommit":
			return git.readCommit(body.hash);
		case "file":
			return git.readFile(body.ref, body.path);
		case "log":
			return git.log(body.ref, body.limit, body.offset);
		case "commitRange":
			return git.commitRange(body.after, body.before, body.limit, body.maxWalk);
	}
}

function handleCreate(
	root: string,
	body: CreateRequest,
	git: GitClient
): Promise<RepositoryState> {
	return withNewRepository(root, body, git, (staged) =>
		staged.init(body.defaultBranch ?? "main")
	);
}

async function handleFork(
	root: string,
	body: ForkRequest,
	git: GitClient
): Promise<RepositoryState & { objects: number }> {
	const { sourceName, sourceBranch } = body;
	const source = git.withRepository(
		repositoryPath(root, body.namespace, sourceName)
	);
	let objects = 0;
	const state = await withNewRepository(root, body, git, async (staged) => {
		await staged.forkFrom(source, sourceBranch, body.defaultBranchOnly ?? true);
		objects = await staged.objectCount();
	});
	return { ...state, objects };
}

function handleImport(
	root: string,
	body: ImportRequest,
	git: GitClient
): Promise<RepositoryState> {
	const { sourceUrl } = body;
	return withNewRepository(root, body, git, (staged) =>
		staged.importFrom(sourceUrl, body.branch, body.depth)
	);
}

async function withNewRepository(
	root: string,
	body: NewRepositoryRequest,
	git: GitClient,
	initialize: (staged: GitClient) => Promise<void>
): Promise<RepositoryState> {
	await mkdir(root, { recursive: true });
	return withRepositoryCreationLock(git.repository, async () => {
		if (await exists(git.repository)) {
			// The namespace has no record for this name. A prior deletion may have
			// committed metadata before the process stopped removing Git data.
			// Never remove a directory that was not created by this simulator.
			if ((await git.generation()) === null) {
				throw new LocalRepositoryStorageError(
					"on-disk-conflict",
					`Repository "${body.name}" already exists on disk`
				);
			}
			await retireRepository(git.repository);
		}
		// All initialization and cleanup happens under an owned staging directory.
		// A failed clone or fork must not remove a repository created concurrently
		// at the final path by another host process.
		const stagingDirectory = await mkdtemp(
			path.join(root, ".artifacts-stage-")
		);
		const staged = git.withRepository(path.join(stagingDirectory, "repo.git"));
		try {
			await initialize(staged);
			await staged.configure(body.generation);
			const state = await staged.state();
			if (await exists(git.repository)) {
				throw new LocalRepositoryStorageError(
					"on-disk-conflict",
					`Repository "${body.name}" already exists on disk`
				);
			}
			await rename(staged.repository, git.repository);
			return state;
		} finally {
			await removeDir(stagingDirectory);
		}
	});
}

// Moving the directory out of its active path is atomic on the same volume.
// A crash while removing its contents leaves only an inaccessible trash path;
// the next sidecar startup retries cleanup without blocking name reuse.
async function retireRepository(repository: string): Promise<void> {
	const retired = `${repository}.deleting-${randomBytes(16).toString("hex")}`;
	try {
		await rename(repository, retired);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return;
		}
		throw error;
	}
	await removeDir(retired);
}

async function cleanupInterruptedRepositories(root: string): Promise<void> {
	const retired = /^[0-9a-f]{32}\.git\.deleting-[0-9a-f]{32}$/;
	const partialImport = /^\.artifacts-import-[a-zA-Z0-9]{6}$/;
	const partialCreation = /^\.artifacts-stage-[a-zA-Z0-9]{6}$/;
	// Only staging and retired directories are safe to remove. A creation
	// lock may still be held by another process, so never clear it here.
	for (const entry of await readdir(root, { withFileTypes: true })) {
		if (
			entry.isDirectory() &&
			(retired.test(entry.name) ||
				partialImport.test(entry.name) ||
				partialCreation.test(entry.name))
		) {
			await removeDir(path.join(root, entry.name));
		}
	}
}

function parseGitBackendHeaders(headerBytes: Buffer): {
	status: number;
	headers: Record<string, string>;
} {
	const lines = decoder.decode(headerBytes).split(/\r?\n/);
	let status = 200;
	const headers: Record<string, string> = {};
	for (const line of lines) {
		const separator = line.indexOf(":");
		if (separator < 0) {
			continue;
		}
		const name = line.slice(0, separator);
		const value = line.slice(separator + 1).trim();
		if (name.toLowerCase() === "status") {
			status = Number(value.slice(0, 3));
		} else {
			headers[name] = value;
		}
	}
	return { status, headers };
}

type GitHttpBackendOptions = {
	root: string;
	hooks: string;
	request: IncomingMessage;
	response: ServerResponse;
	pathInfo: string;
	query: string;
	classifyUploadPack?: boolean;
	registerAbort?: (abort: () => void) => void;
	signal?: AbortSignal;
};

async function runGitHttpBackend({
	root,
	hooks,
	request,
	response,
	pathInfo,
	query,
	classifyUploadPack = false,
	registerAbort,
	signal,
}: GitHttpBackendOptions): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(
			"git",
			["-c", `core.hooksPath=${hooks}`, "http-backend"],
			{
				env: {
					...gitEnvironment(),
					GIT_PROJECT_ROOT: root,
					GIT_HTTP_EXPORT_ALL: "1",
					PATH_INFO: pathInfo,
					QUERY_STRING: query,
					REQUEST_METHOD: request.method ?? "GET",
					CONTENT_TYPE: request.headers["content-type"] ?? "",
					CONTENT_LENGTH: request.headers["content-length"] ?? "",
					HTTP_CONTENT_ENCODING: String(
						request.headers["content-encoding"] ?? ""
					),
					HTTP_GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
					REMOTE_USER: "local-artifacts",
					REMOTE_ADDR: request.socket.remoteAddress ?? "127.0.0.1",
				},
				stdio: ["pipe", "pipe", "pipe"],
				detached: process.platform !== "win32",
				signal,
			}
		);
		const stop = () => stopGitProcess(child);
		if (signal?.aborted) {
			stop();
		} else {
			signal?.addEventListener("abort", stop, { once: true });
		}
		let header = Buffer.alloc(0);
		let headersSent = false;
		let settled = false;
		let timedOut = false;
		let uploadTooLarge = false;
		const uploadChunks: Buffer[] | undefined = classifyUploadPack
			? []
			: undefined;
		let uploadCapturedBytes = 0;
		let uploadCaptureOverflow = false;
		const timeout = setTimeout(() => {
			timedOut = true;
			stop();
		}, 300_000);
		timeout.unref();
		const stderr: Buffer[] = [];
		const finish = (error?: Error) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timeout);
			signal?.removeEventListener("abort", stop);
			request.off("aborted", abort);
			response.off("close", abort);
			if (error) {
				reject(error);
			} else {
				resolve();
			}
		};
		const abort = () => {
			if (!response.writableEnded) {
				stop();
			}
		};
		registerAbort?.(() => {
			stop();
			response.destroy();
		});
		const write = (chunk: Buffer) => {
			if (!response.write(chunk)) {
				child.stdout.pause();
				response.once("drain", () => child.stdout.resume());
			}
		};
		request.once("aborted", abort);
		response.once("close", abort);
		child.stdin.on("error", (error) => {
			if (!request.destroyed) {
				finish(error);
			}
		});
		child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
		child.stdout.on("data", (chunk: Buffer) => {
			if (headersSent) {
				write(chunk);
				return;
			}
			header = Buffer.concat([header, chunk]);
			const crlf = header.indexOf("\r\n\r\n");
			const lf = header.indexOf("\n\n");
			const index = crlf >= 0 ? crlf : lf;
			if (index < 0) {
				if (header.length > 64 * 1024) {
					stop();
				}
				return;
			}
			const separatorLength = crlf >= 0 ? 4 : 2;
			const { status, headers } = parseGitBackendHeaders(
				header.subarray(0, index)
			);
			if (
				status >= 200 &&
				status < 300 &&
				uploadChunks &&
				!uploadCaptureOverflow
			) {
				const eventType = classifyUploadPackBody(
					Buffer.concat(uploadChunks),
					request.headers["content-encoding"]
				);
				if (eventType) {
					headers[ArtifactsHeaders.UPLOAD_PACK_EVENT] = eventType;
				}
			}
			if (uploadChunks) {
				uploadChunks.length = 0;
			}
			response.writeHead(status, headers);
			headersSent = true;
			const remaining = header.subarray(index + separatorLength);
			if (remaining.length) {
				write(remaining);
			}
			header = Buffer.alloc(0);
		});
		child.stdout.on("end", () => {
			if (headersSent) {
				response.end();
			}
		});
		child.once("error", finish);
		child.once("close", (status) => {
			if (uploadTooLarge) {
				finish();
				return;
			}
			if (timedOut) {
				finish(new Error("git http-backend timed out"));
				return;
			}
			if (!headersSent) {
				finish(
					new Error(
						decoder.decode(Buffer.concat(stderr)).trim() ||
							`git http-backend exited with status ${status}`
					)
				);
			} else {
				finish();
			}
		});
		const upload = limitGitUpload(
			256 * 1024 * 1024,
			() => {
				uploadTooLarge = true;
				if (!response.headersSent) {
					response.writeHead(413).end("Request body too large");
				}
				stop();
			},
			uploadChunks
				? (chunk) => {
						if (uploadCaptureOverflow) {
							return;
						}
						uploadCapturedBytes += chunk.length;
						if (uploadCapturedBytes <= MAX_UPLOAD_PACK_CAPTURE_BYTES) {
							uploadChunks.push(chunk);
						} else {
							uploadChunks.length = 0;
							uploadCaptureOverflow = true;
						}
					}
				: undefined
		);
		upload.on("error", () => {
			request.unpipe(upload);
			child.stdin.destroy();
		});
		request.pipe(upload).pipe(child.stdin);
	});
}

function classifyUploadPackBody(
	body: Buffer,
	contentEncoding: string | string[] | undefined
): UploadPackEventType | undefined {
	try {
		const encoding = Array.isArray(contentEncoding)
			? contentEncoding[0]
			: contentEncoding;
		const decoded =
			encoding?.toLowerCase() === "gzip" ? gunzipSync(body) : body;
		return getUploadPackEventType(decoded);
	} catch {
		// Git has already served the request; a malformed body must never fail it.
		return undefined;
	}
}

export function limitGitUpload(
	maxBytes: number,
	onLimit: () => void,
	onChunk?: (chunk: Buffer) => void
): Transform {
	let received = 0;
	return new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			received += chunk.length;
			if (received > maxBytes) {
				onLimit();
				callback(new Error("Git upload exceeds the request size limit"));
			} else {
				onChunk?.(chunk);
				callback(null, chunk);
			}
		},
	});
}

function readRequest(request: IncomingMessage): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.once("end", () => resolve(Buffer.concat(chunks)));
		request.once("error", reject);
	});
}

function validateComponent(value: string, type: string): void {
	if (!componentPattern.test(value)) {
		throw new Error(`Invalid ${type}`);
	}
}

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return false;
		}
		throw error;
	}
}

async function withRepositoryLocks<T>(
	repositoryLocks: RepositoryLocks,
	paths: string[],
	action: () => Promise<T>
): Promise<T> {
	const keys = [...new Set(paths)].sort();
	const previous = keys.map(
		(key) => repositoryLocks.get(key) ?? Promise.resolve()
	);
	let release!: () => void;
	const current = new Promise<void>((resolve) => {
		release = resolve;
	});
	for (const key of keys) {
		repositoryLocks.set(key, current);
	}
	await Promise.all(previous);
	try {
		return await action();
	} finally {
		release();
		for (const key of keys) {
			if (repositoryLocks.get(key) === current) {
				repositoryLocks.delete(key);
			}
		}
	}
}
