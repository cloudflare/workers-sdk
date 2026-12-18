import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { Miniflare } from "miniflare";
import { test } from "vitest";
import { GitClient, runGit } from "../../../src/plugins/artifacts/git-client";
import { startGitSidecar } from "../../../src/plugins/artifacts/git-sidecar";
import {
	acquireNamespaceOwnership,
	assertSupportedGitLayout,
	hasLiveExternalNamespaceOwner,
	NamespaceOwnedByOtherProcessError,
	repositoryDirectory,
	repositoryPath,
} from "../../../src/plugins/artifacts/storage";
import { singleModuleManifest, useDispose, useTmp } from "../../test-shared";

const namespace = "namespace-with-a-long-name-for-platform-testing";

test("artifacts: repository paths are compact, deterministic and namespace-scoped", ({
	expect,
}) => {
	const directory = repositoryDirectory(namespace, "repo");
	expect(directory).toMatch(/^[0-9a-f]{32}\.git$/);
	expect(repositoryDirectory(namespace, "repo")).toBe(directory);
	expect(repositoryDirectory("other", "repo")).not.toBe(directory);
	expect(repositoryDirectory(namespace, "other")).not.toBe(directory);
	expect(repositoryDirectory("ab", "c")).not.toBe(
		repositoryDirectory("a", "bc")
	);
	expect(repositoryDirectory("../namespace", "../repo")).toMatch(
		/^[0-9a-f]{32}\.git$/
	);
});

test("artifacts: sidecar rejects legacy storage without removing it", async ({
	expect,
}) => {
	const root = await useTmp();
	const legacy = path.join(root, "a".repeat(64));
	await mkdir(legacy);
	await writeFile(path.join(legacy, "sentinel"), "preserve me");
	await expect(startGitSidecar(root)).rejects.toThrow(
		/older draft layout.*Back up/
	);
	expect(await readFile(path.join(legacy, "sentinel"), "utf8")).toBe(
		"preserve me"
	);
});

test("artifacts: restart removes interrupted creation and import staging", async ({
	expect,
}) => {
	const root = await useTmp();
	const creating = await mkdtemp(path.join(root, ".artifacts-stage-"));
	const importing = await mkdtemp(path.join(root, ".artifacts-import-"));
	await writeFile(path.join(creating, "partial"), "private data");
	await writeFile(path.join(importing, "partial"), "private data");
	const unrelated = path.join(root, "unrelated");
	await mkdir(unrelated);
	await writeFile(path.join(unrelated, "keep"), "keep me");

	const sidecar = await startGitSidecar(root);
	try {
		expect(await readdir(root)).toEqual(["unrelated"]);
		expect(await readFile(path.join(unrelated, "keep"), "utf8")).toBe(
			"keep me"
		);
	} finally {
		await sidecar.close();
	}
});

test("artifacts: legacy metadata layout is detected without resetting it", async ({
	expect,
}) => {
	const root = await useTmp();
	const id = createHash("sha256").update(namespace).digest("hex").slice(0, 32);
	const metadata = path.join(root, "artifacts", id, "metadata");
	const legacy = path.join(metadata, `artifacts-${id}`);
	await mkdir(legacy, { recursive: true });
	await writeFile(path.join(legacy, "sentinel"), "preserve me");
	await expect(assertSupportedGitLayout(metadata)).rejects.toThrow(
		/older draft layout.*Back up/
	);
	expect(await readFile(path.join(legacy, "sentinel"), "utf8")).toBe(
		"preserve me"
	);
});

test("artifacts: namespace metadata and Git data survive restart under paths with spaces", async ({
	expect,
}) => {
	const root = path.join(await useTmp(), "development project");
	const config = {
		name: "test",
		compatibilityDate: "2026-09-03",
		env: {
			REPOS: { type: "artifacts" as const, namespace, dev: { remote: false } },
		},
		manifest: singleModuleManifest(
			`export default { fetch() { return new Response("ok"); } };`
		),
	};
	type Bindings = {
		REPOS: {
			create(
				name: string
			): Promise<{ id: string; remote: string; token: string }>;
			get(name: string): Promise<{ info(): Promise<{ id: string }> }>;
		};
	};
	const options = {
		cf: false as const,
		resourcePersistencePath: root,
		workers: [{ config }],
	};
	const first = new Miniflare(options);
	useDispose(first);
	const { REPOS } = await first.getBindings<Bindings>();
	const created = await REPOS.create("repo");
	const id = created.id;
	await first.dispose();

	const second = new Miniflare(options);
	useDispose(second);
	const restarted = await second.getBindings<Bindings>();
	expect(await (await restarted.REPOS.get("repo")).info()).toMatchObject({
		id,
	});
	const namespaces = await readdir(path.join(root, "artifacts"));
	expect(namespaces).toHaveLength(1);
	const persisted = path.join(root, "artifacts", namespaces[0]);
	expect(await readdir(path.join(persisted, "git"))).toEqual([
		repositoryDirectory(namespace, "repo"),
	]);
	expect(
		(await readdir(path.join(persisted, "metadata"))).length
	).toBeGreaterThan(0);
});

test("artifacts: long Git storage roots can initialize and repack repositories", async ({
	expect,
}) => {
	const workspace = await useTmp();
	const root = path.join(workspace, "project with spaces " + "x".repeat(32));
	const sidecar = await startGitSidecar(root);
	try {
		const response = await fetch(
			`http://${sidecar.address}/__local_artifacts__`,
			{
				method: "POST",
				headers: { "X-Local-Artifacts-Backend": sidecar.secret },
				body: JSON.stringify({
					action: "create",
					namespace,
					name: "repo",
					generation: "test-generation",
				}),
			}
		);
		const body = await response.text();
		expect(response.status, body).toBe(200);
		const repository = repositoryPath(root, namespace, "repo");
		const source = path.join(workspace, "source");
		await runGit(["init", "--initial-branch=main", source]);
		await writeFile(path.join(source, "README"), "long-path regression\n");
		await runGit(["-C", source, "add", "README"]);
		await runGit([
			"-C",
			source,
			"-c",
			"user.name=Test",
			"-c",
			"user.email=test@example.com",
			"commit",
			"-m",
			"fixture",
		]);
		await runGit(["-C", source, "push", repository, "main"]);
		await runGit(["-C", repository, "repack", "-ad"]);
		expect(
			(await readdir(path.join(repository, "objects", "pack"))).some((file) =>
				file.endsWith(".pack")
			)
		).toBe(true);
		expect(await new GitClient(repository).generation()).toBe(
			"test-generation"
		);
	} finally {
		await sidecar.close();
	}
});

test("artifacts: namespace ownership lease serializes concurrent callers, reclaims stale locks, and protects successors", async ({
	expect,
}) => {
	const persist = await useTmp();
	const ownerPath = path.join(persist, "owner.json");

	// Corrupt owner.json is reclaimed cleanly.
	await writeFile(ownerPath, "{not valid json");
	const first = await acquireNamespaceOwnership(persist, "owner-1", {
		namespace: "default",
	});
	expect(await hasLiveExternalNamespaceOwner(persist, "owner-2")).toBe(true);
	expect(await hasLiveExternalNamespaceOwner(persist, "owner-1")).toBe(false);

	// Concurrent second owner fails with PID and lock path in the error.
	await expect(
		acquireNamespaceOwnership(persist, "owner-2", { namespace: "default" })
	).rejects.toThrow(NamespaceOwnedByOtherProcessError);
	await expect(
		acquireNamespaceOwnership(persist, "owner-2", { namespace: "default" })
	).rejects.toThrow(new RegExp(`PID ${process.pid}.*owner\\.json`));

	// waitTimeoutMs waits for a short-lived holder to release.
	const waiting = acquireNamespaceOwnership(persist, "owner-2", {
		namespace: "default",
		waitTimeoutMs: 1_000,
	});
	setTimeout(() => {
		void first.release();
	}, 50);
	const second = await waiting;

	// A second release on the superseded first lease leaves the successor's lock intact.
	await first.release();
	expect(await hasLiveExternalNamespaceOwner(persist, "owner-3")).toBe(true);

	// Binding a live port keeps the lock alive; closing that port makes it stale
	// even while the same PID is still running (covering PID reuse after reboot).
	const server = createServer();
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve())
	);
	const address = server.address();
	const port = typeof address === "object" && address ? address.port : 0;
	await second.setPort(port);
	expect(await hasLiveExternalNamespaceOwner(persist, "owner-3")).toBe(true);

	await new Promise<void>((resolve, reject) =>
		server.close((error) => (error ? reject(error) : resolve()))
	);
	expect(await hasLiveExternalNamespaceOwner(persist, "owner-3")).toBe(false);

	// Concurrent reclaimers racing over the stale lock produce exactly one winner.
	const settled = await Promise.allSettled([
		acquireNamespaceOwnership(persist, "owner-a", { namespace: "default" }),
		acquireNamespaceOwnership(persist, "owner-b", { namespace: "default" }),
		acquireNamespaceOwnership(persist, "owner-c", { namespace: "default" }),
	]);
	const winners = settled.filter(
		(
			result
		): result is PromiseFulfilledResult<
			Awaited<ReturnType<typeof acquireNamespaceOwnership>>
		> => result.status === "fulfilled"
	);
	const losers = settled.filter((result) => result.status === "rejected");
	expect(winners).toHaveLength(1);
	expect(losers).toHaveLength(2);
	await winners[0].value.release();

	// Releasing the stale `second` lease after `winners[0]` acquired does not
	// fail or interfere with a subsequent owner.
	await second.release();
	const finalLease = await acquireNamespaceOwnership(persist, "owner-final", {
		namespace: "default",
	});
	await finalLease.release();
});
