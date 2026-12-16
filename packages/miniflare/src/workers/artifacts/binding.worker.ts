import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { basicAuth } from "hono/basic-auth";
import { some } from "hono/combine";
import { HTTPException } from "hono/http-exception";
import { Hono } from "hono/tiny";
import {
	createArtifactsEvent,
	createPushedPayload,
	getRefUpdates,
	isUploadPackEventType,
	listsPushedCommits,
	matchesArtifactsEventRoute,
	MAX_PUSH_COMMITS,
	routeReceives,
	toArtifactsEventMessage,
	type ArtifactsEvent,
	type ArtifactsEventRoute,
	type ArtifactsEventType,
	type CommitRange,
	type RefUpdate,
	type RepoPayload,
} from "./events";
import { ArtifactsHeaders } from "./headers";
import type { Context, MiddlewareHandler } from "hono";

const repoName = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_LOG_LIMIT = 1000;

type TokenScope = "read" | "write";

type RepositorySource =
	| { type: "fork"; repository: string }
	| { type: "remote"; url: string };

interface RepositoryOptions {
	description?: string | undefined;
	readOnly?: boolean;
	setDefaultBranch?: string;
}

interface ForkOptions {
	description?: string;
	readOnly?: boolean;
	defaultBranchOnly?: boolean;
}

interface ImportRepositoryOptions {
	source: { url: string; branch?: string; depth?: number };
	target: { name: string; opts?: { description?: string; readOnly?: boolean } };
}

interface RepositoryToken {
	id: string;
	tokenHash: string;
	scope: TokenScope;
	createdAt: string;
	expiresAt: string;
	revokedAt?: string;
}

interface CreatedToken {
	record: RepositoryToken;
	plaintext: string;
}

interface Repository {
	id: string;
	name: string;
	namespace: string;
	description?: string | undefined;
	readOnly: boolean;
	defaultBranch: string;
	remote: string;
	source?: RepositorySource | undefined;
	createdAt: string;
	updatedAt: string;
	lastPushAt?: string | undefined;
	// A failed native deletion stays retryable without exposing the repository.
	deleting?: boolean;
	tokens: RepositoryToken[];
}

interface RepositoryMetadata {
	id: string;
	name: string;
	remote: string;
	defaultBranch: string;
	description: string | null;
	source: string | null;
	readOnly: boolean;
	createdAt: string;
	updatedAt: string;
	lastPushAt: string | null;
}

interface CreateRepositoryResult {
	id: string;
	name: string;
	description: string | null;
	defaultBranch: string;
	remote: string;
	token: string;
}

interface CreateTokenResult {
	id: string;
	plaintext: string;
	scope: TokenScope;
	expiresAt: string;
}
type TokenInfo = Omit<RepositoryToken, "tokenHash" | "revokedAt"> & {
	state: "active" | "expired" | "revoked";
};

interface RepositoryListOptions {
	cursor?: string;
	limit?: number;
}

type RepositoryListResult = {
	repos: Array<
		Omit<RepositoryMetadata, "remote"> & {
			status: "ready";
			jurisdiction: "unrestricted";
		}
	>;
	total: number;
	cursor?: string;
};

/** Repository listing options supported by the REST API. */
export interface ExplorerRepositoryListOptions {
	cursor?: string;
	limit?: number;
	search?: string;
	sort?: "created_at" | "updated_at" | "last_push_at" | "name";
	direction?: "asc" | "desc";
}

export interface ExplorerRepositoryList {
	repos: RepositoryMetadata[];
	total: number;
	cursor?: string;
}

export interface ExplorerNamespaceSummary {
	namespace: string;
	repoCount: number;
	createdAt: string;
	updatedAt: string;
}

export type ExplorerForkResult = CreateRepositoryResult & { objects: number };

export type ExplorerTokenInfo = TokenInfo;

interface RepositoryLogOptions {
	ref?: string;
	limit?: number;
	offset?: number;
}

interface BackendState {
	defaultBranch: string;
	refs: Record<string, string>;
	/** Set by a fork: the objects copied from its source. */
	objects?: number;
}

/** Refs before and after one push, as the Git backend recorded them. */
interface PushRefs {
	before: Record<string, string>;
	after: Record<string, string>;
}

type BackendRequest =
	| { action: "create"; defaultBranch: string }
	| { action: "delete" }
	| {
			action: "fork";
			sourceName: string;
			sourceBranch: string;
			defaultBranchOnly?: boolean;
	  }
	| { action: "import"; sourceUrl: string; branch?: string; depth?: number }
	| { action: "refs" }
	| { action: "abortPush"; requestId: string }
	| { action: "pushRefs"; requestId: string }
	| {
			action: "commitRange";
			after: string;
			before: string;
			limit: number;
			maxWalk: number;
	  }
	| { action: "readBlob"; hash: string }
	| { action: "readTree"; hash: string }
	| {
			action: "readTreeAtPath";
			ref?: string;
			path?: string;
			recursive?: boolean;
			limit?: number;
			maxDepth?: number;
			cursor?: string;
	  }
	| {
			action: "listRefs";
			prefix?: string;
			limit?: number;
			cursor?: string;
	  }
	| { action: "readCommit"; hash: string }
	| { action: "file"; ref: string; path: string }
	| { action: "log"; ref?: string; limit?: number; offset?: number };

export interface TreeEntry {
	name: string;
	mode: string;
	hash: string;
	type: "tree" | "blob" | "symlink" | "gitlink" | "exec";
	size?: number;
}

export interface TreePathEntry extends TreeEntry {
	path: string;
}

export interface TreeLookup {
	ref?: string;
	path?: string;
	recursive?: boolean;
	limit?: number;
	maxDepth?: number;
	cursor?: string;
}

export interface TreeListing {
	treeHash: string;
	path: string;
	truncated: boolean;
	entries: TreePathEntry[];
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

export interface ListRefsOptions {
	prefix?: string;
	limit?: number;
	cursor?: string;
}

export interface ListRefsResult {
	head: GitHeadRef;
	refs: GitRefEntry[];
	cursor?: string;
}

interface CommitMetadata {
	hash: string;
	treeHash: string;
	message: string;
	author: { name: string; email: string };
	committer: { name: string; email: string };
	parents: string[];
	authoredAt: number;
	committedAt: number;
}

/** Repository handle as sent over RPC; the wrapped binding unwraps each outcome. */
interface LocalArtifactsRepo {
	info(): Promise<Outcome<RepositoryMetadata>>;
	createToken(
		scope?: TokenScope,
		ttl?: number
	): Promise<Outcome<CreateTokenResult>>;
	listTokens(): Promise<Outcome<{ total: number; tokens: TokenInfo[] }>>;
	revokeToken(tokenOrId: string): Promise<Outcome<boolean>>;
	readBlob(hash: string): Promise<Outcome<RepoFile | null>>;
	readTree(
		hashOrOpts?: string | TreeLookup
	): Promise<Outcome<TreeEntry[] | TreeListing | null>>;
	readCommit(hash: string): Promise<Outcome<CommitMetadata | null>>;
	readFile(args: {
		ref: string;
		path: string;
	}): Promise<Outcome<RepoFile | null>>;
	log(options?: RepositoryLogOptions): Promise<Outcome<CommitMetadata[]>>;
	listRefs(options?: ListRefsOptions): Promise<Outcome<ListRefsResult>>;
	fork(
		name: string,
		options?: ForkOptions
	): Promise<Outcome<CreateRepositoryResult>>;
}

interface BackendBlob {
	data: string;
}

/**
 * File contents as sent over RPC. A `Blob` is serialized whole, and workerd
 * caps a serialized RPC value at 32 MiB, so a file at Artifacts' 32 MiB limit
 * would not fit. A stream is not subject to that cap; the wrapped binding turns
 * it back into a `Blob` in the caller's isolate.
 */
export interface RepoFile {
	body: ReadableStream<Uint8Array>;
	/** The `Blob` type; empty for `readBlob()`, as for a typeless `Blob`. */
	type: string;
}

function repoFile(bytes: Uint8Array<ArrayBuffer>, type = ""): RepoFile {
	return { body: new Blob([bytes]).stream(), type };
}

type ArtifactsErrorCode =
	| "ALREADY_EXISTS"
	| "NOT_FOUND"
	| "INVALID_INPUT"
	| "INVALID_REPO_NAME"
	| "INVALID_TTL"
	| "INVALID_URL"
	| "REMOTE_AUTH_REQUIRED"
	| "OPS_LIMIT_EXCEEDED"
	| "STORAGE_LIMIT_EXCEEDED"
	| "REPO_COUNT_LIMIT_EXCEEDED"
	| "MEMORY_LIMIT"
	| "RATE_LIMITED"
	| "UPSTREAM_UNAVAILABLE"
	| "INTERNAL_ERROR";

const numericCodes: Record<ArtifactsErrorCode, number> = {
	INVALID_INPUT: 10100,
	INVALID_REPO_NAME: 10101,
	INVALID_TTL: 10103,
	INVALID_URL: 10104,
	REMOTE_AUTH_REQUIRED: 10106,
	NOT_FOUND: 10200,
	ALREADY_EXISTS: 10201,
	OPS_LIMIT_EXCEEDED: 10307,
	STORAGE_LIMIT_EXCEEDED: 10308,
	REPO_COUNT_LIMIT_EXCEEDED: 10309,
	INTERNAL_ERROR: 10400,
	UPSTREAM_UNAVAILABLE: 10401,
	MEMORY_LIMIT: 10402,
	RATE_LIMITED: 10403,
};

class ArtifactsError extends Error {
	readonly code: ArtifactsErrorCode;
	readonly numericCode: number;

	constructor(code: ArtifactsErrorCode, message: string) {
		super(message);
		this.name = "ArtifactsError";
		this.code = code;
		this.numericCode = numericCodes[code];
	}
}

/**
 * Exceptions that cross a workerd RPC boundary are logged as uncaught when
 * workerd runs with `--verbose`, as Workers Vitest does by default. Every RPC
 * method here returns an outcome instead, and the wrapped binding in
 * `wrapped-binding.worker.ts` rethrows failures inside the caller's isolate.
 */
export type Outcome<T> =
	| { ok: true; value: T }
	| {
			ok: false;
			error: { code: ArtifactsErrorCode; numericCode: number; message: string };
	  };

interface LocalArtifactsEnvironment {
	config: { namespace: string; origin: string; createdAt?: string };
	localArtifactsNamespace: DurableObjectNamespace<LocalArtifactsNamespaceObject>;
	gitBackend: Fetcher;
	/**
	 * Subscriptions receiving this namespace's events. Miniflare generates these
	 * routes and their target bindings together, so each target binding exists
	 * and matches its route's target type.
	 */
	eventRoutes?: ArtifactsEventRoute[];
	[target: `ARTIFACTS_EVENT_TARGET_${number}`]:
		| WorkflowCreateTarget
		| undefined;
}

/** The parts of a Workflow binding service used to start an instance. */
interface WorkflowCreateTarget {
	create(options: { params: unknown }): Promise<unknown>;
}

type RepositoryMap = Record<string, Repository>;

export class LocalArtifactsNamespace extends WorkerEntrypoint<LocalArtifactsEnvironment> {
	async create(
		name: string,
		options: RepositoryOptions = {}
	): Promise<Outcome<CreateRepositoryResult>> {
		return forward(() => this.#namespace().create(name, options));
	}

	async get(name: string): Promise<Outcome<LocalArtifactsRepo>> {
		return forward(
			() =>
				this.#namespace().get(name) as unknown as Promise<
					Outcome<LocalArtifactsRepo>
				>
		);
	}

	async import(
		options: ImportRepositoryOptions
	): Promise<Outcome<CreateRepositoryResult>> {
		return forward(() => this.#namespace().import(options));
	}

	async list(
		options: RepositoryListOptions = {}
	): Promise<Outcome<RepositoryListResult>> {
		return forward(() => this.#namespace().list(options));
	}

	async delete(name: string): Promise<Outcome<boolean>> {
		return forward(() => this.#namespace().delete(name));
	}

	override async fetch(request: Request): Promise<Response> {
		return this.#namespace().fetch(request);
	}

	#namespace(): DurableObjectStub<LocalArtifactsNamespaceObject> {
		const { localArtifactsNamespace, config } = this.env;
		return localArtifactsNamespace.get(
			localArtifactsNamespace.idFromName(config.namespace)
		);
	}
}

/**
 * Administrative entrypoint for the Local Explorer, which serves the public
 * REST API, as `cf --local` uses it. It reuses the binding's operations and
 * adds the REST-only views: repository IDs, namespace summaries, and token
 * revocation by ID across the namespace.
 */
export class LocalArtifactsExplorer extends WorkerEntrypoint<LocalArtifactsEnvironment> {
	summary(): Promise<Outcome<ExplorerNamespaceSummary>> {
		return forward(() => this.#namespace().explorerSummary());
	}

	list(
		options: ExplorerRepositoryListOptions = {}
	): Promise<Outcome<ExplorerRepositoryList>> {
		return forward(() => this.#namespace().explorerList(options));
	}

	info(name: string): Promise<Outcome<RepositoryMetadata>> {
		return forward(() => this.#namespace().explorerInfo(name));
	}

	create(
		name: string,
		options: RepositoryOptions = {}
	): Promise<Outcome<CreateRepositoryResult>> {
		return forward(() => this.#namespace().create(name, options));
	}

	import(
		options: ImportRepositoryOptions
	): Promise<Outcome<CreateRepositoryResult>> {
		return forward(() => this.#namespace().import(options));
	}

	/** Resolves to the deleted repository's ID, or `null` if there was none. */
	delete(name: string): Promise<Outcome<string | null>> {
		return forward(() => this.#namespace().explorerDelete(name));
	}

	fork(
		sourceName: string,
		name: string,
		options: ForkOptions = {}
	): Promise<Outcome<ExplorerForkResult>> {
		return forward(() =>
			this.#namespace().explorerFork(sourceName, name, options)
		);
	}

	listTokens(name: string): Promise<Outcome<ExplorerTokenInfo[]>> {
		return forward(() => this.#namespace().explorerTokens(name));
	}

	createToken(
		name: string,
		scope?: TokenScope,
		ttl?: number
	): Promise<Outcome<CreateTokenResult>> {
		return forward(() =>
			this.#namespace().explorerCreateToken(name, scope, ttl)
		);
	}

	/** Resolves to whether an active token with this ID was revoked. */
	revokeToken(id: string): Promise<Outcome<boolean>> {
		return forward(() => this.#namespace().explorerRevokeToken(id));
	}

	#namespace(): DurableObjectStub<LocalArtifactsNamespaceObject> {
		const { localArtifactsNamespace, config } = this.env;
		return localArtifactsNamespace.get(
			localArtifactsNamespace.idFromName(config.namespace)
		);
	}
}

export class LocalArtifactsNamespaceObject extends DurableObject<LocalArtifactsEnvironment> {
	// The resolved tail lets the first mutation run immediately. exclusive()
	// serializes subsequent metadata and backend mutations across awaits.
	private operations = Promise.resolve();

	async create(
		name: string,
		options: RepositoryOptions = {}
	): Promise<Outcome<CreateRepositoryResult>> {
		return outcome(() => this.#create(name, options));
	}

	async get(name: string): Promise<Outcome<LocalArtifactsRepo>> {
		return outcome(async () => {
			validateName(name);
			const repository = await this.getRepo(name);
			return createRepoHandle(this, repository.name, repository.id);
		});
	}

	async import(
		options: ImportRepositoryOptions
	): Promise<Outcome<CreateRepositoryResult>> {
		return outcome(() => this.#import(options));
	}

	async list(
		options: RepositoryListOptions = {}
	): Promise<Outcome<RepositoryListResult>> {
		return outcome(() => this.#list(options));
	}

	async delete(name: string): Promise<Outcome<boolean>> {
		return outcome(async () => (await this.#delete(name)) !== null);
	}

	async explorerSummary(): Promise<Outcome<ExplorerNamespaceSummary>> {
		return outcome(async () => {
			const [repositoriesMap, storedUpdatedAt] = await Promise.all([
				this.repos(),
				this.ctx.storage.get<string>("namespaceUpdatedAt"),
			]);
			const repositories = liveRepositories(repositoriesMap);
			const createdAt =
				this.env.config.createdAt ??
				repositories.map((repository) => repository.createdAt).sort()[0] ??
				new Date().toISOString();
			const updatedAt = [
				createdAt,
				...(storedUpdatedAt === undefined ? [] : [storedUpdatedAt]),
				...repositories.map((repository) => repository.updatedAt),
			].reduce((latest, time) => (time > latest ? time : latest));
			return {
				namespace: this.env.config.namespace,
				repoCount: repositories.length,
				createdAt,
				updatedAt,
			};
		});
	}

	async explorerList(
		options: ExplorerRepositoryListOptions = {}
	): Promise<Outcome<ExplorerRepositoryList>> {
		return outcome(async () => {
			const { repos, total, cursor } = await this.#listRepositories(options);
			return {
				repos: repos.map(repoMetadata),
				total,
				...(cursor === undefined ? {} : { cursor }),
			};
		});
	}

	async explorerInfo(name: string): Promise<Outcome<RepositoryMetadata>> {
		return outcome(async () => {
			validateName(name);
			return repoMetadata(await this.getRepo(name));
		});
	}

	async explorerDelete(name: string): Promise<Outcome<string | null>> {
		return outcome(() => this.#delete(name));
	}

	async explorerFork(
		sourceName: string,
		name: string,
		options: ForkOptions = {}
	): Promise<Outcome<ExplorerForkResult>> {
		return outcome(() => this.#fork(sourceName, name, options));
	}

	async explorerTokens(name: string): Promise<Outcome<ExplorerTokenInfo[]>> {
		return outcome(async () => {
			validateName(name);
			return tokenInfos(await this.getRepo(name));
		});
	}

	async explorerCreateToken(
		name: string,
		scope?: TokenScope,
		ttl?: number
	): Promise<Outcome<CreateTokenResult>> {
		return outcome(async () => {
			validateName(name);
			return this.createToken(name, scope, ttl);
		});
	}

	async explorerRevokeToken(id: string): Promise<Outcome<boolean>> {
		return outcome(async () => {
			if (!isTokenId(id)) {
				return false;
			}
			const repository = liveRepositories(await this.repos()).find(
				(candidate) => candidate.tokens.some((token) => token.id === id)
			);
			if (repository === undefined) {
				return false;
			}
			return this.revokeToken(repository.name, id, repository.id);
		});
	}

	#create(
		name: string,
		options: RepositoryOptions
	): Promise<CreateRepositoryResult> {
		return this.exclusive(async () => {
			validateName(name);
			validateRepositoryOptions(options);
			const repositories = await this.repos();
			await this.finishDeletion(repositories, name);
			if (hasRepository(repositories, name)) {
				throw new ArtifactsError(
					"ALREADY_EXISTS",
					`repo already exists: ${name}`
				);
			}

			const repository = makeRepo(
				name,
				this.env.config.namespace,
				this.env.config.origin,
				options
			);
			try {
				const state = await this.backend<BackendState>(repository, {
					action: "create",
					defaultBranch: repository.defaultBranch,
				});
				applyBackendState(repository, state);
				repositories[name.toLowerCase()] = repository;
				const token = await createToken(repository, "write");
				try {
					await this.saveRepos(repositories);
				} catch {
					await this.deleteBackend(repository);
					throw new ArtifactsError(
						"INTERNAL_ERROR",
						"Unable to persist Artifacts repository"
					);
				}
				this.publish(
					createArtifactsEvent(
						"cf.artifacts.repo.created",
						eventRepo(repository),
						repoPayload(repository)
					)
				);
				this.publish(tokenCreatedEvent(repository, token.record));
				return createRepoResult(repository, token);
			} catch (error) {
				if (error instanceof ArtifactsError) {
					throw error;
				}
				throw new ArtifactsError(
					"INTERNAL_ERROR",
					"Unable to create Artifacts repository"
				);
			}
		});
	}

	#import(options: ImportRepositoryOptions): Promise<CreateRepositoryResult> {
		return this.exclusive(async () => {
			const { source, target, sourceUrl } = parseImportRequest(options);
			const repositories = await this.repos();
			await this.finishDeletion(repositories, target.name);
			if (hasRepository(repositories, target.name)) {
				throw new ArtifactsError(
					"ALREADY_EXISTS",
					`repo already exists: ${target.name}`
				);
			}
			validateRepositoryOptions(target.opts ?? {});
			const repository = makeRepo(
				target.name,
				this.env.config.namespace,
				this.env.config.origin,
				target.opts ?? {}
			);
			// The clone URL may contain one-time credentials. Keep them out of
			// repository metadata returned by info() and persisted in storage.
			const publicSourceUrl = new URL(sourceUrl);
			publicSourceUrl.username = "";
			publicSourceUrl.password = "";
			publicSourceUrl.search = "";
			publicSourceUrl.hash = "";
			repository.source = { type: "remote", url: publicSourceUrl.href };
			const state = await this.backend<BackendState>(repository, {
				action: "import",
				sourceUrl: sourceUrl.href,
				...(source.branch === undefined ? {} : { branch: source.branch }),
				...(source.depth === undefined ? {} : { depth: source.depth }),
			});
			applyBackendState(repository, state);
			repository.updatedAt = new Date().toISOString();
			const token = await createToken(repository, "write");
			repositories[repository.name.toLowerCase()] = repository;
			try {
				await this.saveRepos(repositories);
			} catch {
				await this.deleteBackend(repository);
				throw new ArtifactsError(
					"INTERNAL_ERROR",
					"Unable to persist imported Artifacts repository"
				);
			}
			this.publish(
				createArtifactsEvent(
					"cf.artifacts.repo.imported",
					eventRepo(repository),
					{
						...repoPayload(repository),
						sourceUrl: publicSourceUrl.href,
						branch: source.branch ?? repository.defaultBranch,
					}
				)
			);
			this.publish(tokenCreatedEvent(repository, token.record));
			return createRepoResult(repository, token);
		});
	}

	async #listRepositories(options: ExplorerRepositoryListOptions): Promise<{
		repos: Repository[];
		total: number;
		cursor?: string;
	}> {
		const limit = options.limit ?? 50;
		if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
			throw new ArtifactsError(
				"INVALID_INPUT",
				"Invalid limit: must be between 1 and 200."
			);
		}
		const search = options.search?.toLowerCase();
		const repositories = sortRepositories(
			liveRepositories(await this.repos()).filter(
				(repository) =>
					!search || repository.name.toLowerCase().includes(search)
			),
			options.sort ?? "created_at",
			options.direction ?? "desc"
		);
		const offset = decodeCursor(options.cursor);
		const repos = repositories.slice(offset, offset + limit);
		const next = offset + repos.length;
		return {
			repos,
			total: repositories.length,
			...(next < repositories.length ? { cursor: encodeCursor(next) } : {}),
		};
	}

	async #list(options: RepositoryListOptions): Promise<RepositoryListResult> {
		const { repos, total, cursor } = await this.#listRepositories(options);
		return {
			repos: repos.map((repository) => {
				// List items have no `remote`; use info() for the Git URL.
				const { remote: _remote, ...metadata } = repoMetadata(repository);
				return {
					...metadata,
					status: "ready" as const,
					// Local storage has no placement jurisdiction; this is the public default.
					jurisdiction: "unrestricted" as const,
				};
			}),
			total,
			...(cursor === undefined ? {} : { cursor }),
		};
	}

	#delete(name: string): Promise<string | null> {
		return this.exclusive(async () => {
			validateName(name);
			const repositories = await this.repos();
			const key = name.toLowerCase();
			if (!Object.hasOwn(repositories, key)) {
				return null;
			}
			const repository = repositories[key];
			// Persist a tombstone before Git cleanup. A storage failure leaves the
			// live repository intact; a backend failure remains retryable by delete
			// or the next creation of this name, including after a process restart.
			if (!repository.deleting) {
				repository.deleting = true;
				await this.saveRepos(repositories);
			}
			await this.finishDeletion(repositories, name);
			return repository.id;
		});
	}

	async createToken(
		name: string,
		scope: TokenScope = "write",
		ttl?: number,
		expectedId?: string
	): Promise<CreateTokenResult> {
		return this.exclusive(async () => {
			const repositories = await this.repos();
			const repository = getRepo(repositories, name, expectedId);
			const token = await createToken(repository, scope, ttl);
			await this.saveRepos(repositories);
			this.publish(tokenCreatedEvent(repository, token.record));
			return tokenResult(token);
		});
	}

	async listTokens(
		name: string,
		expectedId?: string
	): Promise<{ total: number; tokens: TokenInfo[] }> {
		const repository = await this.getRepo(name, expectedId);
		const tokens = tokenInfos(repository).slice(0, 30);
		return { total: repository.tokens.length, tokens };
	}

	async revokeToken(
		name: string,
		tokenOrId: string,
		expectedId?: string
	): Promise<boolean> {
		return this.exclusive(async () => {
			if (!isTokenId(tokenOrId) && !isArtifactToken(tokenOrId)) {
				throw new ArtifactsError(
					"INVALID_INPUT",
					"Invalid tokenOrId: must be a token id or artifact token."
				);
			}
			const repositories = await this.repos();
			const repository = getRepo(repositories, name, expectedId);
			const tokenHash = isArtifactToken(tokenOrId)
				? await hashToken(tokenOrId)
				: undefined;
			const token = repository.tokens.find(
				(candidate) =>
					candidate.id === tokenOrId ||
					(tokenHash !== undefined &&
						constantTimeEqual(candidate.tokenHash, tokenHash))
			);
			// Only an active token can be revoked; an expired one stays "expired".
			if (!token || tokenState(token) !== "active") {
				return false;
			}
			token.revokedAt = new Date().toISOString();
			await this.saveRepos(repositories);
			this.publish(
				createArtifactsEvent(
					"cf.artifacts.repo.token.revoked",
					eventRepo(repository),
					{ tokenId: token.id }
				)
			);
			return true;
		});
	}

	async fork(
		sourceName: string,
		name: string,
		options: ForkOptions = {},
		expectedId?: string
	): Promise<CreateRepositoryResult> {
		const { objects: _objects, ...result } = await this.#fork(
			sourceName,
			name,
			options,
			expectedId
		);
		return result;
	}

	#fork(
		sourceName: string,
		name: string,
		options: ForkOptions,
		expectedId?: string
	): Promise<ExplorerForkResult> {
		return this.exclusive(async () => {
			validateName(name);
			validateRepositoryOptions(options);
			const repositories = await this.repos();
			const source = getRepo(repositories, sourceName, expectedId);
			await this.finishDeletion(repositories, name);
			if (hasRepository(repositories, name)) {
				throw new ArtifactsError(
					"ALREADY_EXISTS",
					`repo already exists: ${name}`
				);
			}
			const fork = makeRepo(
				name,
				this.env.config.namespace,
				this.env.config.origin,
				options
			);
			let state: BackendState;
			try {
				state = await this.backend<BackendState>(fork, {
					action: "fork",
					sourceName: source.name,
					sourceBranch: source.defaultBranch,
					...(options.defaultBranchOnly === undefined
						? {}
						: { defaultBranchOnly: options.defaultBranchOnly }),
				});
			} catch {
				throw new ArtifactsError(
					"INTERNAL_ERROR",
					"Unable to fork Artifacts repository"
				);
			}
			applyBackendState(fork, state);
			fork.source = { type: "fork", repository: source.name };
			const token = await createToken(fork, "write");
			repositories[name.toLowerCase()] = fork;
			try {
				await this.saveRepos(repositories);
			} catch {
				await this.deleteBackend(fork);
				throw new ArtifactsError(
					"INTERNAL_ERROR",
					"Unable to persist forked Artifacts repository"
				);
			}
			// Fork events are published from the source repository.
			this.publish(
				createArtifactsEvent("cf.artifacts.repo.forked", eventRepo(source), {
					...repoPayload(fork),
					namespace: fork.namespace,
					repoName: fork.name,
				})
			);
			this.publish(tokenCreatedEvent(fork, token.record));
			return { ...createRepoResult(fork, token), objects: state.objects ?? 0 };
		});
	}

	override async fetch(request: Request): Promise<Response> {
		return gitApp.fetch(request, {
			state: this,
			namespace: this.env.config.namespace,
		});
	}

	async repos(): Promise<RepositoryMap> {
		const repositories =
			(await this.ctx.storage.get<RepositoryMap>("repos")) ??
			(Object.create(null) as RepositoryMap);
		// The local Git listener can move after a process restart.
		for (const repository of Object.values(repositories)) {
			repository.remote = `${this.env.config.origin}/git/${repository.namespace}/${repository.name}.git`;
		}
		return repositories;
	}

	saveRepos(repositories: RepositoryMap): Promise<void> {
		for (const repository of Object.values(repositories)) {
			repository.tokens = retainTokens(repository.tokens);
		}
		return this.ctx.storage.put({
			repos: repositories,
			namespaceUpdatedAt: new Date().toISOString(),
		});
	}

	private async finishDeletion(
		repositories: RepositoryMap,
		name: string
	): Promise<void> {
		const key = name.toLowerCase();
		if (!Object.hasOwn(repositories, key)) {
			return;
		}
		const repository = repositories[key];
		if (!repository.deleting) {
			return;
		}
		await this.backend(repository, { action: "delete" });
		delete repositories[key];
		await this.saveRepos(repositories);
		this.publish(
			createArtifactsEvent(
				"cf.artifacts.repo.deleted",
				eventRepo(repository),
				repoPayload(repository)
			)
		);
	}

	async getRepo(name: string, expectedId?: string): Promise<Repository> {
		return getRepo(await this.repos(), name, expectedId);
	}

	async backend<T = unknown>(
		repository: Repository,
		request: BackendRequest
	): Promise<T> {
		const response = await this.env.gitBackend.fetch(
			"http://local-artifacts-backend/__local_artifacts__",
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					...request,
					namespace: repository.namespace,
					name: repository.name,
					generation: repository.id,
				}),
			}
		);
		if (!response.ok) {
			const message = await response.text();
			const storageError = response.headers.get(ArtifactsHeaders.STORAGE_ERROR);
			if (
				response.status === 409 &&
				(storageError === "creation-lock" ||
					storageError === "on-disk-conflict") &&
				(request.action === "create" ||
					request.action === "fork" ||
					request.action === "import")
			) {
				// Only the sidecar's typed local-storage failures carry safe diagnostics.
				throw new ArtifactsError("INTERNAL_ERROR", message);
			}
			if (
				response.status === 413 &&
				response.headers.get(ArtifactsHeaders.OBJECT_ERROR) === "memory-limit"
			) {
				throw new ArtifactsError(
					"MEMORY_LIMIT",
					"The object is too large to read through the binding."
				);
			}
			if (
				response.status === 400 &&
				response.headers.get(ArtifactsHeaders.OBJECT_ERROR) === "invalid-input"
			) {
				throw new ArtifactsError("INVALID_INPUT", message || "Invalid input.");
			}
			if (request.action === "import") {
				throw classifyImportError(message);
			}
			throw new ArtifactsError("INTERNAL_ERROR", "An internal error occurred.");
		}
		return response.json<T>();
	}

	private async deleteBackend(repository: Repository): Promise<void> {
		try {
			await this.backend(repository, { action: "delete" });
		} catch {
			// Preserve the original persistence error; native delete is idempotent on retry.
		}
	}

	async gitFetch(
		repository: Repository,
		request: Request,
		requestId?: string
	): Promise<Response> {
		const headers = new Headers(request.headers);
		headers.delete("Authorization");
		headers.delete("X-Auth-Key");
		headers.delete(ArtifactsHeaders.REQUEST_ID);
		headers.set(ArtifactsHeaders.GENERATION, repository.id);
		if (requestId) {
			headers.set(ArtifactsHeaders.REQUEST_ID, requestId);
		}
		const url = new URL(request.url);
		url.pathname = url.pathname.replace(
			/^\/git\/[^/]+\/[^/]+\.git/,
			`/git/${repository.namespace}/${repository.name}.git`
		);
		const response = await this.env.gitBackend.fetch(
			new Request(url, new Request(request, { headers }))
		);
		const uploadPackEvent = response.headers.get(
			ArtifactsHeaders.UPLOAD_PACK_EVENT
		);
		if (!uploadPackEvent) {
			return response;
		}
		const responseHeaders = new Headers(response.headers);
		responseHeaders.delete(ArtifactsHeaders.UPLOAD_PACK_EVENT);
		if (response.ok && isUploadPackEventType(uploadPackEvent)) {
			this.publish(
				createArtifactsEvent(uploadPackEvent, eventRepo(repository), {})
			);
		}
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers: responseHeaders,
		});
	}
	/**
	 * Serves a receive-pack (push) request, synchronizes repository metadata
	 * once the response finishes or cancels, and publishes push events.
	 */
	async gitReceivePack(
		repository: Repository,
		request: Request
	): Promise<Response> {
		// The Git backend records this push's refs under its repository lock.
		const requestId = crypto.randomUUID();
		const response = await this.gitFetch(repository, request, requestId);
		const syncRefs = async () => {
			try {
				await this.syncAfterPush(repository.name, repository.id, requestId);
			} catch {
				// Git has already accepted the push; metadata bookkeeping must not fail the client request.
			}
		};
		// Sync failed pushes too: Git may have updated some refs, and syncing
		// releases the backend's record of the push.
		if (!response.body) {
			await syncRefs();
			return response;
		}
		// A canceled response may leave the sidecar blocked on its output socket.
		// Stop only this push, then synchronize after its repository lock releases.
		const reader = response.body.getReader();
		let canceled = false;
		let synchronization: Promise<void> | undefined;
		const syncOnce = () => (synchronization ??= syncRefs());
		const body = new ReadableStream<Uint8Array>({
			pull: async (controller) => {
				try {
					const { done, value } = await reader.read();
					if (done) {
						await syncOnce();
						if (!canceled) {
							controller.close();
						}
					} else if (!canceled) {
						controller.enqueue(value);
					}
				} catch (error) {
					this.ctx.waitUntil(syncOnce());
					if (!canceled) {
						controller.error(error);
					}
				}
			},
			cancel: () => {
				canceled = true;
				this.ctx.waitUntil(
					(async () => {
						try {
							await this.backend(repository, {
								action: "abortPush",
								requestId,
							});
						} catch {
							// The sidecar may already have finished or stopped.
						}
						void reader.cancel().catch(() => {});
						await syncOnce();
					})()
				);
			},
		});
		return new Response(body, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		});
	}

	/**
	 * Records a finished push: bumps the repository's push time and publishes
	 * a push event for each ref it changed.
	 *
	 * @param requestId - The push request, whose refs the Git backend
	 * recorded under its repository lock
	 */
	private async syncAfterPush(
		name: string,
		id: string,
		requestId: string
	): Promise<void> {
		// Read outside exclusive(): the backend may wait for another push's lock.
		const pushed = await this.backend<PushRefs | null>(
			await this.getRepo(name, id),
			{ action: "pushRefs", requestId }
		);
		const updates =
			pushed === null ? [] : getRefUpdates(pushed.before, pushed.after);
		if (updates.length === 0) {
			return;
		}
		const repository = await this.exclusive(async () => {
			const repositories = await this.repos();
			const repository = getRepo(repositories, name, id);
			repository.updatedAt = new Date().toISOString();
			repository.lastPushAt = repository.updatedAt;
			await this.saveRepos(repositories);
			return repository;
		});
		if (this.subscribesTo(["cf.artifacts.repo.pushed"], repository.name)) {
			// Reading commits must not hold up the push response.
			this.ctx.waitUntil(this.publishPushes(repository, updates));
		}
	}

	/**
	 * Publishes pushes one ref at a time: each reads up to 21 commits with
	 * native Git, and a push can change thousands of refs.
	 */
	private async publishPushes(
		repository: Repository,
		updates: RefUpdate[]
	): Promise<void> {
		for (const update of updates) {
			await this.publishPush(repository, update);
		}
	}

	/** Publishes one push event per changed ref, as production does. */
	private async publishPush(
		repository: Repository,
		update: RefUpdate
	): Promise<void> {
		let range: CommitRange | undefined;
		try {
			range = listsPushedCommits(update)
				? await this.backend<CommitRange>(repository, {
						action: "commitRange",
						after: update.after,
						before: update.before,
						limit: MAX_PUSH_COMMITS,
						// One more than listed shows that commits were left out.
						maxWalk: MAX_PUSH_COMMITS + 1,
					})
				: undefined;
		} catch (error) {
			// Production skips an update whose commits it cannot read.
			console.warn(
				`Artifacts push event skipped (repo=${repository.name} ref=${update.ref}): ${String(error)}`
			);
			return;
		}
		this.publish(
			createArtifactsEvent(
				"cf.artifacts.repo.pushed",
				eventRepo(repository),
				createPushedPayload(update, range)
			)
		);
	}

	/**
	 * Whether any subscription receives one of these event types from a
	 * repository. Git events cost extra Git work to build, so they are only
	 * built for a subscriber.
	 */
	private subscribesTo(types: ArtifactsEventType[], repoName: string): boolean {
		return (this.env.eventRoutes ?? []).some((route) =>
			types.some((type) => routeReceives(route, type, repoName))
		);
	}
	private publish(event: ArtifactsEvent): void {
		for (const route of this.env.eventRoutes ?? []) {
			if (matchesArtifactsEventRoute(route, event)) {
				// Committed mutations must not fail because event delivery failed.
				this.ctx.waitUntil(
					this.deliver(route, event).catch((error: unknown) => {
						// Name the subscription, never the payload: it may identify tokens.
						console.warn(
							`Artifacts event delivery failed (event=${event.type} subscription=${route.id} target=${route.target.type}): ${String(error)}`
						);
					})
				);
			}
		}
	}

	private async deliver(
		route: ArtifactsEventRoute,
		event: ArtifactsEvent
	): Promise<void> {
		const message = toArtifactsEventMessage(event, route.id);
		const target =
			this.env[route.target.binding as `ARTIFACTS_EVENT_TARGET_${number}`];
		if (target === undefined) {
			throw new Error(`Missing event target binding ${route.target.binding}`);
		}
		// The instance handle is an RPC stub; release it straight away.
		const instance = await target.create({ params: message });
		(instance as Partial<Disposable> | undefined)?.[Symbol.dispose]?.();
	}

	private async exclusive<T>(action: () => Promise<T>): Promise<T> {
		const previous = this.operations;
		let release!: () => void;
		this.operations = new Promise<void>((resolve) => {
			release = resolve;
		});
		await previous;
		try {
			return await action();
		} finally {
			release();
		}
	}
}

function eventRepo(repository: Repository): {
	namespace: string;
	repoName: string;
} {
	return { namespace: repository.namespace, repoName: repository.name };
}

function repoPayload(repository: Repository): RepoPayload {
	return {
		repoId: repository.id,
		defaultBranch: repository.defaultBranch,
		description: repository.description ?? null,
		readOnly: repository.readOnly,
		createdAt: repository.createdAt,
		updatedAt: repository.updatedAt,
		lastPushAt: repository.lastPushAt ?? null,
	};
}

function tokenCreatedEvent(
	repository: Repository,
	token: RepositoryToken
): ArtifactsEvent<"cf.artifacts.repo.token.created"> {
	return createArtifactsEvent(
		"cf.artifacts.repo.token.created",
		eventRepo(repository),
		{ tokenId: token.id, scope: token.scope, expiresAt: token.expiresAt }
	);
}

function createRepoHandle(
	namespace: LocalArtifactsNamespaceObject,
	name: string,
	id: string
): LocalArtifactsRepo {
	const read = async <T>(request: BackendRequest): Promise<T> =>
		namespace.backend<T>(await namespace.getRepo(name, id), request);
	const readFile = async (args: {
		ref: string;
		path: string;
	}): Promise<RepoFile | null> => {
		if (!args?.ref) {
			throw new ArtifactsError("INVALID_INPUT", "Invalid ref: ref required.");
		}
		if (!args?.path) {
			throw new ArtifactsError("INVALID_INPUT", "Invalid path: path required.");
		}
		const path = normalizePath(args.path);
		if (path === null) {
			return null;
		}
		const result = await read<BackendBlob | null>({
			action: "file",
			ref: args.ref,
			path,
		});
		if (result === null) {
			return null;
		}
		const bytes = decodeBase64(result.data);
		return repoFile(bytes, contentType(args.path, bytes));
	};

	return {
		info: () =>
			outcome(async () => repoMetadata(await namespace.getRepo(name, id))),
		createToken: (scope: TokenScope = "write", ttl?: number) =>
			outcome(() => namespace.createToken(name, scope, ttl, id)),
		listTokens: () => outcome(() => namespace.listTokens(name, id)),
		revokeToken: (tokenOrId: string) =>
			outcome(() => namespace.revokeToken(name, tokenOrId, id)),
		readBlob: (hash: string) =>
			outcome(async () => {
				validateHash(hash);
				const result = await read<BackendBlob | null>({
					action: "readBlob",
					hash,
				});
				return result === null ? null : repoFile(decodeBase64(result.data));
			}),
		readTree: (hashOrOpts?: string | TreeLookup) =>
			outcome(async () => {
				if (typeof hashOrOpts === "string") {
					validateHash(hashOrOpts);
					return await read<TreeEntry[] | null>({
						action: "readTree",
						hash: hashOrOpts,
					});
				}
				const options = validateTreeLookup(hashOrOpts);
				return await read<TreeListing | null>({
					action: "readTreeAtPath",
					...(options.ref === undefined ? {} : { ref: options.ref }),
					...(options.path === undefined ? {} : { path: options.path }),
					...(options.recursive === undefined
						? {}
						: { recursive: options.recursive }),
					...(options.limit === undefined ? {} : { limit: options.limit }),
					...(options.maxDepth === undefined
						? {}
						: { maxDepth: options.maxDepth }),
					...(options.cursor === undefined ? {} : { cursor: options.cursor }),
				});
			}),
		readCommit: (hash: string) =>
			outcome(async () => {
				validateHash(hash);
				return await read<CommitMetadata | null>({
					action: "readCommit",
					hash,
				});
			}),
		readFile: (args: { ref: string; path: string }) =>
			outcome(() => readFile(args)),
		log: (options: RepositoryLogOptions = {}) =>
			outcome(async () => {
				validateLogOptions(options);
				return await read<CommitMetadata[]>({
					action: "log",
					...(options.ref === undefined ? {} : { ref: options.ref }),
					// The public API caps the page size rather than rejecting it.
					...(options.limit === undefined
						? {}
						: { limit: Math.min(options.limit, MAX_LOG_LIMIT) }),
					...(options.offset === undefined ? {} : { offset: options.offset }),
				});
			}),
		listRefs: (options: ListRefsOptions = {}) =>
			outcome(async () => {
				validateListRefsOptions(options);
				return await read<ListRefsResult>({
					action: "listRefs",
					...(options.prefix === undefined ? {} : { prefix: options.prefix }),
					...(options.limit === undefined ? {} : { limit: options.limit }),
					...(options.cursor === undefined ? {} : { cursor: options.cursor }),
				});
			}),
		fork: (targetName: string, options: ForkOptions = {}) =>
			outcome(() => namespace.fork(name, targetName, options, id)),
	};
}

type GitAppEnv = {
	Bindings: {
		state: LocalArtifactsNamespaceObject;
		namespace: string;
	};
	Variables: {
		repository: Repository;
		scope: TokenScope;
		token: RepositoryToken;
	};
};

const matchNamespace: MiddlewareHandler<GitAppEnv> = async (c, next) => {
	if (c.req.param("namespace") !== c.env.namespace) {
		return c.notFound();
	}
	await next();
};

const loadRepository: MiddlewareHandler<GitAppEnv> = async (c, next) => {
	const repoParam = c.req.param("repo") ?? "";
	if (!repoParam.endsWith(".git") || repoParam.length === 4) {
		return c.notFound();
	}
	try {
		c.set("repository", await c.env.state.getRepo(repoParam.slice(0, -4)));
	} catch (error) {
		if (error instanceof ArtifactsError && error.code === "NOT_FOUND") {
			return c.notFound();
		}
		throw error;
	}
	await next();
};

const requireGitService: MiddlewareHandler<GitAppEnv> = async (c, next) => {
	const service = c.req.query("service");
	if (service === "git-upload-pack") {
		c.set("scope", "read");
	} else if (service === "git-receive-pack") {
		c.set("scope", "write");
	} else {
		return c.text("Unsupported service", 400);
	}
	await next();
};

async function verifyGitToken(
	c: Context<GitAppEnv>,
	value: string
): Promise<boolean> {
	const valueHash = await hashToken(value);
	const token = c
		.get("repository")
		.tokens.find(
			(candidate) =>
				!candidate.revokedAt &&
				constantTimeEqual(candidate.tokenHash, valueHash) &&
				isActive(candidate)
		);
	if (!token) {
		return false;
	}
	c.set("token", token);
	return true;
}

const bearerTokenAuth: MiddlewareHandler<GitAppEnv> = async (c, next) => {
	// Artifacts tokens contain `?expires=...`, which Hono's RFC 6750 bearerAuth rejects.
	const match = c.req.header("Authorization")?.match(/^Bearer\s+(.+)$/i);
	if (!match?.[1] || !(await verifyGitToken(c, match[1]))) {
		throw new HTTPException(401);
	}
	await next();
};

const authenticate: MiddlewareHandler<GitAppEnv> = some(
	bearerTokenAuth,
	basicAuth({
		realm: "Artifacts",
		invalidUserMessage: "Invalid Artifacts token",
		verifyUser: (_username, password, c) =>
			verifyGitToken(c as Context<GitAppEnv>, password),
	})
);

function requireScope(staticScope?: TokenScope): MiddlewareHandler<GitAppEnv> {
	return async (c, next) => {
		const scope = staticScope ?? c.get("scope");
		if (scope === "write" && c.get("token").scope !== "write") {
			return c.text("Artifacts token requires write scope", 403);
		}
		if (scope === "write" && c.get("repository").readOnly) {
			return c.text("Artifacts repository is read-only", 403);
		}
		await next();
	};
}

const gitApp = new Hono<GitAppEnv>();

gitApp.use("/git/:namespace/:repo/*", matchNamespace, loadRepository);

gitApp.get(
	"/git/:namespace/:repo/info/refs",
	requireGitService,
	authenticate,
	requireScope(),
	(c) => c.env.state.gitFetch(c.get("repository"), c.req.raw)
);

gitApp.post(
	"/git/:namespace/:repo/git-upload-pack",
	authenticate,
	requireScope("read"),
	(c) => c.env.state.gitFetch(c.get("repository"), c.req.raw)
);

gitApp.post(
	"/git/:namespace/:repo/git-receive-pack",
	authenticate,
	requireScope("write"),
	(c) => c.env.state.gitReceivePack(c.get("repository"), c.req.raw)
);

const CONTENT_CORS_HEADERS = {
	"access-control-allow-origin": "*",
	"access-control-allow-methods": "GET, HEAD, OPTIONS",
	"access-control-allow-headers":
		"Authorization, If-None-Match, X-Artifacts-Preview",
	"access-control-expose-headers":
		"ETag, Content-Length, Content-Type, Retry-After, X-Artifacts-Truncated",
	"access-control-max-age": "86400",
} as const;

const CONTENT_PRIVATE_IMMUTABLE_CACHE_CONTROL =
	"private, max-age=31536000, immutable";
const CONTENT_RAW_SECURITY_HEADERS = {
	"x-content-type-options": "nosniff",
	"content-security-policy": "default-src 'none'; sandbox",
} as const;
const CONTENT_SHA1_RE = /^[0-9a-f]{40}$/;
const CONTENT_DEFAULT_LOG_LIMIT = 50;
const CONTENT_MAX_REF_LENGTH = 256;
const CONTENT_MAX_PATH_LENGTH = 4096;

function applyContentCorsHeaders(headers: Headers): void {
	for (const [key, value] of Object.entries(CONTENT_CORS_HEADERS)) {
		headers.set(key, value);
	}
	const existingVary = headers.get("vary");
	if (!existingVary) {
		headers.set("vary", "Authorization");
	} else if (
		!existingVary
			.split(",")
			.some((token) => token.trim().toLowerCase() === "authorization")
	) {
		headers.set("vary", `${existingVary}, Authorization`);
	}
	headers.delete("access-control-allow-credentials");
}

function contentOk(
	result: unknown,
	options?: {
		headers?: Record<string, string>;
		resultInfo?: { cursor?: string; per_page: number; count: number };
	}
): Response {
	const headers = new Headers(options?.headers);
	headers.set("content-type", "application/json; charset=utf-8");
	applyContentCorsHeaders(headers);
	const body: Record<string, unknown> = {
		result,
		success: true,
		errors: [],
		messages: [],
	};
	if (options?.resultInfo) {
		body.result_info = options.resultInfo;
	}
	return new Response(JSON.stringify(body), { status: 200, headers });
}

function contentErr(
	status: number,
	code: number,
	message: string,
	extraHeaders?: Record<string, string>
): Response {
	const headers = new Headers(extraHeaders);
	headers.set("content-type", "application/json; charset=utf-8");
	applyContentCorsHeaders(headers);
	return new Response(
		JSON.stringify({
			result: null,
			success: false,
			errors: [{ code, message }],
			messages: [],
		}),
		{ status, headers }
	);
}

function contentErrorFromThrown(error: unknown): Response {
	if (error instanceof ArtifactsError) {
		const status =
			error.code === "NOT_FOUND"
				? 404
				: error.code === "MEMORY_LIMIT"
					? 413
					: error.code === "INVALID_INPUT" || error.code === "INVALID_REPO_NAME"
						? 400
						: 500;
		return contentErr(status, error.numericCode, error.message);
	}
	return contentErr(
		500,
		numericCodes.INTERNAL_ERROR,
		"An internal error occurred."
	);
}

function contentBytes(
	method: string,
	bytes: Uint8Array<ArrayBuffer>,
	type: string,
	extraHeaders?: Record<string, string>
): Response {
	const headers = new Headers(extraHeaders);
	headers.set("content-type", type);
	headers.set("content-length", String(bytes.byteLength));
	applyContentCorsHeaders(headers);
	return new Response(method === "HEAD" ? null : bytes, {
		status: 200,
		headers,
	});
}

async function authenticateContentRepo(
	c: Context<GitAppEnv>
): Promise<
	{ ok: true; repository: Repository } | { ok: false; response: Response }
> {
	const namespaceParam = c.req.param("namespace") ?? "";
	const repoParam = c.req.param("repo") ?? "";
	if (!repoName.test(repoParam)) {
		return {
			ok: false,
			response: contentErr(
				400,
				numericCodes.INVALID_INPUT,
				"Invalid repository name."
			),
		};
	}

	const authHeader = c.req.header("Authorization");
	const bearerMatch = authHeader?.match(/^Bearer\s+(.+)$/i);
	if (!bearerMatch?.[1]) {
		return {
			ok: false,
			response: contentErr(401, 10000, "Bearer token required"),
		};
	}

	if (namespaceParam !== c.env.namespace) {
		return {
			ok: false,
			response: contentErr(404, numericCodes.NOT_FOUND, "Repository not found"),
		};
	}

	let repository: Repository;
	try {
		repository = await c.env.state.getRepo(repoParam);
	} catch (error) {
		if (error instanceof ArtifactsError && error.code === "NOT_FOUND") {
			return {
				ok: false,
				response: contentErr(
					404,
					numericCodes.NOT_FOUND,
					"Repository not found"
				),
			};
		}
		throw error;
	}

	c.set("repository", repository);
	const valid = await verifyGitToken(c, bearerMatch[1]);
	if (!valid) {
		return {
			ok: false,
			response: contentErr(401, 10002, "Invalid or expired token"),
		};
	}

	return { ok: true, repository };
}

function parseOptionalIntQuery(
	raw: string | undefined,
	name: string,
	min: number,
	max: number
): { ok: true; value: number | undefined } | { ok: false; response: Response } {
	if (raw === undefined) {
		return { ok: true, value: undefined };
	}
	if (!/^\d+$/.test(raw)) {
		return {
			ok: false,
			response: contentErr(
				400,
				numericCodes.INVALID_INPUT,
				`${name} must be an integer`
			),
		};
	}
	const parsed = Number(raw);
	if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
		return {
			ok: false,
			response: contentErr(
				400,
				numericCodes.INVALID_INPUT,
				`${name} must be between ${min} and ${max}`
			),
		};
	}
	return { ok: true, value: parsed };
}

const contentApp = new Hono<GitAppEnv>();

contentApp.onError((error) => contentErrorFromThrown(error));

contentApp.use("*", async (c, next) => {
	if (c.req.method === "OPTIONS") {
		const headers = new Headers();
		applyContentCorsHeaders(headers);
		return new Response(null, { status: 204, headers });
	}
	if (c.req.method !== "GET" && c.req.method !== "HEAD") {
		return contentErr(
			405,
			numericCodes.INVALID_INPUT,
			"Method not allowed; content API is read-only",
			{ allow: "GET, HEAD, OPTIONS" }
		);
	}
	await next();
	applyContentCorsHeaders(c.res.headers);
});

contentApp.get("/:namespace/:repo/refs", async (c) => {
	const prefix = c.req.query("prefix");
	if (prefix !== undefined && prefix.length === 0) {
		return contentErr(
			400,
			numericCodes.INVALID_INPUT,
			"prefix must not be empty"
		);
	}
	const limitParsed = parseOptionalIntQuery(
		c.req.query("limit"),
		"limit",
		1,
		100
	);
	if (!limitParsed.ok) {
		return limitParsed.response;
	}
	const cursor = c.req.query("cursor");
	const auth = await authenticateContentRepo(c);
	if (!auth.ok) {
		return auth.response;
	}
	try {
		const effectiveLimit = limitParsed.value ?? 100;
		const result = await c.env.state.backend<ListRefsResult>(auth.repository, {
			action: "listRefs",
			...(prefix === undefined ? {} : { prefix }),
			limit: effectiveLimit,
			...(cursor === undefined ? {} : { cursor }),
		});
		return contentOk(
			{
				head: result.head,
				refs: result.refs.map((ref) => ({
					name: ref.name,
					short_name: ref.shortName,
					kind: ref.kind,
					hash: ref.hash,
					...(ref.peeledHash === undefined
						? {}
						: { peeled_hash: ref.peeledHash }),
				})),
			},
			{
				headers: { "cache-control": "no-cache" },
				resultInfo: {
					...(result.cursor === undefined ? {} : { cursor: result.cursor }),
					per_page: effectiveLimit,
					count: result.refs.length,
				},
			}
		);
	} catch (error) {
		return contentErrorFromThrown(error);
	}
});

contentApp.get("/:namespace/:repo/log", async (c) => {
	const ref = c.req.query("ref");
	if (ref !== undefined && ref.length > CONTENT_MAX_REF_LENGTH) {
		return contentErr(400, numericCodes.INVALID_INPUT, "ref too long");
	}
	const rawLimit = c.req.query("limit");
	let limit: number | undefined;
	if (rawLimit !== undefined) {
		if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1) {
			return contentErr(
				400,
				numericCodes.INVALID_INPUT,
				"limit must be a positive integer"
			);
		}
		limit = Math.min(Number(rawLimit), MAX_LOG_LIMIT);
	}
	const offsetParsed = parseOptionalIntQuery(
		c.req.query("offset"),
		"offset",
		0,
		Number.MAX_SAFE_INTEGER
	);
	if (!offsetParsed.ok) {
		return offsetParsed.response;
	}
	const auth = await authenticateContentRepo(c);
	if (!auth.ok) {
		return auth.response;
	}
	try {
		const effectiveLimit = limit ?? CONTENT_DEFAULT_LOG_LIMIT;
		const commits = await c.env.state.backend<CommitMetadata[]>(
			auth.repository,
			{
				action: "log",
				...(ref === undefined ? {} : { ref }),
				...(limit === undefined ? {} : { limit }),
				...(offsetParsed.value === undefined
					? {}
					: { offset: offsetParsed.value }),
			}
		);
		const isShaRef = ref !== undefined && CONTENT_SHA1_RE.test(ref);
		const lastCommit = commits.at(-1);
		const cacheableLog =
			isShaRef &&
			lastCommit !== undefined &&
			(commits.length === effectiveLimit || lastCommit.parents.length === 0);
		return contentOk(commits, {
			headers: {
				"cache-control": cacheableLog
					? CONTENT_PRIVATE_IMMUTABLE_CACHE_CONTROL
					: "no-cache",
			},
			resultInfo: {
				per_page: effectiveLimit,
				count: commits.length,
			},
		});
	} catch (error) {
		return contentErrorFromThrown(error);
	}
});

contentApp.get("/:namespace/:repo/commit/:hash", async (c) => {
	const hash = c.req.param("hash") ?? "";
	if (!CONTENT_SHA1_RE.test(hash)) {
		return contentErr(
			400,
			numericCodes.INVALID_INPUT,
			"hash must be a 40-character lowercase hex SHA-1"
		);
	}
	const auth = await authenticateContentRepo(c);
	if (!auth.ok) {
		return auth.response;
	}
	try {
		const commit = await c.env.state.backend<CommitMetadata | null>(
			auth.repository,
			{ action: "readCommit", hash }
		);
		if (!commit) {
			return contentErr(404, numericCodes.NOT_FOUND, "Commit not found");
		}
		return contentOk(commit, {
			headers: { "cache-control": CONTENT_PRIVATE_IMMUTABLE_CACHE_CONTROL },
		});
	} catch (error) {
		return contentErrorFromThrown(error);
	}
});

contentApp.get("/:namespace/:repo/tree", async (c) => {
	const ref = c.req.query("ref");
	if (ref !== undefined && ref.length === 0) {
		return contentErr(400, numericCodes.INVALID_INPUT, "ref must not be empty");
	}
	const path = c.req.query("path");
	const rawRecursive = c.req.query("recursive");
	let recursive: boolean | undefined;
	if (rawRecursive !== undefined) {
		if (rawRecursive === "true" || rawRecursive === "1") {
			recursive = true;
		} else if (rawRecursive === "false" || rawRecursive === "0") {
			recursive = false;
		} else {
			return contentErr(
				400,
				numericCodes.INVALID_INPUT,
				"recursive must be true, false, 1, or 0"
			);
		}
	}
	const limitParsed = parseOptionalIntQuery(
		c.req.query("limit"),
		"limit",
		1,
		1000
	);
	if (!limitParsed.ok) {
		return limitParsed.response;
	}
	const maxDepthParsed = parseOptionalIntQuery(
		c.req.query("max_depth"),
		"max_depth",
		1,
		64
	);
	if (!maxDepthParsed.ok) {
		return maxDepthParsed.response;
	}
	const cursor = c.req.query("cursor");
	const auth = await authenticateContentRepo(c);
	if (!auth.ok) {
		return auth.response;
	}
	try {
		const effectiveLimit = limitParsed.value ?? 1000;
		const listing = await c.env.state.backend<TreeListing | null>(
			auth.repository,
			{
				action: "readTreeAtPath",
				...(ref === undefined ? {} : { ref }),
				...(path === undefined ? {} : { path }),
				...(recursive === undefined ? {} : { recursive }),
				limit: effectiveLimit,
				...(maxDepthParsed.value === undefined
					? {}
					: { maxDepth: maxDepthParsed.value }),
				...(cursor === undefined ? {} : { cursor }),
			}
		);
		if (!listing) {
			return contentErr(404, numericCodes.NOT_FOUND, "Tree not found");
		}
		const isCursorPage = cursor !== undefined;
		const isShaRef =
			!isCursorPage && ref !== undefined && CONTENT_SHA1_RE.test(ref);
		const treePageCacheable =
			listing.incomplete !== true &&
			(isCursorPage || isShaRef) &&
			!(
				listing.entries.length === 0 &&
				(listing.truncated || listing.cursor !== undefined)
			) &&
			!(isCursorPage && listing.cursor === cursor);
		const headers: Record<string, string> = {
			"cache-control": treePageCacheable
				? CONTENT_PRIVATE_IMMUTABLE_CACHE_CONTROL
				: "no-cache",
		};
		if (listing.truncated) {
			headers["x-artifacts-truncated"] = "true";
		}
		return contentOk(
			{
				tree_hash: listing.treeHash,
				path: listing.path,
				truncated: listing.truncated,
				...(listing.incomplete === undefined
					? {}
					: { incomplete: listing.incomplete }),
				entries: listing.entries,
			},
			{
				headers,
				resultInfo: {
					...(listing.cursor === undefined ? {} : { cursor: listing.cursor }),
					per_page: effectiveLimit,
					count: listing.entries.length,
				},
			}
		);
	} catch (error) {
		return contentErrorFromThrown(error);
	}
});

contentApp.get("/:namespace/:repo/tree/:hash", async (c) => {
	const hash = c.req.param("hash") ?? "";
	if (!CONTENT_SHA1_RE.test(hash)) {
		return contentErr(
			400,
			numericCodes.INVALID_INPUT,
			"hash must be a 40-character lowercase hex SHA-1"
		);
	}
	const auth = await authenticateContentRepo(c);
	if (!auth.ok) {
		return auth.response;
	}
	try {
		const entries = await c.env.state.backend<TreeEntry[] | null>(
			auth.repository,
			{ action: "readTree", hash }
		);
		if (!entries) {
			return contentErr(404, numericCodes.NOT_FOUND, "Tree not found");
		}
		return contentOk(entries, {
			headers: { "cache-control": CONTENT_PRIVATE_IMMUTABLE_CACHE_CONTROL },
		});
	} catch (error) {
		if (error instanceof ArtifactsError && error.code === "INVALID_INPUT") {
			return contentErr(422, error.numericCode, error.message);
		}
		return contentErrorFromThrown(error);
	}
});

contentApp.get("/:namespace/:repo/blob/:hash", async (c) => {
	const hash = c.req.param("hash") ?? "";
	if (!CONTENT_SHA1_RE.test(hash)) {
		return contentErr(
			400,
			numericCodes.INVALID_INPUT,
			"hash must be a 40-character lowercase hex SHA-1"
		);
	}
	const auth = await authenticateContentRepo(c);
	if (!auth.ok) {
		return auth.response;
	}
	try {
		const blob = await c.env.state.backend<BackendBlob | null>(
			auth.repository,
			{ action: "readBlob", hash }
		);
		if (!blob) {
			return contentErr(404, numericCodes.NOT_FOUND, "Blob not found");
		}
		return contentBytes(
			c.req.method,
			decodeBase64(blob.data),
			"application/octet-stream",
			{ "cache-control": CONTENT_PRIVATE_IMMUTABLE_CACHE_CONTROL }
		);
	} catch (error) {
		return contentErrorFromThrown(error);
	}
});

contentApp.get("/:namespace/:repo/file", async (c) => {
	const ref = c.req.query("ref") ?? "";
	const rawPath = c.req.query("path") ?? "";
	if (!ref || ref.length > CONTENT_MAX_REF_LENGTH) {
		return contentErr(
			400,
			numericCodes.INVALID_INPUT,
			"ref query parameter required"
		);
	}
	if (!rawPath || rawPath.length > CONTENT_MAX_PATH_LENGTH) {
		return contentErr(
			400,
			numericCodes.INVALID_INPUT,
			"path query parameter required"
		);
	}
	const auth = await authenticateContentRepo(c);
	if (!auth.ok) {
		return auth.response;
	}
	const normalized = normalizePath(rawPath);
	if (normalized === null) {
		return contentErr(404, numericCodes.NOT_FOUND, "File not found");
	}
	try {
		const file = await c.env.state.backend<BackendBlob | null>(
			auth.repository,
			{ action: "file", ref, path: normalized }
		);
		if (!file) {
			return contentErr(404, numericCodes.NOT_FOUND, "File not found");
		}
		const isShaRef = CONTENT_SHA1_RE.test(ref);
		return contentBytes(
			c.req.method,
			decodeBase64(file.data),
			"application/octet-stream",
			{
				"cache-control": isShaRef
					? CONTENT_PRIVATE_IMMUTABLE_CACHE_CONTROL
					: "no-cache",
			}
		);
	} catch (error) {
		return contentErrorFromThrown(error);
	}
});

contentApp.get("/:namespace/:repo/raw/:ref/:path{.+}", async (c) => {
	const ref = c.req.param("ref") ?? "";
	const rawPath = c.req.param("path") ?? "";
	if (
		!ref ||
		ref.length > CONTENT_MAX_REF_LENGTH ||
		ref.includes("..") ||
		ref.includes("@{")
	) {
		return contentErr(400, numericCodes.INVALID_INPUT, "invalid ref parameter");
	}
	if (
		!rawPath ||
		rawPath.length > CONTENT_MAX_PATH_LENGTH ||
		rawPath
			.split("/")
			.some((segment) => segment === "" || segment === "." || segment === "..")
	) {
		return contentErr(
			400,
			numericCodes.INVALID_INPUT,
			"invalid path parameter"
		);
	}
	const auth = await authenticateContentRepo(c);
	if (!auth.ok) {
		return auth.response;
	}
	try {
		const file = await c.env.state.backend<BackendBlob | null>(
			auth.repository,
			{ action: "file", ref, path: rawPath }
		);
		if (!file) {
			return contentErr(404, numericCodes.NOT_FOUND, "File not found");
		}
		const bytes = decodeBase64(file.data);
		const isShaRef = CONTENT_SHA1_RE.test(ref);
		return contentBytes(c.req.method, bytes, contentType(rawPath, bytes), {
			...CONTENT_RAW_SECURITY_HEADERS,
			"cache-control": isShaRef
				? CONTENT_PRIVATE_IMMUTABLE_CACHE_CONTROL
				: "no-cache",
		});
	} catch (error) {
		return contentErrorFromThrown(error);
	}
});

contentApp.all("*", () => contentErr(404, numericCodes.NOT_FOUND, "Not found"));

gitApp.route("/content", contentApp);

function applyBackendState(repository: Repository, state: BackendState): void {
	repository.defaultBranch = state.defaultBranch;
}

function makeRepo(
	name: string,
	namespace: string,
	origin: string,
	options: RepositoryOptions
): Repository {
	const time = new Date().toISOString();
	return {
		id: randomBase36(16),
		name,
		namespace,
		description: options.description,
		readOnly: Boolean(options.readOnly),
		defaultBranch: options.setDefaultBranch ?? "main",
		remote: `${origin}/git/${namespace}/${name}.git`,
		createdAt: time,
		updatedAt: time,
		lastPushAt: undefined,
		tokens: [],
	};
}

function liveRepositories(repositories: RepositoryMap): Repository[] {
	return Object.values(repositories).filter(
		(repository) => !repository.deleting
	);
}

function sortRepositories(
	repositories: Repository[],
	sort: NonNullable<ExplorerRepositoryListOptions["sort"]>,
	direction: NonNullable<ExplorerRepositoryListOptions["direction"]>
): Repository[] {
	const key = (repository: Repository): string | undefined => {
		switch (sort) {
			case "name":
				return repository.name.toLowerCase();
			case "updated_at":
				return repository.updatedAt;
			case "last_push_at":
				return repository.lastPushAt;
			case "created_at":
				return repository.createdAt;
		}
	};
	const sign = direction === "asc" ? 1 : -1;
	return repositories.toSorted((left, right) => {
		const leftKey = key(left);
		const rightKey = key(right);
		// Repositories never pushed to sort last in either direction.
		if (leftKey === undefined || rightKey === undefined) {
			return leftKey === rightKey ? 0 : leftKey === undefined ? 1 : -1;
		}
		return (
			sign * leftKey.localeCompare(rightKey) ||
			left.name.localeCompare(right.name)
		);
	});
}

/**
 * Active tokens come first so retained history cannot push a token that
 * still authenticates off a page. Each group is newest first.
 */
function tokenInfos(repository: Repository): TokenInfo[] {
	const newestFirst = repository.tokens.toReversed();
	return [
		...newestFirst.filter((token) => tokenState(token) === "active"),
		...newestFirst.filter((token) => tokenState(token) !== "active"),
	].map((token) => ({
		id: token.id,
		scope: token.scope,
		createdAt: token.createdAt,
		expiresAt: token.expiresAt,
		state: tokenState(token),
	}));
}

function repoMetadata(repository: Repository): RepositoryMetadata {
	return {
		id: repository.id,
		name: repository.name,
		remote: repository.remote,
		defaultBranch: repository.defaultBranch,
		description: repository.description ?? null,
		source:
			repository.source === undefined
				? null
				: repository.source.type === "fork"
					? `artifacts:${repository.namespace}/${repository.source.repository}`
					: `git:${repository.source.url}`,
		readOnly: repository.readOnly,
		createdAt: repository.createdAt,
		updatedAt: repository.updatedAt,
		lastPushAt: repository.lastPushAt ?? null,
	};
}

function createRepoResult(
	repository: Repository,
	token: CreatedToken
): CreateRepositoryResult {
	return {
		id: repository.id,
		name: repository.name,
		description: repository.description ?? null,
		defaultBranch: repository.defaultBranch,
		remote: repository.remote,
		token: token.plaintext,
	};
}

function tokenResult(token: CreatedToken): CreateTokenResult {
	return {
		id: token.record.id,
		plaintext: token.plaintext,
		scope: token.record.scope,
		expiresAt: token.record.expiresAt,
	};
}

function getRepo(
	repositories: RepositoryMap,
	name: string,
	expectedId?: string
): Repository {
	const key = name.toLowerCase();
	if (!Object.hasOwn(repositories, key)) {
		throw new ArtifactsError("NOT_FOUND", `Repository not found: ${name}.`);
	}
	const repository = repositories[key];
	if (
		repository.deleting ||
		(expectedId !== undefined && repository.id !== expectedId)
	) {
		throw new ArtifactsError("NOT_FOUND", `Repository not found: ${name}.`);
	}
	return repository;
}

function hasRepository(repositories: RepositoryMap, name: string): boolean {
	return Object.hasOwn(repositories, name.toLowerCase());
}

function parseImportRequest(options: ImportRepositoryOptions): {
	source: ImportRepositoryOptions["source"];
	target: ImportRepositoryOptions["target"];
	sourceUrl: URL;
} {
	if (!options || typeof options !== "object") {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Artifacts import options are required"
		);
	}
	const { source, target } = options;
	validateName(target?.name);
	let sourceUrl: URL;
	try {
		sourceUrl = new URL(source?.url);
	} catch {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Invalid source.url: must be a valid URL."
		);
	}
	if (sourceUrl.protocol !== "https:") {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Invalid source.url: must be an HTTPS URL."
		);
	}
	if (
		source.depth !== undefined &&
		(!Number.isSafeInteger(source.depth) || source.depth < 1)
	) {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Invalid source.depth: must be a positive integer."
		);
	}
	return { source, target, sourceUrl };
}

function validateName(name: unknown): asserts name is string {
	if (typeof name !== "string" || !repoName.test(name)) {
		throw new ArtifactsError("INVALID_REPO_NAME", "Invalid repo name.");
	}
}

function validateRepositoryOptions(
	options: RepositoryOptions | ForkOptions
): void {
	if (!options || typeof options !== "object") {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Artifacts repository options must be an object"
		);
	}
	if (
		options.description !== undefined &&
		typeof options.description !== "string"
	) {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Artifacts repository description must be a string"
		);
	}
	if (options.readOnly !== undefined && typeof options.readOnly !== "boolean") {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Artifacts repository readOnly must be a boolean"
		);
	}
	if ("setDefaultBranch" in options && options.setDefaultBranch !== undefined) {
		validateBranch(options.setDefaultBranch);
	}
	if (
		"defaultBranchOnly" in options &&
		options.defaultBranchOnly !== undefined &&
		typeof options.defaultBranchOnly !== "boolean"
	) {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Artifacts defaultBranchOnly must be a boolean"
		);
	}
}

function validateBranch(branch: unknown): asserts branch is string {
	if (
		typeof branch !== "string" ||
		branch.length < 1 ||
		branch.length > 256 ||
		branch.startsWith("-") ||
		branch.startsWith(".") ||
		branch.endsWith("/") ||
		branch.endsWith(".") ||
		branch.endsWith(".lock") ||
		branch === "@" ||
		branch.includes("..") ||
		branch.includes("//") ||
		branch.includes("@{") ||
		branch.split("/").some((segment) => segment.startsWith(".")) ||
		[...branch].some((character) => character.charCodeAt(0) <= 32) ||
		/[~^:?*[\\]/.test(branch)
	) {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Artifacts default branch is invalid"
		);
	}
}

function validateLogOptions(
	options: unknown
): asserts options is RepositoryLogOptions {
	if (!options || typeof options !== "object") {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Artifacts log options must be an object"
		);
	}
	const { ref, limit, offset } = options as RepositoryLogOptions;
	if (ref !== undefined && typeof ref !== "string") {
		throw new ArtifactsError("INVALID_INPUT", "Invalid ref: must be a string.");
	}
	if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Invalid limit: must be a positive integer."
		);
	}
	if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Invalid offset: must be a non-negative integer."
		);
	}
}

function validateTreeLookup(options: unknown): TreeLookup {
	if (options === undefined) {
		return {};
	}
	if (!options || typeof options !== "object" || Array.isArray(options)) {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Artifacts readTree options must be an object."
		);
	}
	const { ref, path, recursive, limit, maxDepth, cursor } =
		options as TreeLookup;
	if (ref !== undefined && (typeof ref !== "string" || ref.length === 0)) {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Invalid ref: must be a non-empty string."
		);
	}
	if (path !== undefined && typeof path !== "string") {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Invalid path: must be a string."
		);
	}
	if (recursive !== undefined && typeof recursive !== "boolean") {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Invalid recursive: must be a boolean."
		);
	}
	if (
		limit !== undefined &&
		(typeof limit !== "number" ||
			!Number.isSafeInteger(limit) ||
			limit < 1 ||
			limit > 1000)
	) {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Invalid limit: must be an integer between 1 and 1000."
		);
	}
	if (
		maxDepth !== undefined &&
		(typeof maxDepth !== "number" ||
			!Number.isSafeInteger(maxDepth) ||
			maxDepth < 1 ||
			maxDepth > 64)
	) {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Invalid maxDepth: must be an integer between 1 and 64."
		);
	}
	if (
		cursor !== undefined &&
		(typeof cursor !== "string" || cursor.length === 0 || cursor.length > 8192)
	) {
		throw new ArtifactsError("INVALID_INPUT", "Invalid cursor.");
	}
	return { ref, path, recursive, limit, maxDepth, cursor };
}

function validateListRefsOptions(
	options: unknown
): asserts options is ListRefsOptions {
	if (!options || typeof options !== "object" || Array.isArray(options)) {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Artifacts listRefs options must be an object."
		);
	}
	const { prefix, limit, cursor } = options as ListRefsOptions;
	if (prefix !== undefined && typeof prefix !== "string") {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Invalid prefix: must be a string."
		);
	}
	if (
		limit !== undefined &&
		(typeof limit !== "number" ||
			!Number.isSafeInteger(limit) ||
			limit < 1 ||
			limit > 100)
	) {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Invalid limit: must be an integer between 1 and 100."
		);
	}
	if (
		cursor !== undefined &&
		(typeof cursor !== "string" || cursor.length === 0 || cursor.length > 16384)
	) {
		throw new ArtifactsError("INVALID_INPUT", "Invalid cursor.");
	}
}

async function createToken(
	repository: Repository,
	scope: TokenScope = "write",
	ttl = 86_400
): Promise<CreatedToken> {
	if (scope !== "read" && scope !== "write") {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Artifacts token scope must be read or write"
		);
	}
	if (!Number.isInteger(ttl) || ttl < 60 || ttl > 31_536_000) {
		throw new ArtifactsError(
			"INVALID_TTL",
			`Invalid TTL ${ttl}: must be between 60 and 31536000 seconds.`
		);
	}
	const createdAt = new Date();
	const expiresAt = new Date(createdAt.getTime() + ttl * 1000);
	const plaintext = `art_v2_x_${randomHex(20)}?expires=${Math.floor(expiresAt.getTime() / 1000)}`;
	const record = {
		id: randomBase36(16),
		tokenHash: await hashToken(plaintext),
		scope,
		createdAt: createdAt.toISOString(),
		expiresAt: expiresAt.toISOString(),
	};
	repository.tokens.push(record);
	return { record, plaintext };
}

function isActive(token: Pick<RepositoryToken, "expiresAt">): boolean {
	return Date.parse(token.expiresAt) > Date.now();
}

function tokenState(
	token: Pick<RepositoryToken, "expiresAt" | "revokedAt">
): TokenInfo["state"] {
	if (token.revokedAt) {
		return "revoked";
	}
	return isActive(token) ? "active" : "expired";
}

// listTokens() reports revoked and expired tokens, so keep a bounded history
// of them rather than letting a long-lived repository grow without limit.
const MAX_INACTIVE_TOKENS = 100;

function retainTokens(tokens: RepositoryToken[]): RepositoryToken[] {
	let inactive = tokens.filter(
		(token) => tokenState(token) !== "active"
	).length;
	return tokens.filter((token) => {
		if (tokenState(token) === "active" || inactive <= MAX_INACTIVE_TOKENS) {
			return true;
		}
		inactive--;
		return false;
	});
}

function randomHex(bytes: number): string {
	return [...crypto.getRandomValues(new Uint8Array(bytes))]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

async function hashToken(value: string): Promise<string> {
	const secret = value.split("?", 1)[0] ?? "";
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(secret)
	);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

function constantTimeEqual(left: string, right: string): boolean {
	if (left.length !== right.length) {
		return false;
	}
	let difference = 0;
	for (let index = 0; index < left.length; index++) {
		difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
	}
	return difference === 0;
}

function randomBase36(length: number): string {
	const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
	return [...crypto.getRandomValues(new Uint8Array(length))]
		.map((byte) => alphabet[byte % alphabet.length])
		.join("");
}

function isTokenId(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-z]{16}$/.test(value);
}

function isArtifactToken(value: unknown): value is string {
	return (
		typeof value === "string" &&
		/^art_v(?:1_[0-9a-f]{40}|2_[xeuf]_[0-9a-f]{40})(?:\?expires=\d+)?$/.test(
			value
		)
	);
}

function validateHash(hash: unknown): asserts hash is string {
	if (!hash) {
		throw new ArtifactsError("INVALID_INPUT", "Invalid hash: hash required.");
	}
	if (typeof hash !== "string" || !/^[0-9a-f]{40}$/.test(hash)) {
		throw new ArtifactsError(
			"INVALID_INPUT",
			"Invalid hash: expected a 40-character SHA-1 hex hash."
		);
	}
}

function normalizePath(path: string): string | null {
	const segments = path
		.split("/")
		.filter((segment) => segment !== "" && segment !== ".");
	if (segments.includes("..") || segments.length === 0) {
		return null;
	}
	return segments.join("/");
}

function contentType(path: string, bytes: Uint8Array): string {
	const extension = path.toLowerCase().match(/\.[^./]+$/)?.[0];
	const known: Record<string, string> = {
		".png": "image/png",
		".jpg": "image/jpeg",
		".jpeg": "image/jpeg",
		".gif": "image/gif",
		".webp": "image/webp",
		".ico": "image/x-icon",
		".pdf": "application/pdf",
	};
	if (extension && known[extension]) {
		return known[extension];
	}
	const sample = bytes.subarray(0, 8192);
	if (sample.includes(0)) {
		return "application/octet-stream";
	}
	try {
		// A sample may stop midway through a valid multibyte character.
		new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(sample, {
			stream: sample.length < bytes.length,
		});
		return "text/plain;charset=utf-8";
	} catch {
		return "application/octet-stream";
	}
}

/** workerd implements `Uint8Array.fromBase64()`; TypeScript's lib doesn't declare it yet. */
const Base64Bytes = Uint8Array as unknown as {
	fromBase64(value: string): Uint8Array<ArrayBuffer>;
};

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
	// Native decoding takes milliseconds for a 32 MiB file, where mapping each
	// `atob()` character takes seconds.
	return Base64Bytes.fromBase64(value);
}

function encodeCursor(offset: number): string {
	return btoa(JSON.stringify({ offset }));
}

function decodeCursor(cursor: string | undefined): number {
	if (cursor === undefined) {
		return 0;
	}
	try {
		const value = JSON.parse(atob(cursor)) as { offset?: unknown };
		return typeof value.offset === "number" &&
			Number.isInteger(value.offset) &&
			value.offset >= 0
			? value.offset
			: 0;
	} catch {
		return 0;
	}
}

async function outcome<T>(action: () => Promise<T>): Promise<Outcome<T>> {
	try {
		return { ok: true, value: await action() };
	} catch (error) {
		const failure = isArtifactsError(error)
			? error
			: new ArtifactsError("INTERNAL_ERROR", "An internal error occurred.");
		return {
			ok: false,
			error: {
				code: failure.code,
				numericCode: failure.numericCode,
				message: failure.message,
			},
		};
	}
}

/** Forward an outcome from the namespace object, including a failed call to it. */
async function forward<T>(
	call: () => Promise<Outcome<T>>
): Promise<Outcome<T>> {
	try {
		return await call();
	} catch {
		return outcome(() => {
			throw new ArtifactsError("INTERNAL_ERROR", "An internal error occurred.");
		});
	}
}

function isArtifactsError(error: unknown): error is ArtifactsError {
	return (
		error instanceof Error &&
		error.name === "ArtifactsError" &&
		"code" in error &&
		typeof error.code === "string" &&
		"numericCode" in error &&
		typeof error.numericCode === "number"
	);
}

function classifyImportError(message: string): ArtifactsError {
	const normalized = message.toLowerCase();
	if (
		normalized.includes("authentication failed") ||
		normalized.includes("could not read username") ||
		normalized.includes("http 401")
	) {
		return new ArtifactsError(
			"REMOTE_AUTH_REQUIRED",
			"Authentication is required to access the remote repository."
		);
	}
	if (
		normalized.includes("remote branch") &&
		normalized.includes("not found")
	) {
		return new ArtifactsError("NOT_FOUND", "Remote branch not found.");
	}
	if (
		normalized.includes("not found") ||
		normalized.includes("repository not found")
	) {
		return new ArtifactsError("NOT_FOUND", "Remote repository not found.");
	}
	if (normalized.includes("does not appear to be a git repository")) {
		return new ArtifactsError(
			"INVALID_URL",
			"The URL does not point to a git repository."
		);
	}
	return new ArtifactsError(
		"UPSTREAM_UNAVAILABLE",
		"The upstream service is unavailable. Please retry."
	);
}
