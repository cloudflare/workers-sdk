import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
	chmod,
	mkdir,
	readdir,
	readFile,
	rename,
	stat,
	writeFile,
} from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { removeDir } from "@cloudflare/workers-utils/fs-helpers";
import { ArtifactsController, LogLevel, Miniflare } from "miniflare";
import { test, vi } from "vitest";
import {
	GitClient,
	gitEnvironment,
	MAX_BLOB_BYTES,
	withRepositoryCreationLock,
} from "../../../src/plugins/artifacts/git-client";
import {
	limitGitUpload,
	startGitSidecar,
	type GitSidecar,
} from "../../../src/plugins/artifacts/git-sidecar";
import { repositoryPath } from "../../../src/plugins/artifacts/storage";
import {
	singleModuleManifest,
	TestLog,
	useDispose,
	useTmp,
} from "../../test-shared";
import type { MiniflareOptions, RemoteProxyConnectionString } from "miniflare";

// Native Git subprocesses can slow down considerably while sharing a Windows
// runner with Wrangler. Keep the extra budget local to these integration tests.
if (process.platform === "win32") {
	vi.setConfig({ testTimeout: 60_000 });
}

const exec = promisify(execFile);
const SCRIPT = `
export default {
  async fetch(request, env) {
    const { method, name, args = [], sizeOnly } = await request.json();
    try {
      const target = name === undefined ? env.REPOS : await env.REPOS.get(name);
      if (method === "keys") return Response.json(Object.keys(target));
      const result = await target[method](...args);
      if (result instanceof Blob && sizeOnly) {
        return Response.json({ size: result.size });
      }
      if (result instanceof Blob) {
        return Response.json({ bytes: [...new Uint8Array(await result.arrayBuffer())], type: result.type });
      }
      return Response.json(result);
    } catch (error) {
      return Response.json({ error: error.message, name: error.name, code: error.code, numericCode: error.numericCode }, { status: 400 });
    }
  }
};
`;

function options(
	namespace = "test",
	binding = "REPOS",
	remote: boolean | null = false
): MiniflareOptions {
	return {
		cf: false,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2026-09-03",
					env: {
						[binding]: {
							type: "artifacts",
							namespace,
							...(remote === null ? {} : { dev: { remote } }),
						},
					},
					manifest: singleModuleManifest(SCRIPT),
				},
			},
		],
	};
}

function rpcRequest(
	mf: Miniflare,
	method: string,
	args: unknown[] = [],
	name?: string,
	sizeOnly = false
): Promise<Response> {
	return mf.dispatchFetch("http://localhost", {
		method: "POST",
		body: JSON.stringify({ method, args, name, sizeOnly }),
	});
}

/** Reads a Blob through the binding and returns only its size. */
async function rpcBlobSize(
	mf: Miniflare,
	method: string,
	args: unknown[],
	name: string
): Promise<number> {
	const response = await rpcRequest(mf, method, args, name, true);
	const result = (await response.json()) as { size: number; error?: string };
	if (!response.ok) {
		throw new Error(result.error);
	}
	return result.size;
}

async function rpc(
	mf: Miniflare,
	method: string,
	args: unknown[] = [],
	name?: string
) {
	const response = await rpcRequest(mf, method, args, name);
	const result = (await response.json()) as any;
	if (!response.ok) {
		throw new Error(result.error);
	}
	return result;
}

async function rpcFailure(
	mf: Miniflare,
	method: string,
	args: unknown[] = [],
	name?: string
) {
	const response = await rpcRequest(mf, method, args, name);
	return {
		status: response.status,
		...((await response.json()) as {
			error: string;
			name: string;
			code: string;
			numericCode: number;
		}),
	};
}

function git(args: string[], cwd?: string, extraEnv: NodeJS.ProcessEnv = {}) {
	return exec("git", args, {
		cwd,
		env: {
			...gitEnvironment(),
			...extraEnv,
			GIT_AUTHOR_NAME: "Miniflare",
			GIT_AUTHOR_EMAIL: "miniflare@example.com",
			GIT_COMMITTER_NAME: "Miniflare",
			GIT_COMMITTER_EMAIL: "miniflare@example.com",
		},
	});
}

async function pushFixture(mf: Miniflare, directory: string) {
	const created = await rpc(mf, "create", ["Repo"]);
	await git(["init", "--initial-branch=main", directory]);
	await writeFile(path.join(directory, "hello.txt"), "hello artifacts\n");
	await writeFile(
		path.join(directory, "bytes.bin"),
		new Uint8Array([0, 255, 128, 1])
	);
	await writeFile(
		path.join(directory, "payload.dat"),
		new Uint8Array([255, 254, 128])
	);
	await git(["add", "."], directory);
	await git(["commit", "-m", "fixture"], directory);
	await git(
		[
			"-c",
			`http.extraHeader=Authorization: Bearer ${created.token}`,
			"push",
			created.remote,
			"main",
		],
		directory
	);
	return created;
}

async function createSidecarRepository(
	sidecar: GitSidecar,
	generation: string
): Promise<void> {
	const response = await fetch(
		`http://${sidecar.address}/__local_artifacts__`,
		{
			method: "POST",
			headers: {
				"X-Local-Artifacts-Backend": sidecar.secret,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				action: "create",
				namespace: "test",
				name: "repo",
				generation,
			}),
		}
	);
	if (!response.ok) {
		throw new Error(`Sidecar create failed: ${await response.text()}`);
	}
	await response.body?.cancel();
}

test("artifacts: sidecar parses admin actions before modifying repositories", async ({
	expect,
}) => {
	const sidecar = await startGitSidecar(path.join(await useTmp(), "repos"));
	const admin = (body: unknown) =>
		fetch(`http://${sidecar.address}/__local_artifacts__`, {
			method: "POST",
			headers: { "X-Local-Artifacts-Backend": sidecar.secret },
			body: JSON.stringify(body),
		});
	const common = { namespace: "test", name: "repo" };
	try {
		for (const body of [
			{ ...common, action: "unknown" },
			{ ...common, action: "create" },
			{ ...common, action: "create", generation: "gen", namespace: "../bad" },
			{ ...common, action: "fork", generation: "gen", sourceName: 42 },
			{ ...common, action: "import", generation: "gen", sourceUrl: 42 },
			{ ...common, action: "delete", generation: null },
			{ ...common, action: "abortPush", generation: "gen", requestId: "bad" },
			{ ...common, action: "readBlob", hash: null },
			{ ...common, action: "file", ref: "main", path: [] },
		]) {
			const response = await admin(body);
			expect(response.status, JSON.stringify(body)).toBe(500);
			await response.body?.cancel();
		}
		const created = await admin({
			...common,
			action: "create",
			generation: "gen",
		});
		expect(created.status).toBe(200);
		await created.body?.cancel();
		const refs = await admin({ ...common, action: "refs", generation: "gen" });
		expect(refs.status).toBe(200);
		expect(await refs.json()).toMatchObject({ refs: {} });
	} finally {
		await sidecar.close();
	}
});

test("artifacts: real RPC exposes current methods, not metadata or legacy methods", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	await rpc(mf, "create", ["Repo"]);
	const keys = await rpc(mf, "keys", [], "Repo");
	expect(keys).toContain("readFile");
	expect(keys).toContain("readTree");
	expect(keys).toContain("listRefs");
	expect(keys).not.toContain("readTreeAtPath");
	expect(keys).not.toContain("id");
	expect(keys).not.toContain("name");
	expect(keys).not.toContain("file");
	expect(keys).not.toContain("raw");
	expect(
		await rpc(mf, "readFile", [{ ref: "HEAD", path: "missing" }], "Repo")
	).toBeNull();
});

test("artifacts: interrupted deletion leaves a replaceable orphaned generation", async ({
	expect,
}) => {
	const root = await useTmp();
	const sidecar = await startGitSidecar(root);
	try {
		await createSidecarRepository(sidecar, "original");
		const client = new GitClient(repositoryPath(root, "test", "repo"));
		expect(await client.generation()).toBe("original");
		// The namespace has committed the deletion, but the process exited
		// before the native repository could be removed.
		await createSidecarRepository(sidecar, "replacement");
		expect(await client.generation()).toBe("replacement");
	} finally {
		await sidecar.close();
	}
});

test("artifacts: restart finishes cleanup after an interrupted Git deletion", async ({
	expect,
}) => {
	const root = await useTmp();
	const active = repositoryPath(root, "test", "repo");
	const retired = `${active}.deleting-${"a".repeat(32)}`;
	const first = await startGitSidecar(root);
	try {
		await createSidecarRepository(first, "original");
		// Simulate termination after metadata removal and the atomic rename,
		// but before the retired directory's contents have been removed.
		await rename(active, retired);
	} finally {
		await first.close();
	}
	const restarted = await startGitSidecar(root);
	try {
		await expect(stat(retired)).rejects.toMatchObject({ code: "ENOENT" });
		await expect(stat(active)).rejects.toMatchObject({ code: "ENOENT" });
	} finally {
		await restarted.close();
	}
});

test("artifacts: stale sidecar reads cannot observe a replacement generation", async ({
	expect,
}) => {
	const workspace = await useTmp();
	const root = path.join(workspace, "repos");
	const sidecar = await startGitSidecar(root);
	try {
		await createSidecarRepository(sidecar, "original");
		const source = path.join(workspace, "source");
		await git(["init", "--initial-branch=main", source]);
		await writeFile(
			path.join(source, "secret.txt"),
			"replacement private contents\n"
		);
		await git(["add", "secret.txt"], source);
		await git(["commit", "-m", "replacement"], source);
		const admin = (action: Record<string, unknown>) =>
			fetch(`http://${sidecar.address}/__local_artifacts__`, {
				method: "POST",
				headers: { "X-Local-Artifacts-Backend": sidecar.secret },
				body: JSON.stringify({ namespace: "test", name: "repo", ...action }),
			});
		const deleted = await admin({ action: "delete", generation: "original" });
		expect(deleted.status).toBe(200);
		await deleted.body?.cancel();
		await createSidecarRepository(sidecar, "replacement");
		await git(["push", repositoryPath(root, "test", "repo"), "main"], source);

		// Simulate an old handle's read reaching the sidecar after
		// delete/recreate. Its generation must be checked under the lock.
		const oldRead = await admin({
			action: "file",
			generation: "original",
			ref: "main",
			path: "secret.txt",
		});
		expect(oldRead.status).not.toBe(200);
		expect(await oldRead.text()).not.toContain("replacement private contents");
		for (const action of [
			{ action: "refs" },
			{ action: "readBlob", hash: "HEAD" },
			{ action: "readTree", hash: "HEAD" },
			{ action: "readCommit", hash: "HEAD" },
			{ action: "log", ref: "main" },
		]) {
			const stale = await admin({ ...action, generation: "original" });
			expect(stale.status).not.toBe(200);
			await stale.body?.cancel();
			const unpinned = await admin(action);
			expect(unpinned.status).toBe(500);
			await unpinned.body?.cancel();
		}
		const currentRead = await admin({
			action: "file",
			generation: "replacement",
			ref: "main",
			path: "secret.txt",
		});
		expect(currentRead.status).toBe(200);
		const currentBlob = (await currentRead.json()) as { data: string };
		expect(Buffer.from(currentBlob.data, "base64").toString()).toBe(
			"replacement private contents\n"
		);
	} finally {
		await sidecar.close();
	}
});

test("artifacts: local storage conflicts expose safe recovery guidance", async ({
	expect,
}) => {
	const persistence = await useTmp();
	const mf = new Miniflare({
		...options(),
		resourcePersistencePath: persistence,
	});
	useDispose(mf);
	await mf.ready;
	const namespaceId = createHash("sha256")
		.update("test")
		.digest("hex")
		.slice(0, 32);
	const root = path.join(persistence, "artifacts", namespaceId, "git");
	const locked = repositoryPath(root, "test", "locked");
	await withRepositoryCreationLock(locked, async () => {
		const created = await rpcFailure(mf, "create", ["locked"]);
		expect(created.code).toBe("INTERNAL_ERROR");
		expect(created.error).toContain("Another local process is creating");
		expect(created.error).toContain(".artifacts-create-");
		const imported = await rpcFailure(mf, "import", [
			{
				source: { url: "https://example.invalid/repo.git" },
				target: { name: "locked" },
			},
		]);
		expect(imported.code).toBe("INTERNAL_ERROR");
		expect(imported.error).toContain("Another local process is creating");
	});
	const foreign = repositoryPath(root, "test", "foreign");
	await mkdir(foreign, { recursive: true });
	const created = await rpcFailure(mf, "create", ["foreign"]);
	expect(created.code).toBe("INTERNAL_ERROR");
	expect(created.error).toContain(
		'Repository "foreign" already exists on disk'
	);
});

test("artifacts: relative and absolute storage paths share one sidecar", async ({
	expect,
}) => {
	const controller = new ArtifactsController();
	const absolute = path.join(await useTmp(), "repos");
	const relative = path.relative(process.cwd(), absolute);
	try {
		controller.beginUpdate();
		const first = await controller.get(relative);
		const same = await controller.get(absolute);
		expect(same).toBe(first);
		await controller.commitUpdate();
		controller.beginUpdate();
		expect(await controller.get(absolute)).toBe(first);
		await controller.commitUpdate();
	} finally {
		await controller.dispose();
	}
});

test("artifacts: config update closes retired sidecars but abort preserves active ones", async ({
	expect,
}) => {
	const directory = await useTmp();
	const controller = new ArtifactsController();
	const reachable = (address: string) => fetch(`http://${address}/`);
	try {
		controller.beginUpdate();
		const first = await controller.get(path.join(directory, "first"));
		await controller.commitUpdate();
		controller.beginUpdate();
		const candidate = await controller.get(path.join(directory, "candidate"));
		await controller.abortUpdate();
		expect((await reachable(first.sidecar.address)).status).toBe(403);
		await expect(reachable(candidate.sidecar.address)).rejects.toThrow();
		controller.beginUpdate();
		const next = await controller.get(path.join(directory, "next"));
		await controller.commitUpdate();
		await expect(reachable(first.sidecar.address)).rejects.toThrow();
		expect((await reachable(next.sidecar.address)).status).toBe(403);
	} finally {
		await controller.dispose();
	}
});

test.skipIf(process.platform === "win32")(
	"artifacts: disposing a sidecar stops a stalled Git import",
	async ({ expect }) => {
		const root = await useTmp();
		const { stdout: gitPath } = await exec("which", ["git"]);
		const wrapper = path.join(root, "git");
		const marker = path.join(root, "clone-started");
		await writeFile(
			wrapper,
			`#!/bin/sh
case " $* " in
  *" clone "*)
    printf started > '${marker}'
    exec sleep 120 ;;
esac
exec '${gitPath.trim().replaceAll("'", "'\\''")}' "$@"
`
		);
		await chmod(wrapper, 0o755);
		const previousPath = process.env.PATH;
		process.env.PATH = `${root}:${previousPath}`;
		const controller = new ArtifactsController();
		try {
			controller.beginUpdate();
			const { sidecar } = await controller.get(path.join(root, "repos"));
			await controller.commitUpdate();
			const pending = fetch(`http://${sidecar.address}/__local_artifacts__`, {
				method: "POST",
				headers: { "X-Local-Artifacts-Backend": sidecar.secret },
				body: JSON.stringify({
					action: "import",
					namespace: "test",
					name: "stalled",
					generation: "stalled-generation",
					sourceUrl: "https://example.invalid/source.git",
				}),
				signal: AbortSignal.timeout(10_000),
			}).catch(() => undefined);
			let started = false;
			for (let attempt = 0; attempt < 50; attempt++) {
				started = await stat(marker).then(
					() => true,
					() => false
				);
				if (started) {
					break;
				}
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			expect(started).toBe(true);
			await expect(controller.dispose()).resolves.toBeUndefined();
			await pending;
		} finally {
			process.env.PATH = previousPath;
			await controller.dispose();
		}
	},
	12_000
);

test("artifacts: the Git port is held from the moment it is chosen and forwarded to workerd", async ({
	expect,
}) => {
	// Stands in for workerd's Git socket: echoes what it receives.
	const runtime = net.createServer((socket) => socket.pipe(socket));
	runtime.listen(0, "127.0.0.1");
	await once(runtime, "listening");
	const runtimePort = (runtime.address() as net.AddressInfo).port;
	const controller = new ArtifactsController();
	try {
		controller.beginUpdate();
		const backend = await controller.get(path.join(await useTmp(), "repos"), {
			socketName: "git",
		});
		// Nothing else can take the port before workerd starts.
		const squatter = net.createServer();
		const outcome = await new Promise<string | undefined>((resolve) => {
			squatter.once("error", (error: NodeJS.ErrnoException) =>
				resolve(error.code)
			);
			squatter.once("listening", () => squatter.close(() => resolve("bound")));
			squatter.listen({
				host: "127.0.0.1",
				port: backend.port,
				exclusive: true,
			});
		});
		expect(outcome).toBe("EADDRINUSE");

		await controller.commitUpdate(new Map([["git", runtimePort]]));
		expect(await echo(backend.port)).toEqual({
			connected: true,
			received: "ping",
		});

		// Once workerd stops, its port may belong to anyone: the listener still
		// accepts connections, but closes them instead of forwarding.
		controller.detachRuntime();
		expect(await echo(backend.port)).toEqual({
			connected: true,
			received: "",
		});
	} finally {
		await controller.dispose();
		runtime.close();
	}
});

test("artifacts: a backend that fails to start releases its Git port", async ({
	expect,
}) => {
	const root = await useTmp();
	const portFile = path.join(root, "git-port");
	const controller = new ArtifactsController(() => ({
		info() {
			throw new Error("log failed");
		},
		warn() {},
	}));
	try {
		controller.beginUpdate();
		await expect(
			controller.get(path.join(root, "repos"), { namespace: "test", portFile })
		).rejects.toThrow("log failed");
		await controller.abortUpdate();
		const port = Number.parseInt(await readFile(portFile, "utf8"), 10);
		const server = net.createServer();
		server.listen({ host: "127.0.0.1", port, exclusive: true });
		await once(server, "listening");
		await new Promise((resolve) => server.close(resolve));
	} finally {
		await controller.dispose();
	}
});

test("artifacts: Git keeps its remote and keeps working across a reload", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	const created = await rpc(mf, "create", ["repo"]);
	const refs = async () => {
		const response = await fetch(
			`${created.remote}/info/refs?service=git-upload-pack`,
			{ headers: { Authorization: `Bearer ${created.token}` } }
		);
		await response.body?.cancel();
		return response.status;
	};
	expect(await refs()).toBe(200);

	// The reload starts a new workerd, whose Git socket gets a new port.
	await mf.setOptions(options());
	expect((await rpc(mf, "info", [], "repo")).remote).toBe(created.remote);
	expect(await refs()).toBe(200);
});

test("artifacts: sidecar startup failures reject without crashing Miniflare", async ({
	expect,
}) => {
	const root = await useTmp();
	const file = path.join(root, "not-a-directory");
	await writeFile(file, "not a directory");
	const controller = new ArtifactsController();
	controller.beginUpdate();
	try {
		await expect(controller.get(file)).rejects.toThrow(
			/Local Artifacts Git backend failed to start/
		);
		await controller.abortUpdate();
	} finally {
		await controller.dispose();
	}
});

test("artifacts: a stopped backend is replaced on the next config update", async ({
	expect,
}) => {
	const controller = new ArtifactsController();
	const root = path.join(await useTmp(), "repos");
	try {
		controller.beginUpdate();
		const first = await controller.get(root);
		await controller.commitUpdate();
		await first.sidecar.close();
		controller.beginUpdate();
		const replacement = await controller.get(root);
		expect(replacement.sidecar.secret).not.toBe(first.sidecar.secret);
		await controller.commitUpdate();
	} finally {
		await controller.dispose();
	}
});

/**
 * Sends "ping" to `port`, and returns whether the connection opened and
 * everything received back.
 */
async function echo(
	port: number
): Promise<{ connected: boolean; received: string }> {
	const client = net.connect({ host: "127.0.0.1", port });
	let connected = false;
	client.once("connect", () => (connected = true));
	client.end("ping");
	const chunks: Buffer[] = [];
	try {
		for await (const chunk of client) {
			chunks.push(chunk as Buffer);
		}
	} catch {
		// The relay resets connections it refuses to forward.
	}
	return { connected, received: Buffer.concat(chunks).toString() };
}

function withRemoteProxy(base: MiniflareOptions): MiniflareOptions {
	return {
		...base,
		workers: base.workers.map((worker) => ({
			...worker,
			dev: {
				// Never contacted: startup only wires the binding to the proxy.
				remoteProxyConnectionString: new URL(
					"http://127.0.0.1:1"
				) as RemoteProxyConnectionString,
			},
		})),
	};
}

test("artifacts: remote=true with a remote proxy does not need host Git or local storage", async ({
	expect,
}) => {
	const resourcePersistencePath = await useTmp();
	const emptyPath = await useTmp();
	const previousPath = process.env.PATH;
	process.env.PATH = emptyPath;
	try {
		const mf = new Miniflare({
			...withRemoteProxy(options("test", "REPOS", true)),
			resourcePersistencePath,
		});
		useDispose(mf);
		await expect(mf.ready).resolves.toBeDefined();
	} finally {
		process.env.PATH = previousPath;
	}
	await expect(
		stat(path.join(resourcePersistencePath, "artifacts"))
	).rejects.toMatchObject({
		code: "ENOENT",
	});
});

// Like every other binding, only an explicit `dev.remote: true` is routed to
// the proxy. Consumers resolve the deployed-by-default rule before Miniflare.
test.for([
	{ label: "without a remote proxy", proxy: false },
	{ label: "with a remote proxy", proxy: true },
])(
	"artifacts: omitted remote $label uses the local simulator",
	async ({ proxy }, { expect }) => {
		const base = options("test", "REPOS", null);
		const mf = new Miniflare(proxy ? withRemoteProxy(base) : base);
		useDispose(mf);
		expect((await rpc(mf, "create", ["offline"])).name).toBe("offline");
	}
);

test("artifacts: rejects invalid local namespace before starting services", async ({
	expect,
}) => {
	const mf = new Miniflare(options("../invalid"));
	await expect(mf.ready).rejects.toThrow(
		"Invalid local Artifacts namespace: ../invalid"
	);
	// dispose() preserves a startup failure after cleaning up the instance.
	await expect(mf.dispose()).rejects.toThrow(
		"Invalid local Artifacts namespace: ../invalid"
	);
});

test("artifacts: names are case-insensitive for create, get, fork and delete", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	const created = await rpc(mf, "create", ["Repo"]);
	expect((await rpc(mf, "info", [], "rEpO")).id).toBe(created.id);
	await expect(rpc(mf, "create", ["repo"])).rejects.toThrow(/already exists/i);
	await expect(rpc(mf, "fork", ["REPO"], "repo")).rejects.toThrow(
		/already exists/i
	);
	expect(await rpc(mf, "delete", ["REPO"])).toBe(true);
	expect(await rpc(mf, "delete", ["repo"])).toBe(false);
});

test("artifacts: retained handles cannot access a replacement repository", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	const { REPOS } = await mf.getBindings<{
		REPOS: {
			create(name: string): Promise<{ id: string }>;
			get(name: string): Promise<{
				info(): Promise<{ id: string }>;
				createToken(): Promise<unknown>;
			}>;
			delete(name: string): Promise<boolean>;
		};
	}>();
	const original = await REPOS.create("repo");
	const retained = await REPOS.get("repo");
	await REPOS.delete("repo");
	const replacement = await REPOS.create("repo");
	expect(replacement.id).not.toBe(original.id);
	await expect(async () => retained.info()).rejects.toThrow(/not found/i);
	await expect(async () => retained.createToken()).rejects.toThrow(
		/not found/i
	);
	expect((await (await REPOS.get("repo")).info()).id).toBe(replacement.id);
});

test("artifacts: restored repository maps ignore inherited names and pin handles", async ({
	expect,
}) => {
	const resourcePersistencePath = await useTmp();
	const first = new Miniflare({ ...options(), resourcePersistencePath });
	useDispose(first);
	await rpc(first, "create", ["other"]);
	await first.dispose();
	const second = new Miniflare({ ...options(), resourcePersistencePath });
	useDispose(second);
	for (const name of ["constructor", "toString"]) {
		await expect(rpc(second, "get", [name])).rejects.toThrow(/not found/i);
		expect(await rpc(second, "delete", [name])).toBe(false);
	}
	const { REPOS } = await second.getBindings<{
		REPOS: {
			get(name: string): Promise<{ info(): Promise<{ id: string }> }>;
		};
	}>();
	const created = await rpc(second, "create", ["constructor"]);
	const retained = await REPOS.get("constructor");
	expect((await retained.info()).id).toBe(created.id);
	expect(await rpc(second, "delete", ["constructor"])).toBe(true);
	const replacement = await rpc(second, "create", ["constructor"]);
	expect(replacement.id).not.toBe(created.id);
	await expect(async () => retained.info()).rejects.toThrow(/not found/i);
	expect((await (await REPOS.get("constructor")).info()).id).toBe(
		replacement.id
	);
});

test("artifacts: supports Node binding proxies", async ({ expect }) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	const { REPOS } = await mf.getBindings<{
		REPOS: {
			create(name: string): Promise<{ name: string }>;
			list(): Promise<{ total: number }>;
		};
	}>();
	expect(await REPOS.create("node-repo")).toMatchObject({ name: "node-repo" });
	expect(await REPOS.list()).toMatchObject({ total: 1 });
});

test("artifacts: aliases share a namespace while distinct namespaces are isolated", async ({
	expect,
}) => {
	const mf = new Miniflare({
		cf: false,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2026-09-03",
					env: {
						REPOS: {
							type: "artifacts",
							namespace: "shared",
							dev: { remote: false },
						},
						ALIAS: {
							type: "artifacts",
							namespace: "shared",
							dev: { remote: false },
						},
						OTHER: {
							type: "artifacts",
							namespace: "other",
							dev: { remote: false },
						},
					},
					manifest: singleModuleManifest(SCRIPT),
				},
			},
		],
	});
	useDispose(mf);
	const bindings = await mf.getBindings<{
		REPOS: { create(name: string): Promise<unknown> };
		ALIAS: { list(): Promise<{ total: number }> };
		OTHER: { list(): Promise<{ total: number }> };
	}>();
	await bindings.REPOS.create("shared-repo");
	expect((await bindings.ALIAS.list()).total).toBe(1);
	expect((await bindings.OTHER.list()).total).toBe(0);
});

test("artifacts: two Workers can share a namespace through different bindings", async ({
	expect,
}) => {
	const worker = (name: string, binding: string) => ({
		config: {
			name,
			compatibilityDate: "2026-09-03",
			env: {
				[binding]: {
					type: "artifacts" as const,
					namespace: "shared",
					dev: { remote: false },
				},
			},
			manifest: singleModuleManifest(SCRIPT),
		},
	});
	const mf = new Miniflare({
		cf: false,
		workers: [worker("first", "REPOS"), worker("second", "ALIAS")],
	});
	useDispose(mf);
	const { REPOS } = await mf.getBindings<{
		REPOS: { create(name: string): Promise<{ name: string }> };
	}>("first");
	const { ALIAS } = await mf.getBindings<{
		ALIAS: { list(): Promise<{ total: number }> };
	}>("second");
	await REPOS.create("shared-repo");
	expect((await ALIAS.list()).total).toBe(1);
});

test("artifacts: native Git reads commits, trees, blobs and files", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	const source = path.join(await useTmp(), "source");
	await pushFixture(mf, source);
	const { stdout } = await git(["rev-parse", "HEAD"], source);
	const hash = stdout.trim();
	const commit = await rpc(mf, "readCommit", [hash], "Repo");
	expect(commit.hash).toBe(hash);
	expect((await rpc(mf, "log", [], "Repo"))[0].hash).toBe(hash);
	const tree = await rpc(mf, "readTree", [commit.treeHash], "Repo");
	const entry = tree.find(({ name }: { name: string }) => name === "hello.txt");
	expect(entry).toBeDefined();
	expect((await rpc(mf, "readBlob", [entry.hash], "Repo")).bytes).toEqual([
		...new TextEncoder().encode("hello artifacts\n"),
	]);
	expect(
		await rpc(mf, "readFile", [{ ref: "main", path: "hello.txt" }], "Repo")
	).toEqual({
		bytes: [...new TextEncoder().encode("hello artifacts\n")],
		type: "text/plain;charset=utf-8",
	});
	expect(
		await rpc(mf, "readFile", [{ ref: "main", path: "bytes.bin" }], "Repo")
	).toEqual({ bytes: [0, 255, 128, 1], type: "application/octet-stream" });
	expect(
		await rpc(mf, "readFile", [{ ref: "main", path: "payload.dat" }], "Repo")
	).toEqual({ bytes: [255, 254, 128], type: "application/octet-stream" });
});

test("artifacts: native Git push/clone and token revocation", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	const directory = await useTmp();
	const created = await pushFixture(mf, path.join(directory, "source"));
	expect(new URL(created.remote).hostname).toBe("127.0.0.1");
	const token = await rpc(mf, "createToken", ["read"], "Repo");
	await git([
		"-c",
		`http.extraHeader=Authorization: Bearer ${token.plaintext}`,
		"clone",
		created.remote.replace("Repo.git", "repo.git"),
		path.join(directory, "clone"),
	]);
	expect(
		await readFile(path.join(directory, "clone", "hello.txt"), "utf8")
	).toBe("hello artifacts\n");
	const advertise = `${created.remote}/info/refs?service=git-upload-pack`;
	const discovery = await fetch(advertise, {
		headers: {
			Authorization: `Bearer ${token.plaintext}`,
			"Git-Protocol": "version=2",
		},
	});
	expect(discovery.status).toBe(200);
	expect(discovery.headers.get("content-type")).toContain(
		"git-upload-pack-advertisement"
	);
	await discovery.body?.cancel();
	const unsupported = await fetch(`${created.remote}/HEAD`, {
		headers: { Authorization: `Bearer ${created.token}` },
	});
	expect(unsupported.status).toBe(404);
	await unsupported.body?.cancel();
	const unauthenticated = await fetch(advertise);
	expect(unauthenticated.status).toBe(401);
	await unauthenticated.body?.cancel();
	await rpc(mf, "revokeToken", [token.id], "Repo");
	const revoked = await fetch(advertise, {
		headers: { Authorization: `Bearer ${token.plaintext}` },
	});
	expect(revoked.status).toBe(401);
	await revoked.body?.cancel();
});

test.skipIf(process.platform === "win32")(
	"artifacts: large push replies drain before ref synchronization",
	async ({ expect }) => {
		const root = await useTmp();
		const { stdout: gitPath } = await exec("which", ["git"]);
		const wrapper = path.join(root, "git");
		await writeFile(
			wrapper,
			`#!/bin/sh
case " $* " in
  *" http-backend "*)
    printf 'Content-Type: application/x-git-receive-pack-result\\r\\n\\r\\n'
    dd if=/dev/zero bs=1048576 count=2 2>/dev/null
    exit 0 ;;
esac
exec '${gitPath.trim().replaceAll("'", "'\\''")}' "$@"
`
		);
		await chmod(wrapper, 0o755);
		const previousPath = process.env.PATH;
		process.env.PATH = `${root}:${previousPath}`;
		try {
			const mf = new Miniflare(options());
			useDispose(mf);
			const created = await rpc(mf, "create", ["repo"]);
			const response = await fetch(`${created.remote}/git-receive-pack`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${created.token}`,
					"Content-Type": "application/x-git-receive-pack-request",
				},
				body: "",
				signal: AbortSignal.timeout(15_000),
			});
			expect(response.status).toBe(200);
			expect((await response.arrayBuffer()).byteLength).toBe(2 * 1024 * 1024);
		} finally {
			process.env.PATH = previousPath;
		}
	},
	20_000
);

test.skipIf(process.platform === "win32")(
	"artifacts: canceled push reply synchronizes committed refs",
	async ({ expect }) => {
		const root = await useTmp();
		const { stdout: gitPath } = await exec("which", ["git"]);
		const gitBinary = gitPath.trim().replaceAll("'", "'\\''");
		const wrapper = path.join(root, "git");
		await writeFile(
			wrapper,
			`#!/bin/sh
case " $* " in
  *" http-backend "*)
    if [ "$REQUEST_METHOD" = POST ]; then
      repo="$GIT_PROJECT_ROOT\${PATH_INFO%/git-receive-pack}"
      tree=$('${gitBinary}' -C "$repo" hash-object -t tree -w --stdin </dev/null) || exit 2
      commit=$('${gitBinary}' -C "$repo" -c user.name=Fixture -c user.email=fixture@example.test commit-tree "$tree" -m fixture) || exit 3
      '${gitBinary}' -C "$repo" update-ref refs/heads/main "$commit" || exit 4
      printf '%s\\n%s\\n' "$repo" "$commit" > '${path.join(root, "ref-marker")}'
      printf 'Content-Type: application/x-git-receive-pack-result\\r\\n\\r\\n'
      dd if=/dev/zero bs=1048576 count=32 2>/dev/null
      exit 0
    fi ;;
esac
exec '${gitBinary}' "$@"
`
		);
		await chmod(wrapper, 0o755);
		const previousPath = process.env.PATH;
		process.env.PATH = `${root}:${previousPath}`;
		try {
			const mf = new Miniflare(options());
			useDispose(mf);
			const created = await rpc(mf, "create", ["repo"]);
			expect((await rpc(mf, "info", [], "repo")).lastPushAt).toBeNull();
			const response = await fetch(`${created.remote}/git-receive-pack`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${created.token}`,
					"Content-Type": "application/x-git-receive-pack-request",
				},
				body: "",
				signal: AbortSignal.timeout(15_000),
			});
			expect(response.status).toBe(200);
			if (!response.body) {
				throw new Error("Git response has no body");
			}
			const reader = response.body.getReader();
			expect((await reader.read()).done).toBe(false);
			await reader.cancel();
			const [repo, commit] = (
				await readFile(path.join(root, "ref-marker"), "utf8")
			)
				.trim()
				.split(String.fromCharCode(10));
			const { stdout: actualRef } = await exec(gitPath.trim(), [
				"-C",
				repo,
				"rev-parse",
				"refs/heads/main",
			]);
			expect(actualRef.trim()).toBe(commit);
			let lastPushAt: string | null = null;
			for (let attempt = 0; attempt < 50; attempt++) {
				lastPushAt = (await rpc(mf, "info", [], "repo")).lastPushAt;
				if (lastPushAt) {
					break;
				}
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			expect(lastPushAt).toEqual(expect.any(String));
		} finally {
			process.env.PATH = previousPath;
		}
	},
	20_000
);

test("artifacts: read-only and read-scoped tokens reject Git pushes", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	const directory = await useTmp();
	const writable = await pushFixture(mf, path.join(directory, "source"));
	const readToken = await rpc(mf, "createToken", ["read"], "Repo");
	const withReadToken = await fetch(
		`${writable.remote}/info/refs?service=git-receive-pack`,
		{
			headers: { Authorization: `Bearer ${readToken.plaintext}` },
		}
	);
	expect(withReadToken.status).toBe(403);
	await withReadToken.body?.cancel();
	const readOnly = await rpc(
		mf,
		"fork",
		["read-only", { readOnly: true }],
		"Repo"
	);
	const writeAttempt = await fetch(
		`${readOnly.remote}/info/refs?service=git-receive-pack`,
		{
			headers: { Authorization: `Bearer ${readOnly.token}` },
		}
	);
	expect(writeAttempt.status).toBe(403);
	await writeAttempt.body?.cancel();
	const readAttempt = await fetch(
		`${readOnly.remote}/info/refs?service=git-upload-pack`,
		{ headers: { Authorization: `Bearer ${readOnly.token}` } }
	);
	expect(readAttempt.status).toBe(200);
	await readAttempt.body?.cancel();
});

test("artifacts: metadata and Git data survive restart and binding rename", async ({
	expect,
}) => {
	const root = await useTmp();
	const first = new Miniflare({ ...options(), resourcePersistencePath: root });
	useDispose(first);
	const created = await pushFixture(first, path.join(await useTmp(), "source"));
	await first.dispose();
	const second = new Miniflare({
		...options("test", "RENAMED"),
		resourcePersistencePath: root,
	});
	useDispose(second);
	const { RENAMED } = await second.getBindings<{
		RENAMED: {
			get(name: string): Promise<{
				info(): Promise<{ id: string; remote: string }>;
				readFile(args: { ref: string; path: string }): Promise<Blob>;
			}>;
		};
	}>();
	const repo = await RENAMED.get("repo");
	const info = await repo.info();
	expect(info.id).toBe(created.id);
	expect(
		await (await repo.readFile({ ref: "main", path: "hello.txt" })).text()
	).toBe("hello artifacts\n");
	const response = await fetch(
		`${info.remote}/info/refs?service=git-upload-pack`,
		{ headers: { Authorization: `Bearer ${created.token}` } }
	);
	expect(response.status).toBe(200);
	await response.body?.cancel();
});

test("artifacts: namespaces and instances are isolated; reload preserves state", async ({
	expect,
}) => {
	const first = new Miniflare(options());
	const second = new Miniflare(options());
	useDispose(first);
	useDispose(second);
	await rpc(first, "create", ["repo"]);
	expect((await rpc(second, "list")).total).toBe(0);
	await first.setOptions(options());
	expect((await rpc(first, "list")).total).toBe(1);
	await first.setOptions(options("another"));
	expect((await rpc(first, "list")).total).toBe(0);
});

test("artifacts: lists pages and deletes a repository and its handle", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	for (const name of ["one", "two", "three"]) {
		await rpc(mf, "create", [name]);
	}
	const first = await rpc(mf, "list", [{ limit: 2 }]);
	expect(first).toMatchObject({ total: 3 });
	expect(first.repos).toHaveLength(2);
	expect(first.repos[0]).toMatchObject({
		status: "ready",
		jurisdiction: "unrestricted",
	});
	expect(first.cursor).toEqual(expect.any(String));
	const second = await rpc(mf, "list", [{ limit: 2, cursor: first.cursor }]);
	expect(second).toMatchObject({ total: 3 });
	expect(second.repos).toHaveLength(1);
	expect(second.cursor).toBeUndefined();
	expect(
		[...first.repos, ...second.repos].map((repo) => repo.name).sort()
	).toEqual(["one", "three", "two"]);
	const { REPOS } = await mf.getBindings<{
		REPOS: {
			get(name: string): Promise<{ info(): Promise<{ name: string }> }>;
		};
	}>();
	const handle = await REPOS.get("ONE");
	expect((await handle.info()).name).toBe("one");
	expect(await rpc(mf, "delete", ["one"])).toBe(true);
	await expect(async () => handle.info()).rejects.toThrow(/not found/i);
	expect(await rpcFailure(mf, "get", ["one"])).toMatchObject({
		code: "NOT_FOUND",
	});
	expect((await rpc(mf, "list")).total).toBe(2);
});

test("artifacts: token metadata, revocation and validation", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	const created = await rpc(mf, "create", ["repo"]);
	const readToken = await rpc(mf, "createToken", ["read", 60], "repo");
	expect(readToken).toMatchObject({
		scope: "read",
		expiresAt: expect.any(String),
	});
	const listed = await rpc(mf, "listTokens", [], "repo");
	expect(listed.total).toBe(2);
	expect(JSON.stringify(listed)).not.toContain(created.token);
	expect(JSON.stringify(listed)).not.toContain(readToken.plaintext);
	expect(
		listed.tokens.every((token: { state: string }) => token.state === "active")
	).toBe(true);
	expect(await rpc(mf, "revokeToken", [readToken.plaintext], "repo")).toBe(
		true
	);
	expect(await rpc(mf, "revokeToken", [readToken.id], "repo")).toBe(false);
	const afterRevoke = await rpc(mf, "listTokens", [], "repo");
	expect(afterRevoke.total).toBe(2);
	expect(
		afterRevoke.tokens.find(
			(token: { id: string }) => token.id === readToken.id
		)
	).toMatchObject({ state: "revoked" });
	expect(
		await rpcFailure(mf, "createToken", ["write", 59], "repo")
	).toMatchObject({
		status: 400,
		name: "ArtifactsError",
		code: "INVALID_TTL",
	});
	expect(
		await rpcFailure(mf, "createToken", ["write", 31_536_001], "repo")
	).toMatchObject({
		code: "INVALID_TTL",
	});
	expect(await rpcFailure(mf, "revokeToken", ["bad"], "repo")).toMatchObject({
		code: "INVALID_INPUT",
	});
});

test("artifacts: rejects invalid inputs and returns null for missing objects", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	expect(await rpcFailure(mf, "create", ["invalid/name"])).toMatchObject({
		code: "INVALID_REPO_NAME",
		numericCode: 10101,
	});
	await rpc(mf, "create", ["repo"]);
	expect(await rpcFailure(mf, "list", [{ limit: 0 }])).toMatchObject({
		code: "INVALID_INPUT",
	});
	expect(await rpcFailure(mf, "readBlob", ["bad"], "repo")).toMatchObject({
		code: "INVALID_INPUT",
	});
	const absentHash = "0".repeat(40);
	expect(await rpc(mf, "readBlob", [absentHash], "repo")).toBeNull();
	expect(await rpc(mf, "readTree", [absentHash], "repo")).toBeNull();
	expect(await rpc(mf, "readCommit", [absentHash], "repo")).toBeNull();
	expect(
		await rpc(mf, "readFile", [{ ref: "main", path: "missing" }], "repo")
	).toBeNull();
	expect(
		await rpcFailure(mf, "readFile", [{ ref: "main" }], "repo")
	).toMatchObject({
		code: "INVALID_INPUT",
	});
	expect(await rpcFailure(mf, "log", [{ limit: 0 }], "repo")).toMatchObject({
		code: "INVALID_INPUT",
	});
	expect(
		await rpcFailure(mf, "import", [
			{
				source: { url: "http://example.test/repo.git" },
				target: { name: "imported" },
			},
		])
	).toMatchObject({
		code: "INVALID_INPUT",
	});
	expect(
		await rpcFailure(mf, "import", [
			{ source: { url: "not a url" }, target: { name: "imported" } },
		])
	).toMatchObject({
		code: "INVALID_INPUT",
	});
	for (const depth of [0, -1, 1.5, "1", null]) {
		expect(
			await rpcFailure(mf, "import", [
				{
					source: { url: "https://example.test/repo.git", depth },
					target: { name: "imported" },
				},
			])
		).toMatchObject({ code: "INVALID_INPUT" });
	}
	expect((await rpc(mf, "list")).total).toBe(1);
});

test("artifacts: Git credentials are scoped to the repository and operation", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	const first = await rpc(mf, "create", ["first"]);
	const second = await rpc(mf, "create", ["second"]);
	const readToken = await rpc(mf, "createToken", ["read"], "first");
	const firstRead = `${first.remote}/info/refs?service=git-upload-pack`;
	const firstWrite = `${first.remote}/info/refs?service=git-receive-pack`;
	const secondRead = `${second.remote}/info/refs?service=git-upload-pack`;
	const basic = `Basic ${Buffer.from(`git:${readToken.plaintext}`).toString("base64")}`;
	const read = await fetch(firstRead, { headers: { Authorization: basic } });
	expect(read.status).toBe(200);
	await read.body?.cancel();
	const write = await fetch(firstWrite, { headers: { Authorization: basic } });
	expect(write.status).toBe(403);
	await write.body?.cancel();
	const wrongRepo = await fetch(secondRead, {
		headers: { Authorization: `Bearer ${first.token}` },
	});
	expect(wrongRepo.status).toBe(401);
	await wrongRepo.body?.cancel();
});

test("artifacts: forks an empty repo", async ({ expect }) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	await rpc(mf, "create", ["empty"]);
	const emptyFork = await rpc(mf, "fork", ["empty-fork"], "empty");
	expect(emptyFork.defaultBranch).toBe("main");
});

test.for(["default branch", "all branches"])(
	"artifacts: forks %s of a populated repo",
	async (branches, { expect }) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		const directory = path.join(await useTmp(), "source");
		const created = await pushFixture(mf, directory);
		await git(["checkout", "-b", "feature"], directory);
		await writeFile(path.join(directory, "feature.txt"), "feature branch\n");
		await git(["add", "."], directory);
		await git(["commit", "-m", "feature"], directory);
		await git(
			[
				"-c",
				`http.extraHeader=Authorization: Bearer ${created.token}`,
				"push",
				created.remote,
				"feature",
			],
			directory
		);
		const defaultBranchOnly = branches === "default branch";
		const fork = await rpc(
			mf,
			"fork",
			defaultBranchOnly
				? ["fork"]
				: ["fork", { defaultBranchOnly: false, description: "all refs" }],
			"Repo"
		);
		expect(fork.defaultBranch).toBe("main");
		expect(fork.token).toEqual(expect.any(String));
		const featureFile = await rpc(
			mf,
			"readFile",
			[{ ref: "feature", path: "feature.txt" }],
			"fork"
		);
		if (defaultBranchOnly) {
			expect(featureFile).toBeNull();
		} else {
			expect(featureFile).toMatchObject({
				bytes: [...new TextEncoder().encode("feature branch\n")],
			});
			expect((await rpc(mf, "info", [], "fork")).description).toBe("all refs");
		}
	}
);

test("artifacts: log pages commits", async ({ expect }) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	const directory = path.join(await useTmp(), "source");
	const created = await pushFixture(mf, directory);
	const firstHash = (await git(["rev-parse", "HEAD"], directory)).stdout.trim();
	await writeFile(path.join(directory, "second.txt"), "second\n");
	await git(["add", "."], directory);
	await git(["commit", "-m", "second"], directory);
	await git(
		[
			"-c",
			`http.extraHeader=Authorization: Bearer ${created.token}`,
			"push",
			created.remote,
			"main",
		],
		directory
	);
	const secondHash = (
		await git(["rev-parse", "HEAD"], directory)
	).stdout.trim();
	expect(
		(await rpc(mf, "log", [{ limit: 1 }], "Repo")).map(
			(commit: { hash: string }) => commit.hash
		)
	).toEqual([secondHash]);
	expect(
		(await rpc(mf, "log", [{ limit: 1, offset: 1 }], "Repo")).map(
			(commit: { hash: string }) => commit.hash
		)
	).toEqual([firstHash]);
});

test("artifacts: files resolve only valid paths", async ({ expect }) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	const directory = path.join(await useTmp(), "source");
	await mkdir(path.join(directory, "folder"), { recursive: true });
	await writeFile(path.join(directory, "folder", "nested.txt"), "nested\n");
	await pushFixture(mf, directory);
	expect(
		await rpc(mf, "readFile", [{ ref: "main", path: "../hello.txt" }], "Repo")
	).toBeNull();
	expect(
		await rpc(mf, "readFile", [{ ref: "main", path: "folder" }], "Repo")
	).toBeNull();
	expect(
		await rpc(
			mf,
			"readFile",
			[{ ref: "main", path: "folder/nested.txt" }],
			"Repo"
		)
	).toMatchObject({ bytes: [...new TextEncoder().encode("nested\n")] });
	expect(
		await rpc(mf, "readFile", [{ ref: "main", path: "missing" }], "Repo")
	).toBeNull();
	expect(
		await rpc(mf, "readFile", [{ ref: "missing", path: "hello.txt" }], "Repo")
	).toBeNull();
});

test("artifacts: an explicit reset removes both metadata and Git repositories", async ({
	expect,
}) => {
	const persistence = await useTmp();
	const first = new Miniflare({
		...options(),
		resourcePersistencePath: persistence,
	});
	useDispose(first);
	const created = await pushFixture(first, path.join(await useTmp(), "source"));
	await first.dispose();
	await removeDir(path.join(persistence, "artifacts"));
	const second = new Miniflare({
		...options(),
		resourcePersistencePath: persistence,
	});
	useDispose(second);
	expect((await rpc(second, "list")).total).toBe(0);
	const fresh = await rpc(second, "create", ["Repo"]);
	expect(fresh.id).not.toBe(created.id);
	const oldToken = await fetch(
		`${fresh.remote}/info/refs?service=git-upload-pack`,
		{ headers: { Authorization: `Bearer ${created.token}` } }
	);
	expect(oldToken.status).toBe(401);
	await oldToken.body?.cancel();
});

test("artifacts: missing Git gives an actionable error during local startup", async ({
	expect,
}) => {
	const root = await useTmp();
	const previousPath = process.env.PATH;
	process.env.PATH = root;
	try {
		const mf = new Miniflare(options("test", "REPOS", false));
		await expect(mf.ready).rejects.toThrow(
			/requires Git 2\.32 or newer on PATH.*Install Git.*restart/i
		);
		// dispose() preserves the startup error after cleaning up the instance.
		await expect(mf.dispose()).rejects.toThrow(
			/requires Git 2\.32 or newer on PATH/
		);
		await expect(startGitSidecar(path.join(root, "repos"))).rejects.toThrow(
			/requires Git 2\.32 or newer on PATH/
		);
	} finally {
		process.env.PATH = previousPath;
	}
});

test.skipIf(process.platform === "win32")(
	"artifacts: Git older than 2.32 fails during local startup with upgrade instructions",
	async ({ expect }) => {
		const root = await useTmp();
		const fakeGit = path.join(root, "git");
		await writeFile(fakeGit, "#!/bin/sh\nprintf 'git version 2.31.99\\n'\n");
		await chmod(fakeGit, 0o755);
		const previousPath = process.env.PATH;
		process.env.PATH = root;
		try {
			const mf = new Miniflare(options());
			await expect(mf.ready).rejects.toThrow(
				/requires Git 2\.32 or newer.*Found git version 2\.31\.99.*Upgrade Git.*restart/i
			);
			await expect(mf.dispose()).rejects.toThrow(/requires Git 2\.32 or newer/);
			await expect(startGitSidecar(path.join(root, "repos"))).rejects.toThrow(
				/requires Git 2\.32 or newer.*Upgrade Git/
			);
		} finally {
			process.env.PATH = previousPath;
		}
	}
);

test("artifacts: sidecar creates a repository without host Git config", async ({
	expect,
}) => {
	const sidecar = await startGitSidecar(path.join(await useTmp(), "repos"));
	try {
		const response = await fetch(
			`http://${sidecar.address}/__local_artifacts__`,
			{
				method: "POST",
				headers: { "X-Local-Artifacts-Backend": sidecar.secret },
				body: JSON.stringify({
					action: "create",
					namespace: "test",
					name: "repo",
					generation: "test-generation",
					defaultBranch: "main",
				}),
			}
		);
		const body = await response.text();
		expect(response.status, body).toBe(200);
		expect(JSON.parse(body)).toEqual({ defaultBranch: "main", refs: {} });
	} finally {
		await sidecar.close();
	}
});

test("artifacts: an unreadable ownership marker cannot complete deletion", async ({
	expect,
}) => {
	const root = path.join(await useTmp(), "repos");
	const sidecar = await startGitSidecar(root);
	try {
		await createSidecarRepository(sidecar, "original");
		const repository = repositoryPath(root, "test", "repo");
		await git(["config", "--unset", "local-artifacts.generation"], repository);
		const remove = () =>
			fetch(`http://${sidecar.address}/__local_artifacts__`, {
				method: "POST",
				headers: { "X-Local-Artifacts-Backend": sidecar.secret },
				body: JSON.stringify({
					action: "delete",
					namespace: "test",
					name: "repo",
					generation: "original",
				}),
			});
		const failed = await remove();
		expect(failed.status).toBe(500);
		await failed.body?.cancel();
		await expect(stat(repository)).resolves.toBeDefined();
		await git(["config", "local-artifacts.generation", "original"], repository);
		const retried = await remove();
		expect(retried.status).toBe(200);
		await retried.body?.cancel();
		await expect(stat(repository)).rejects.toMatchObject({ code: "ENOENT" });
	} finally {
		await sidecar.close();
	}
});

test("artifacts: chunked Git uploads enforce the streamed byte limit", async ({
	expect,
}) => {
	const received: Buffer[] = [];
	let rejected = 0;
	const sink = new Writable({
		write(chunk: Buffer, _encoding, callback) {
			received.push(chunk);
			callback();
		},
	});
	await expect(
		pipeline(
			Readable.from([Buffer.alloc(4), Buffer.alloc(7)]),
			limitGitUpload(10, () => rejected++),
			sink
		)
	).rejects.toThrow(/request size limit/);
	expect(rejected).toBe(1);
	expect(Buffer.concat(received)).toHaveLength(4);
});

test("artifacts: stale deletion cannot remove a replacement generation", async ({
	expect,
}) => {
	const root = path.join(await useTmp(), "repos");
	const sidecar = await startGitSidecar(root);
	try {
		const deleteGeneration = async (generation: string) => {
			const response = await fetch(
				`http://${sidecar.address}/__local_artifacts__`,
				{
					method: "POST",
					headers: { "X-Local-Artifacts-Backend": sidecar.secret },
					body: JSON.stringify({
						action: "delete",
						namespace: "test",
						name: "repo",
						generation,
					}),
				}
			);
			expect(response.status).toBe(200);
			await response.body?.cancel();
		};
		await createSidecarRepository(sidecar, "original-generation");
		await deleteGeneration("original-generation");
		await createSidecarRepository(sidecar, "replacement-generation");
		await deleteGeneration("original-generation");
		expect(
			await new GitClient(repositoryPath(root, "test", "repo")).generation()
		).toBe("replacement-generation");
	} finally {
		await sidecar.close();
	}
});

test.skipIf(process.platform === "win32")(
	"artifacts: smart HTTP pushes cannot run repository-local hooks",
	async ({ expect }) => {
		const root = path.join(await useTmp(), "repos");
		const sidecar = await startGitSidecar(root);
		try {
			await createSidecarRepository(sidecar, "hook-generation");
			const repository = repositoryPath(root, "test", "repo");
			const hooks = path.join(await useTmp(), "hooks");
			const marker = path.join(await useTmp(), "hook-ran");
			await mkdir(hooks);
			const hook = path.join(hooks, "pre-receive");
			await writeFile(hook, `#!/bin/sh\nprintf ran > '${marker}'\n`);
			await chmod(hook, 0o755);
			await git(["-C", repository, "config", "core.hooksPath", hooks]);

			const source = path.join(await useTmp(), "source");
			await git(["init", "--initial-branch=main", source]);
			await writeFile(path.join(source, "README"), "fixture\n");
			await git(["add", "README"], source);
			await git(["commit", "-m", "fixture"], source);
			await git(
				["push", `http://${sidecar.address}/git/test/repo.git`, "main"],
				source,
				{
					GIT_CONFIG_COUNT: "3",
					GIT_CONFIG_KEY_1: "http.extraHeader",
					GIT_CONFIG_VALUE_1: `X-Local-Artifacts-Backend: ${sidecar.secret}`,
					GIT_CONFIG_KEY_2: "http.extraHeader",
					GIT_CONFIG_VALUE_2: "X-Local-Artifacts-Generation: hook-generation",
				}
			);
			await expect(stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
		} finally {
			await sidecar.close();
		}
	}
);

test("artifacts: shallow imports stay shallow when cloned with Git protocol v2", async ({
	expect,
}) => {
	const workspace = await useTmp();
	const source = path.join(workspace, "source");
	await git(["init", "--initial-branch=main", source]);
	for (const index of [1, 2, 3]) {
		await writeFile(path.join(source, "README"), `version ${index}\n`);
		await git(["add", "README"], source);
		await git(["commit", "-m", `version ${index}`], source);
	}

	const sidecar = await startGitSidecar(path.join(workspace, "repos"));
	try {
		const response = await fetch(
			`http://${sidecar.address}/__local_artifacts__`,
			{
				method: "POST",
				headers: { "X-Local-Artifacts-Backend": sidecar.secret },
				body: JSON.stringify({
					action: "import",
					namespace: "test",
					name: "repo",
					generation: "shallow-generation",
					sourceUrl: pathToFileURL(source).href,
					branch: "main",
					depth: 1,
				}),
			}
		);
		const body = await response.text();
		expect(response.status, body).toBe(200);

		const gitHeaders = {
			GIT_CONFIG_COUNT: "3",
			GIT_CONFIG_KEY_1: "http.extraHeader",
			GIT_CONFIG_VALUE_1: `X-Local-Artifacts-Backend: ${sidecar.secret}`,
			GIT_CONFIG_KEY_2: "http.extraHeader",
			GIT_CONFIG_VALUE_2: "X-Local-Artifacts-Generation: shallow-generation",
		};
		const clone = path.join(workspace, "clone");
		const remote = `http://${sidecar.address}/git/test/repo.git`;
		await git(
			["-c", "protocol.version=2", "clone", remote, clone],
			undefined,
			gitHeaders
		);
		expect(
			(await git(["rev-parse", "--is-shallow-repository"], clone)).stdout.trim()
		).toBe("true");
		expect(
			(await git(["rev-list", "--count", "HEAD"], clone)).stdout.trim()
		).toBe("1");
		await git(
			["-c", "protocol.version=2", "fetch", "origin"],
			clone,
			gitHeaders
		);
	} finally {
		await sidecar.close();
	}
});

test("artifacts: multi-branch clones support compressed negotiation", async ({
	expect,
}) => {
	const workspace = await useTmp();
	const source = path.join(workspace, "source");
	await git(["init", "--initial-branch=main", source]);
	for (let index = 0; index < 40; index++) {
		await git(["switch", "--orphan", `branch-${index}`], source);
		await writeFile(path.join(source, "fixture.txt"), `branch ${index}\n`);
		await git(["add", "fixture.txt"], source);
		await git(["commit", "-m", `branch ${index}`], source);
	}
	const sidecar = await startGitSidecar(path.join(workspace, "repos"));
	try {
		await createSidecarRepository(sidecar, "many-branches");
		const headers = {
			GIT_CONFIG_COUNT: "3",
			GIT_CONFIG_KEY_1: "http.extraHeader",
			GIT_CONFIG_VALUE_1: `X-Local-Artifacts-Backend: ${sidecar.secret}`,
			GIT_CONFIG_KEY_2: "http.extraHeader",
			GIT_CONFIG_VALUE_2: "X-Local-Artifacts-Generation: many-branches",
		};
		const remote = `http://${sidecar.address}/git/test/repo.git`;
		await git(["push", "--all", remote], source, headers);
		for (const protocol of ["0", "2"]) {
			const clone = path.join(workspace, `clone-${protocol}`);
			await git(
				["-c", `protocol.version=${protocol}`, "clone", remote, clone],
				undefined,
				headers
			);
			const refs = await git(
				["for-each-ref", "--format=%(refname)", "refs/remotes/origin"],
				clone
			);
			expect(refs.stdout.trim().split("\n")).toHaveLength(40);
		}
	} finally {
		await sidecar.close();
	}
}, 60_000);

test("artifacts: disposing the sidecar closes its private listener", async ({
	expect,
}) => {
	const sidecar = await startGitSidecar(path.join(await useTmp(), "repos"));
	const address = `http://${sidecar.address}/missing`;
	try {
		const response = await fetch(address, {
			headers: { "X-Local-Artifacts-Backend": sidecar.secret },
		});
		expect(response.status).toBe(404);
		await response.body?.cancel();
	} finally {
		await sidecar.close();
	}
	await expect(fetch(address)).rejects.toThrow();
});

test("artifacts: caught binding errors are not logged as uncaught by verbose workerd", async ({
	expect,
}) => {
	const logs: string[] = [];
	const mf = new Miniflare({
		...options(),
		verbose: true,
		handleStructuredLogs: ({ message }) => logs.push(message),
	});
	useDispose(mf);
	await rpc(mf, "create", ["repo"]);
	const failures = [
		await rpcFailure(mf, "get", ["missing"]),
		await rpcFailure(mf, "create", ["-bad"]),
		await rpcFailure(mf, "readFile", [{ ref: "", path: "x" }], "repo"),
		await rpcFailure(mf, "createToken", ["write", 1], "repo"),
	];
	expect(failures.map(({ name, code }) => [name, code])).toEqual([
		["ArtifactsError", "NOT_FOUND"],
		["ArtifactsError", "INVALID_REPO_NAME"],
		["ArtifactsError", "INVALID_INPUT"],
		["ArtifactsError", "INVALID_TTL"],
	]);
	expect(failures[0]).toMatchObject({ numericCode: 10200 });
	expect(
		logs.filter((message) => message.includes("uncaught exception"))
	).toEqual([]);
});

test("artifacts: the Git port survives a restart with the same persistence", async ({
	expect,
}) => {
	const root = await useTmp();
	const log = new TestLog();
	const first = new Miniflare({
		...options(),
		log,
		resourcePersistencePath: root,
	});
	useDispose(first);
	const created = await rpc(first, "create", ["repo"]);
	const port = new URL(created.remote).port;
	expect(log.logsAtLevel(LogLevel.INFO)).toContain(
		`Local Artifacts Git remotes for namespace "test": http://127.0.0.1:${port}/git/test/<repo>.git`
	);
	await first.dispose();

	const second = new Miniflare({ ...options(), resourcePersistencePath: root });
	useDispose(second);
	const info = await rpc(second, "info", [], "repo");
	expect(info.remote).toBe(created.remote);
	const response = await fetch(
		`${info.remote}/info/refs?service=git-upload-pack`,
		{ headers: { Authorization: `Bearer ${created.token}` } }
	);
	expect(response.status).toBe(200);
	await response.body?.cancel();
});

test("artifacts: pushes reject files over 32 MiB and reads report MEMORY_LIMIT", async ({
	expect,
}) => {
	const root = await useTmp();
	const mf = new Miniflare({ ...options(), resourcePersistencePath: root });
	useDispose(mf);
	const created = await rpc(mf, "create", ["repo"]);
	const source = await useTmp();
	await git(["init", "--initial-branch=main", source]);
	// Zeros keep the pack small; the limit applies to the blob's size.
	await writeFile(
		path.join(source, "large.bin"),
		new Uint8Array(MAX_BLOB_BYTES + 1)
	);
	await writeFile(
		path.join(source, "limit.bin"),
		new Uint8Array(MAX_BLOB_BYTES)
	);
	await git(["add", "limit.bin"], source);
	await git(["commit", "-m", "at the limit"], source);
	const push = (ref: string) =>
		git(
			[
				"-c",
				`http.extraHeader=Authorization: Bearer ${created.token}`,
				"push",
				created.remote,
				ref,
			],
			source
		);
	await push("main");
	await git(["add", "large.bin"], source);
	await git(["commit", "-m", "over the limit"], source);
	await expect(push("HEAD:refs/heads/large")).rejects.toThrow(
		/larger than 32 MiB/
	);
	expect(
		(await rpc(mf, "log", [{ ref: "main" }], "repo")).map(
			(commit: { message: string }) => commit.message
		)
	).toEqual(["at the limit"]);
	// A file at the limit still fits through the binding's RPC.
	expect(
		await rpcBlobSize(
			mf,
			"readFile",
			[{ ref: "main", path: "limit.bin" }],
			"repo"
		)
	).toBe(MAX_BLOB_BYTES);
	expect(await rpc(mf, "readFile", [{ ref: "large", path: "x" }], "repo")).toBe(
		null
	);

	// Repositories written outside the binding can still hold a larger blob.
	const [namespaceDirectory] = await readdir(path.join(root, "artifacts"));
	const repository = repositoryPath(
		path.join(root, "artifacts", namespaceDirectory, "git"),
		"test",
		"repo"
	);
	await git(["push", repository, "HEAD:refs/heads/large"], source);
	expect(
		await rpcFailure(
			mf,
			"readFile",
			[{ ref: "large", path: "large.bin" }],
			"repo"
		)
	).toMatchObject({ code: "MEMORY_LIMIT", numericCode: 10402 });
	const blob = (
		await git(["rev-parse", "HEAD:large.bin"], source)
	).stdout.trim();
	expect(await rpcFailure(mf, "readBlob", [blob], "repo")).toMatchObject({
		code: "MEMORY_LIMIT",
	});
});

test("artifacts: list omits remote and log caps its page size", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	await pushFixture(mf, path.join(await useTmp(), "source"));
	const { repos } = await rpc(mf, "list");
	expect(repos).toHaveLength(1);
	expect(repos[0]).not.toHaveProperty("remote");
	expect(await rpc(mf, "log", [{ limit: 5000 }], "Repo")).toHaveLength(1);
	expect(await rpcFailure(mf, "log", [{ limit: 0 }], "Repo")).toMatchObject({
		code: "INVALID_INPUT",
	});
});

test("artifacts: disposing a repository handle releases its RPC stubs", async ({
	expect,
}) => {
	const script = `
export default {
  async fetch(request, env) {
    await env.REPOS.create("repo");
    const repo = await env.REPOS.get("repo");
    const before = (await repo.info()).name;
    repo[Symbol.dispose]();
    const after = await repo.info().then(() => "callable", (error) => error.message);
    return Response.json({ before, after });
  }
};`;
	const base = options();
	const mf = new Miniflare({
		...base,
		workers: [
			{
				config: {
					...base.workers[0].config,
					manifest: singleModuleManifest(script),
				},
			},
		],
	});
	useDispose(mf);
	expect(await (await mf.dispatchFetch("http://localhost")).json()).toEqual({
		before: "repo",
		after: expect.stringContaining("disposed"),
	});
});

test("artifacts: listRefs and overloaded readTree work end-to-end through the Worker binding", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	const source = path.join(await useTmp(), "source");
	const created = await pushFixture(mf, source);
	const commit = (await git(["rev-parse", "HEAD"], source)).stdout.trim();

	// Push an annotated tag and an extra branch
	await git(["branch", "release"], source);
	await git(["tag", "-a", "v1.0.0", "-m", "v1 release"], source);
	await git(
		[
			"-c",
			`http.extraHeader=Authorization: Bearer ${created.token}`,
			"push",
			created.remote,
			"release",
			"refs/tags/v1.0.0",
		],
		source
	);

	// listRefs: default, prefix filter, pagination, and validation errors
	const allRefs = await rpc(mf, "listRefs", [], "Repo");
	expect(allRefs.head).toEqual({ target: "refs/heads/main", hash: commit });
	expect(allRefs.refs.map((r: { name: string }) => r.name)).toEqual([
		"refs/heads/main",
		"refs/heads/release",
		"refs/tags/v1.0.0",
	]);
	const tagRef = allRefs.refs.find(
		(r: { name: string }) => r.name === "refs/tags/v1.0.0"
	);
	expect(tagRef).toMatchObject({
		shortName: "v1.0.0",
		kind: "tag",
		peeledHash: commit,
	});

	const branchesPage1 = await rpc(
		mf,
		"listRefs",
		[{ prefix: "refs/heads/", limit: 1 }],
		"Repo"
	);
	expect(branchesPage1.refs).toHaveLength(1);
	expect(branchesPage1.cursor).toBeDefined();
	const branchesPage2 = await rpc(
		mf,
		"listRefs",
		[{ prefix: "refs/heads/", limit: 1, cursor: branchesPage1.cursor }],
		"Repo"
	);
	expect(branchesPage2.refs).toHaveLength(1);
	expect(branchesPage2.cursor).toBeUndefined();

	expect(
		await rpcFailure(mf, "listRefs", [{ prefix: "heads/" }], "Repo")
	).toMatchObject({ code: "INVALID_INPUT" });
	expect(
		await rpcFailure(mf, "listRefs", [{ limit: 101 }], "Repo")
	).toMatchObject({ code: "INVALID_INPUT" });

	// Overloaded readTree(opts?) vs readTree(hash)
	const rootListing = await rpc(mf, "readTree", [], "Repo");
	expect(rootListing).toMatchObject({
		path: "",
		truncated: false,
	});
	const recursiveListing = await rpc(
		mf,
		"readTree",
		[{ ref: "main", recursive: true }],
		"Repo"
	);
	expect(recursiveListing.entries).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ path: "hello.txt", type: "blob", size: 16 }),
		])
	);

	// readTree(commitHash) resolves commit -> tree; readTree(blobHash) throws INVALID_INPUT; readCommit(blobHash) returns null
	const commitTree = await rpc(mf, "readTree", [commit], "Repo");
	const directTree = await rpc(mf, "readTree", [rootListing.treeHash], "Repo");
	expect(commitTree).toEqual(directTree);

	const helloBlobHash = directTree.find(
		(entry: { name: string }) => entry.name === "hello.txt"
	).hash;
	expect(
		await rpcFailure(mf, "readTree", [helloBlobHash], "Repo")
	).toMatchObject({ code: "INVALID_INPUT" });
	expect(await rpc(mf, "readCommit", [helloBlobHash], "Repo")).toBeNull();
	expect(
		await rpcFailure(mf, "readTree", [{ path: "../escape" }], "Repo")
	).toMatchObject({ code: "INVALID_INPUT" });
	expect(
		await rpcFailure(mf, "readTree", [{ limit: 0 }], "Repo")
	).toMatchObject({ code: "INVALID_INPUT" });
	expect(
		await rpcFailure(mf, "readTree", [{ maxDepth: 65 }], "Repo")
	).toMatchObject({ code: "INVALID_INPUT" });
});

test("artifacts: local /content HTTP API serves CORS-enabled, Bearer-authenticated read routes", async ({
	expect,
}) => {
	const mf = new Miniflare(options());
	useDispose(mf);
	const source = path.join(await useTmp(), "source");
	const created = await pushFixture(mf, source);
	const commit = (await git(["rev-parse", "HEAD"], source)).stdout.trim();
	const treeHash = (
		await git(["rev-parse", "HEAD^{tree}"], source)
	).stdout.trim();
	const blobHash = (
		await git(["rev-parse", "HEAD:hello.txt"], source)
	).stdout.trim();

	await git(["tag", "-a", "v1.0.0", "-m", "v1 release"], source);
	await git(
		[
			"-c",
			`http.extraHeader=Authorization: Bearer ${created.token}`,
			"push",
			created.remote,
			"refs/tags/v1.0.0",
		],
		source
	);

	const readToken = await rpc(mf, "createToken", ["read", 3600], "Repo");
	const origin = new URL(created.remote).origin;
	const base = `${origin}/content/test/Repo`;

	// OPTIONS preflight
	const preflight = await fetch(`${base}/refs`, { method: "OPTIONS" });
	expect(preflight.status).toBe(204);
	expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
	expect(preflight.headers.get("access-control-allow-methods")).toBe(
		"GET, HEAD, OPTIONS"
	);
	expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();
	expect(preflight.headers.get("vary")).toContain("Authorization");
	await preflight.body?.cancel();

	// Read-only enforcement (405) with CORS headers
	const post = await fetch(`${base}/refs`, {
		method: "POST",
		headers: { Authorization: `Bearer ${created.token}` },
	});
	expect(post.status).toBe(405);
	expect(post.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
	expect(post.headers.get("access-control-allow-origin")).toBe("*");
	await post.body?.cancel();

	// Auth: missing header -> 401, Basic auth -> 401
	const missingAuth = await fetch(`${base}/refs`);
	expect(missingAuth.status).toBe(401);
	expect(missingAuth.headers.get("access-control-allow-origin")).toBe("*");
	await missingAuth.body?.cancel();

	const basic = await fetch(`${base}/refs`, {
		headers: {
			Authorization: `Basic ${Buffer.from(`x:${readToken.plaintext}`).toString("base64")}`,
		},
	});
	expect(basic.status).toBe(401);
	await basic.body?.cancel();

	// Missing repo returns 401 (same as invalid token) to avoid cross-origin repo enumeration
	const missingRepo = await fetch(`${origin}/content/test/absent-repo/refs`, {
		headers: { Authorization: "Bearer art_v2_x_invalid" },
	});
	expect(missingRepo.status).toBe(401);
	expect(missingRepo.headers.get("access-control-allow-origin")).toBe("*");
	await missingRepo.body?.cancel();

	const authHeaders = { Authorization: `Bearer ${readToken.plaintext}` };

	// 1. /refs
	const refsRes = await fetch(`${base}/refs?limit=10`, {
		headers: authHeaders,
	});
	expect(refsRes.status).toBe(200);
	expect(refsRes.headers.get("cache-control")).toBe("no-cache");
	expect(refsRes.headers.get("access-control-allow-origin")).toBe("*");
	const refsBody = (await refsRes.json()) as {
		success: boolean;
		result: {
			head: { target: string; hash: string };
			refs: Array<{ name: string; peeled_hash?: string }>;
		};
	};
	expect(refsBody.success).toBe(true);
	expect(refsBody.result.head).toEqual({
		target: "refs/heads/main",
		hash: commit,
	});
	expect(refsBody.result.refs).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				name: "refs/tags/v1.0.0",
				peeled_hash: commit,
			}),
		])
	);

	// 2. /log (mutable ref -> no-cache; commit SHA -> private immutable)
	const logBranch = await fetch(`${base}/log?ref=main`, {
		headers: authHeaders,
	});
	expect(logBranch.status).toBe(200);
	expect(logBranch.headers.get("cache-control")).toBe("no-cache");
	await logBranch.body?.cancel();

	const logSha = await fetch(`${base}/log?ref=${commit}`, {
		headers: authHeaders,
	});
	expect(logSha.status).toBe(200);
	expect(logSha.headers.get("cache-control")).toBe(
		"private, max-age=31536000, immutable"
	);
	await logSha.body?.cancel();

	// 3. /commit/:hash
	const commitRes = await fetch(`${base}/commit/${commit}`, {
		headers: authHeaders,
	});
	expect(commitRes.status).toBe(200);
	expect(commitRes.headers.get("cache-control")).toBe(
		"private, max-age=31536000, immutable"
	);
	expect(await commitRes.json()).toMatchObject({
		success: true,
		result: { hash: commit, treeHash },
	});

	// 4. /tree (with limit=1 -> X-Artifacts-Truncated: true + cursor pagination)
	const treePage1 = await fetch(`${base}/tree?ref=main&limit=1`, {
		headers: authHeaders,
	});
	expect(treePage1.status).toBe(200);
	expect(treePage1.headers.get("x-artifacts-truncated")).toBe("true");
	expect(treePage1.headers.get("cache-control")).toBe("no-cache");
	const treePage1Body = (await treePage1.json()) as {
		result: { tree_hash: string; truncated: boolean; entries: unknown[] };
		result_info?: { cursor?: string };
	};
	expect(treePage1Body.result.truncated).toBe(true);
	expect(treePage1Body.result_info?.cursor).toBeDefined();

	const treePage2 = await fetch(
		`${base}/tree?ref=main&limit=10&cursor=${encodeURIComponent(treePage1Body.result_info?.cursor ?? "")}`,
		{ headers: authHeaders }
	);
	expect(treePage2.status).toBe(200);
	expect(treePage2.headers.get("cache-control")).toBe(
		"private, max-age=31536000, immutable"
	);
	await treePage2.body?.cancel();

	// 5. /tree/:hash (tree ok, commit resolves to tree, blob -> 422)
	const treeByCommit = await fetch(`${base}/tree/${commit}`, {
		headers: authHeaders,
	});
	expect(treeByCommit.status).toBe(200);
	expect(treeByCommit.headers.get("cache-control")).toBe(
		"private, max-age=31536000, immutable"
	);
	await treeByCommit.body?.cancel();

	const treeByBlob = await fetch(`${base}/tree/${blobHash}`, {
		headers: authHeaders,
	});
	expect(treeByBlob.status).toBe(422);
	expect(await treeByBlob.json()).toMatchObject({
		success: false,
		errors: [{ code: 10100 }],
	});

	// 6. /blob/:hash (GET & HEAD)
	const blobRes = await fetch(`${base}/blob/${blobHash}`, {
		headers: authHeaders,
	});
	expect(blobRes.status).toBe(200);
	expect(blobRes.headers.get("content-type")).toBe("application/octet-stream");
	expect(blobRes.headers.get("cache-control")).toBe(
		"private, max-age=31536000, immutable"
	);
	expect(await blobRes.text()).toBe("hello artifacts\n");

	const blobHead = await fetch(`${base}/blob/${blobHash}`, {
		method: "HEAD",
		headers: authHeaders,
	});
	expect(blobHead.status).toBe(200);
	expect(blobHead.headers.get("content-length")).toBe("16");
	expect(await blobHead.text()).toBe("");

	// 7. /file
	const fileRes = await fetch(`${base}/file?ref=${commit}&path=hello.txt`, {
		headers: authHeaders,
	});
	expect(fileRes.status).toBe(200);
	expect(fileRes.headers.get("content-type")).toBe("application/octet-stream");
	expect(fileRes.headers.get("cache-control")).toBe(
		"private, max-age=31536000, immutable"
	);
	expect(await fileRes.text()).toBe("hello artifacts\n");

	// 8. /raw/:ref/:path (sniffed content type + security headers)
	const rawRes = await fetch(`${base}/raw/main/hello.txt`, {
		headers: authHeaders,
	});
	expect(rawRes.status).toBe(200);
	expect(rawRes.headers.get("content-type")).toBe("text/plain;charset=utf-8");
	expect(rawRes.headers.get("x-content-type-options")).toBe("nosniff");
	expect(rawRes.headers.get("content-security-policy")).toBe(
		"default-src 'none'; sandbox"
	);
	expect(rawRes.headers.get("cache-control")).toBe("no-cache");
	expect(await rawRes.text()).toBe("hello artifacts\n");

	// Unknown /content route returns JSON 404 + CORS
	const unknown = await fetch(`${base}/unknown`, { headers: authHeaders });
	expect(unknown.status).toBe(404);
	expect(unknown.headers.get("access-control-allow-origin")).toBe("*");
	expect(await unknown.json()).toMatchObject({
		success: false,
		errors: [{ code: 10200 }],
	});
});
