import { execFileSync } from "node:child_process";
import { describe, it } from "vitest";
import { mockConsoleMethods } from "../../../packages/workers-utils/src/test-helpers/mock";
import { runInTempDir } from "../../../packages/workers-utils/src/test-helpers/run-in-tmp";
import {
	beforePreparation,
	dispatchPublication,
	recordCandidate,
	runCandidateCommand,
	verifyPublication,
} from "../release-candidate";
import type { VersionPR } from "../release-candidate";

const repository = "cloudflare/workers-sdk";
const base = "a".repeat(40);
const head = "b".repeat(40);
const later = "c".repeat(40);
const squash = "d".repeat(40);
const tag = `workers-sdk-candidates/42/${head}`;

function setup() {
	const pr: VersionPR = {
		number: 42,
		state: "open",
		draft: true,
		user: { login: "workers-devprod" },
		base: { ref: "main" },
		head: {
			sha: head,
			ref: "changeset-release/main",
			repo: { full_name: repository },
		},
		body: "Changesets will update this PR automatically.\n\n# Releases\n\n## wrangler@1.2.3",
		merged_at: null,
		merge_commit_sha: null,
	};
	const commit = {
		author: pr.user,
		committer: { login: "web-flow" },
		parents: [{ sha: base }],
		commit: {
			message: "Version Packages (prepare 123/2)",
			verification: { verified: true },
			tree: { sha: "generated" },
		},
	};
	const run = {
		head_sha: base,
		head_branch: "main",
		path: ".github/workflows/prepare-release.yml",
		event: "workflow_dispatch",
		conclusion: "success",
	};
	const reviews = ["maintainer", "ant-approval-bot"].map((login, id) => ({
		id,
		user: { login },
		state: "APPROVED",
		commit_id: head,
	}));
	const refs = new Map<string, string>();
	const writes: { path: string; body: Record<string, string> }[] = [];
	const workflows = [
		{ path: ".github/workflows/changesets.yml" },
		{ path: run.path },
	];
	const fetchImpl: typeof fetch = async (input, init) => {
		const url = new URL(String(input));
		const path = url.pathname.slice(`/repos/${repository}/`.length);
		if (init?.body) {
			const body = JSON.parse(String(init.body)) as Record<string, string>;
			writes.push({ path, body });
			if (path === "git/refs") {
				refs.set(body.ref.slice("refs/tags/".length), body.sha);
			}
			return new Response(null, { status: 204 });
		}
		if (path.startsWith("git/ref/tags/")) {
			const sha = refs.get(path.slice("git/ref/tags/".length));
			return sha
				? Response.json({ object: { sha, type: "commit" } })
				: new Response(null, { status: 404 });
		}
		switch (path) {
			case "pulls":
				return Response.json(
					url.searchParams.get("state") === pr.state ? [pr] : []
				);
			case "pulls/42":
				return Response.json(pr);
			case "pulls/42/reviews":
				return Response.json(reviews);
			case `commits/${head}`:
				return Response.json(commit);
			case "actions/runs/123/attempts/2":
				return Response.json(run);
			case "contents/.github/workflows":
				return Response.json(workflows);
			case `compare/${base}...${later}`:
				return Response.json({ status: "ahead" });
			case `compare/${squash}...${later}`:
				return Response.json({ status: "behind" });
			default:
				throw new Error(`Unexpected request: ${path}`);
		}
	};
	const context = {
		apiUrl: "https://api.example.com",
		repository,
		token: "test-token",
		sha: base,
		fetchImpl,
	};
	function merge() {
		pr.draft = false;
		pr.state = "closed";
		pr.merged_at = "2026-12-15T12:00:00Z";
		pr.merge_commit_sha = squash;
		refs.set(tag, head);
	}
	return { context, pr, commit, refs, reviews, run, writes, merge, workflows };
}

describe("release candidate workflow outputs", () => {
	const std = mockConsoleMethods();
	runInTempDir();

	it("requests a draft conversion only for a ready PR", async ({ expect }) => {
		const { context, pr } = setup();
		await runCandidateCommand(context, ["prepare"]);
		expect(std.getAndClearOut()).toBe("");
		pr.draft = false;
		await runCandidateCommand(context, ["prepare"]);
		expect(std.out).toBe("draft=42");
	});

	it("emits the recorded head after verifying the local Git tree", async ({
		expect,
	}) => {
		const { context, commit } = setup();
		execFileSync("git", ["init", "--quiet"]);
		commit.commit.tree.sha = execFileSync("git", ["write-tree"], {
			encoding: "utf8",
		}).trim();
		await runCandidateCommand(context, ["record", "42", "123/2"]);
		expect(std.out).toBe(`head=${head}`);
	});

	it("emits the squash SHA only for a verified, unpublished candidate", async ({
		expect,
	}) => {
		const { context, merge, refs } = setup();
		merge();
		const release = { ...context, sha: head };
		await runCandidateCommand(release, ["verify", tag]);
		expect(std.getAndClearOut()).toBe(`merge=${squash}`);
		refs.set(`workers-sdk-published/${head}`, squash);
		await runCandidateCommand(release, ["verify", tag]);
		expect(std.out).toBe("");
	});
});

describe("Prepare Release", () => {
	it("refreshes the same PR, dismisses stale approvals and preserves the release notes", async ({
		expect,
	}) => {
		const { context, reviews, writes } = setup();
		expect((await beforePreparation({ ...context, sha: later }))?.number).toBe(
			42
		);
		reviews[0].commit_id = "old";
		await recordCandidate(context, 42, "123/2", "generated");
		expect(writes.map(({ path }) => path)).toEqual([
			"pulls/42/reviews/0/dismissals",
			"pulls/42",
			"git/refs",
		]);
		const { body } = writes[1].body;
		expect(body).toContain(head);
		expect(body).toContain(`/compare/${base}...main`);
		expect(body).toContain("# Releases\n\n## wrangler@1.2.3");
		expect(body).not.toContain("update this PR automatically");
		expect(writes[2].body).toEqual({ ref: `refs/tags/${tag}`, sha: head });
	});

	it.for(["parent", "tree", "run", "signature", "draft"])(
		"cannot record an unexpected %s",
		async (field, { expect }) => {
			const { context, pr, commit, writes } = setup();
			if (field === "parent") {
				commit.parents[0].sha = later;
			}
			if (field === "tree") {
				commit.commit.tree.sha = "different";
			}
			if (field === "run") {
				commit.commit.message = "Version Packages (prepare 123/1)";
			}
			if (field === "signature") {
				commit.commit.verification.verified = false;
			}
			if (field === "draft") {
				pr.draft = false;
			}
			await expect(
				recordCandidate(context, 42, "123/2", "generated")
			).rejects.toThrow();
			expect(writes).toEqual([]);
		}
	);

	it("permits the first preparation after the old workflow", async ({
		expect,
	}) => {
		const { context, merge, workflows } = setup();
		merge();
		workflows.pop();
		await expect(
			beforePreparation({ ...context, sha: squash })
		).resolves.toBeUndefined();
	});
});

describe("Publish Version Packages", () => {
	it.for(["@main", "@refs/heads/main"])(
		"accepts a workflow path qualified with %s",
		async (suffix, { expect }) => {
			const { context, merge, run } = setup();
			merge();
			run.path += suffix;
			await expect(
				verifyPublication({ ...context, sha: head }, 42)
			).resolves.toEqual({ merge: squash, tag });
		}
	);

	it("dispatches the tested A+B tag even when C landed before the squash", async ({
		expect,
	}) => {
		const { context, pr, merge, writes } = setup();
		await recordCandidate(context, 42, "123/2", "generated");
		Object.assign(pr.base, { sha: later });
		merge();
		await dispatchPublication(
			{ ...context, sha: later, mergeSha: squash },
			pr.number,
			head
		);
		expect(writes.at(-1)).toEqual({
			path: "actions/workflows/changesets.yml/dispatches",
			body: { ref: tag },
		});
		await expect(
			verifyPublication({ ...context, sha: later }, 42)
		).rejects.toThrow("merged Version Packages head");
		await expect(
			verifyPublication({ ...context, sha: squash }, 42)
		).rejects.toThrow("merged Version Packages head");
	});

	it.for([
		"unmerged",
		"fork",
		"author",
		"branch",
		"base",
		"tag",
		"workflow",
		"workflow ref",
		"workflow tag",
		"workflow branch",
		"cutoff",
		"failed",
		"review",
		"superseded approval",
		"codeowners",
	])("does not dispatch on a mismatched %s", async (field, { expect }) => {
		const { context, pr, refs, run, reviews, merge, writes } = setup();
		merge();
		if (field === "unmerged") {
			pr.merged_at = null;
		}
		if (field === "fork") {
			pr.head.repo.full_name = "fork/workers-sdk";
		}
		if (field === "author") {
			pr.user.login = "user";
		}
		if (field === "branch") {
			pr.head.ref = "topic";
		}
		if (field === "base") {
			pr.base.ref = "other";
		}
		if (field === "tag") {
			refs.set(tag, later);
		}
		if (field === "workflow") {
			run.path = ".github/workflows/other.yml";
		}
		if (field === "workflow ref") {
			run.path += "@other";
		}
		if (field === "workflow tag") {
			run.path += "@refs/tags/main";
		}
		if (field === "workflow branch") {
			run.path += "@refs/heads/main";
			run.head_branch = "other";
		}
		if (field === "cutoff") {
			run.head_sha = later;
		}
		if (field === "failed") {
			run.conclusion = "failure";
		}
		if (field === "review") {
			reviews[0].commit_id = "old";
		}
		if (field === "superseded approval") {
			reviews.push({ ...reviews[0], id: 2, state: "CHANGES_REQUESTED" });
		}
		if (field === "codeowners") {
			reviews[1].state = "DISMISSED";
		}
		await expect(
			dispatchPublication({ ...context, mergeSha: squash }, 42, head)
		).rejects.toThrow();
		expect(writes).toEqual([]);
	});

	it("blocks later preparations until publication succeeds, not retries of the same head", async ({
		expect,
	}) => {
		const { context, merge, refs } = setup();
		merge();
		const next = { ...context, sha: squash };
		const retry = { ...context, sha: head };
		await expect(beforePreparation(next)).rejects.toThrow(
			"Finish publishing #42"
		);
		await expect(verifyPublication(retry, 42)).resolves.toEqual({
			merge: squash,
			tag,
		});
		refs.set(`workers-sdk-published/${head}`, squash);
		await expect(verifyPublication(retry, 42)).resolves.toBeUndefined();
		await expect(beforePreparation(next)).resolves.toBeUndefined();
		await expect(beforePreparation({ ...context, sha: later })).rejects.toThrow(
			"Outdated snapshot"
		);
	});
});
