import { execFileSync } from "node:child_process";
import { describe, it, vi } from "vitest";
import { mockConsoleMethods } from "../../../packages/workers-utils/src/test-helpers/mock";
import { runInTempDir } from "../../../packages/workers-utils/src/test-helpers/run-in-tmp";
import { mergeDailyRelease } from "../merge-release";
import {
	beforePreparation,
	dispatchPublication,
	recordCandidate,
	runCandidateCommand,
	verifyPublication,
} from "../release-candidate";
import { checkReleaseGates, reviewDailyRelease } from "../release-review";
import type { VersionPR } from "../release-candidate";

const repository = "cloudflare/workers-sdk";
const base = "a".repeat(40);
const head = "b".repeat(40);
const later = "c".repeat(40);
const squash = "d".repeat(40);
const tag = `workers-sdk-candidates/42/${head}`;

function setup(attempt = 2) {
	const pr: VersionPR = {
		number: 42,
		state: "open",
		draft: true,
		labels: [],
		mergeable: true as boolean | null,
		mergeable_state: "clean",
		auto_merge: null,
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
			message: `Version Packages (prepare 123/${attempt})`,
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
	const required = [
		"Tests",
		"Checks",
		"Check",
		"Wrangler E2E",
		"Wrangler Starters",
		"Vite Plugin E2E (Linux)",
		"Vite Plugin Playground (ubuntu-latest, vite-8)",
		"Local Explorer UI E2E",
	].map((name) => ({ context: name, integration_id: 15368 }));
	const checks = required.map((rule) => ({
		name: rule.context,
		app: { id: rule.integration_id },
		head_sha: head,
		status: "completed",
		conclusion: rule.context === "Check" ? "skipped" : "success",
	}));
	const approvalRule = {
		require_code_owner_review: true,
		required_approving_review_count: 1,
	};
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
			case "rules/branches/main":
				return Response.json([
					{
						type: "pull_request",
						parameters: approvalRule,
					},
					{
						type: "required_status_checks",
						parameters: { required_status_checks: required },
					},
				]);
			case `commits/${head}/check-runs`: {
				const start = (Number(url.searchParams.get("page")) - 1) * 100;
				return Response.json({
					check_runs: checks.slice(start, start + 100),
					total_count: checks.length,
				});
			}
			case `commits/${head}`:
				return Response.json(commit);
			case `actions/runs/123/attempts/${attempt}`:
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
	return {
		context,
		approvalRule,
		pr,
		commit,
		refs,
		reviews,
		run,
		writes,
		merge,
		workflows,
		required,
		checks,
	};
}

describe("release candidate workflow outputs", () => {
	const std = mockConsoleMethods();
	runInTempDir();

	it("requests a draft conversion only for a ready PR", async ({ expect }) => {
		const { context, pr } = setup();
		await runCandidateCommand(context, ["prepare"]);
		expect(std.getAndClearOut()).toBe("prepare=true");
		pr.draft = false;
		await runCandidateCommand(context, ["prepare"]);
		expect(std.out).toBe("prepare=true\ndraft=42");
	});

	it("emits no preparation or draft output for a held daily release", async ({
		expect,
	}) => {
		const { context, pr } = setup();
		pr.draft = false;
		pr.labels.push({ name: "release:hold" });
		await runCandidateCommand(context, ["prepare", "schedule"]);
		expect(std.out).toBe("");
		expect(std.err).toContain("on hold");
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
		expect(
			(await beforePreparation({ ...context, sha: later })).open?.number
		).toBe(42);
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

	it("refreshes yesterday's PR unless a maintainer holds it", async ({
		expect,
	}) => {
		const { context, pr, writes } = setup();
		const next = { ...context, sha: later };
		await expect(beforePreparation(next, "schedule")).resolves.toEqual({
			prepare: true,
			open: pr,
		});
		pr.labels.push({ name: "release:hold" });
		await expect(beforePreparation(next, "schedule")).resolves.toEqual({
			prepare: false,
			open: pr,
		});
		await expect(beforePreparation(next, "workflow_dispatch")).resolves.toEqual(
			{ prepare: true, open: pr }
		);
		expect(writes).toEqual([]);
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
		).resolves.toEqual({ prepare: true, open: undefined });
	});
});

function daily(attempt = 2) {
	const fixture = setup(attempt);
	fixture.pr.draft = false;
	fixture.run.event = "schedule";
	fixture.refs.set(tag, head);
	fixture.reviews.length = 0;
	const loadDiff = vi.fn(() => ({ changesets: 2, packages: 3 }));
	return { ...fixture, loadDiff, target: { number: fixture.pr.number, head } };
}

describe("daily release recommendation", () => {
	const std = mockConsoleMethods();

	it("reports on the exact scheduled candidate, reads all check pages, and makes no writes", async ({
		expect,
	}) => {
		const { context, checks, loadDiff, writes, target } = daily();
		checks.unshift(
			...Array.from({ length: 100 }, () => ({
				...checks[0],
				name: "unrelated",
			}))
		);
		await expect(
			reviewDailyRelease(context, "123/2", loadDiff)
		).resolves.toEqual(target);
		expect(loadDiff).toHaveBeenCalledWith(base, head, expect.any(Number));
		expect(writes).toEqual([]);
	});

	it.for([
		{ status: 502, delay: 60_000 },
		{ status: 429, headers: { "retry-after": "120" }, delay: 120_000 },
		{ status: 403, headers: { "retry-after": "120" }, delay: 120_000 },
		{ status: 403, delay: undefined },
		{ status: 429, headers: { "retry-after": "3601" }, delay: undefined },
	])(
		"retries only transient gate reads within the deadline ($status)",
		async ({ status, headers, delay }, { expect }) => {
			const { context, loadDiff, target, writes } = daily();
			const fetchImpl = context.fetchImpl;
			const wait = vi.fn().mockResolvedValue(undefined);
			let failed = false;
			context.fetchImpl = (input, init) => {
				if (!failed && String(input).includes("/rules/branches/main")) {
					failed = true;
					return Promise.resolve(new Response(null, { status, headers }));
				}
				return fetchImpl(input, init);
			};
			const result = reviewDailyRelease(context, "123/2", loadDiff, wait);
			if (delay === undefined) {
				await expect(result).rejects.toThrow(`HTTP ${status}`);
				expect(wait).not.toHaveBeenCalled();
			} else {
				await expect(result).resolves.toEqual(target);
				expect(wait).toHaveBeenCalledExactlyOnceWith(delay);
			}
			expect(writes).toEqual([]);
		}
	);

	it.for([
		{ path: "/pulls?", status: 502 },
		{ path: "/pulls?", status: 401 },
		{ path: "/actions/runs/123/attempts/2" },
		{ path: "/rules/branches/main" },
	])(
		"handles transient reads at $path",
		async ({ path, status }, { expect }) => {
			const { context, loadDiff, target, writes } = daily();
			const fetchImpl = context.fetchImpl;
			const wait = vi.fn().mockResolvedValue(undefined);
			let failures = 0;
			context.fetchImpl = async (input, init) => {
				if (String(input).includes(path) && failures < 2) {
					failures++;
					if (status !== undefined) {
						return new Response(null, { status });
					}
					throw new TypeError("fetch failed");
				}
				return fetchImpl(input, init);
			};

			const result = reviewDailyRelease(context, "123/2", loadDiff, wait);
			if (status === 401) {
				await expect(result).rejects.toThrow("HTTP 401");
				expect(wait).not.toHaveBeenCalled();
				expect(loadDiff).not.toHaveBeenCalled();
			} else {
				await expect(result).resolves.toEqual(target);
				expect(wait.mock.calls).toEqual([[60_000], [120_000]]);
				expect(loadDiff).toHaveBeenCalledExactlyOnceWith(
					base,
					head,
					expect.any(Number)
				);
			}
			expect(writes).toEqual([]);
		}
	);

	it.for(["diff", "gate"])(
		"does not recommend a candidate after the deadline expires during the %s",
		async (phase, { expect }) => {
			const { context, loadDiff } = daily();
			const fetchImpl = context.fetchImpl;
			const wait = vi.fn().mockResolvedValue(undefined);
			context.fetchImpl = (input, init) => {
				expect(init?.signal).toBeInstanceOf(AbortSignal);
				if (phase === "gate" && String(input).endsWith("/pulls/42")) {
					vi.advanceTimersByTime(3_600_000);
				}
				return fetchImpl(input, init);
			};
			if (phase === "diff") {
				loadDiff.mockImplementation(() => {
					vi.advanceTimersByTime(3_600_000);
					return { changesets: 2, packages: 3 };
				});
			}

			vi.useFakeTimers({ toFake: ["performance"] });
			try {
				await expect(
					reviewDailyRelease(context, "123/2", loadDiff, wait)
				).rejects.toThrow(/Timed out waiting/);
				expect(wait).not.toHaveBeenCalled();
				expect(std.out).not.toContain("Would approve");
			} finally {
				vi.useRealTimers();
			}
		}
	);

	it.for(["manual", "held", "closed", "earlier attempt"])(
		"never recommends a %s candidate",
		async (reason, { expect }) => {
			const { context, run, pr, loadDiff, writes } = daily();
			if (reason === "manual") {
				run.event = "workflow_dispatch";
				await expect(
					reviewDailyRelease(context, "123/2", loadDiff)
				).rejects.toThrow("daily preparation");
			} else {
				if (reason === "held") {
					pr.labels.push({ name: "Release:Hold" });
				}
				if (reason === "closed") {
					pr.state = "closed";
				}
				await expect(
					reviewDailyRelease(
						context,
						reason === "earlier attempt" ? "123/1" : "123/2",
						loadDiff
					)
				).resolves.toBeUndefined();
			}
			expect(loadDiff).not.toHaveBeenCalled();
			expect(writes).toEqual([]);
		}
	);

	it.for(["Wrangler E2E", "Wrangler Starters"])(
		"requires the aggregate %s gate, not individual shards",
		async (gate, { expect }) => {
			const { context, required, target } = daily();
			const index = required.findIndex(({ context: name }) => name === gate);
			expect(index).toBeGreaterThanOrEqual(0);
			required[index].context = `${gate} (Linux, shard 1/8)`;
			await expect(checkReleaseGates(context, target)).rejects.toThrow(
				`Missing required release gate: ${gate}`
			);
		}
	);

	it.for(["missing", "pending", "wrong SHA", "wrong app"])(
		"waits for a %s check instead of assuming success",
		async (reason, { expect }) => {
			const { context, checks, target } = daily();
			switch (reason) {
				case "missing":
					checks.shift();
					break;
				case "pending":
					checks[0].status = "queued";
					break;
				case "wrong SHA":
					checks[0].head_sha = later;
					break;
				case "wrong app":
					checks[0].app.id = 1;
					break;
			}
			await expect(checkReleaseGates(context, target)).resolves.toMatchObject({
				pending: ["Tests"],
			});
		}
	);

	it.for(["failure", "cancelled", "skipped", "neutral"])(
		"rejects %s for required CI even if another check has passed",
		async (conclusion, { expect }) => {
			const { context, checks, target } = daily();
			checks.push({ ...checks[0], conclusion });
			await expect(checkReleaseGates(context, target)).rejects.toThrow(
				`Tests: ${conclusion}`
			);
		}
	);

	it.for([
		"draft",
		"conflict",
		"refresh",
		"hold",
		"review",
		"removed E2E rule",
	])(
		"blocks on a %s discovered after verifying the diff",
		async (reason, { expect }) => {
			const { context, pr, reviews, required, target } = daily();
			switch (reason) {
				case "draft":
					pr.draft = true;
					break;
				case "conflict":
					pr.mergeable = false;
					break;
				case "refresh":
					pr.head.sha = later;
					break;
				case "hold":
					pr.labels.push({ name: "release:hold" });
					break;
				case "review":
					reviews.push({
						id: 9,
						user: { login: "maintainer" },
						state: "CHANGES_REQUESTED",
						commit_id: head,
					});
					break;
				case "removed E2E rule":
					required.pop();
					break;
			}
			await expect(checkReleaseGates(context, target)).rejects.toThrow();
		}
	);
});

function automatic(mergeResult = Response.json({ merged: true })) {
	const fixture = daily(1);
	fixture.approvalRule.required_approving_review_count = 2;
	const { context, reviews, loadDiff, target } = fixture;
	const approval = {
		id: 25,
		state: "APPROVED",
		user: { login: "release-bot" },
		commit_id: head,
	};
	const owner = { ...approval, id: 26, user: { login: "ant-approval-bot" } };
	const wait = vi.fn(async () => {
		reviews.push(owner);
	});
	const api = context.fetchImpl;
	context.fetchImpl = async (input, init) => {
		const response = await api(input, init);
		const auth = new Headers(init?.headers).get("Authorization");
		if (auth !== `Bearer ${init?.body ? "write-token" : context.token}`) {
			throw new Error("Incorrect API identity");
		}
		if (init?.method === "POST" && String(input).endsWith("/reviews")) {
			reviews.push(approval);
			return Response.json(approval);
		}
		if (init?.method === "PUT" && String(input).endsWith("/merge")) {
			return mergeResult;
		}
		return response;
	};
	function approveAndMerge() {
		return mergeDailyRelease(context, "123/1", target, {
			token: "write-token",
			loadDiff,
			wait,
		});
	}
	return { ...fixture, approval, owner, wait, approveAndMerge };
}

describe("automatic daily release", () => {
	it("leaves preparation reruns for a maintainer even after a positive report", async ({
		expect,
	}) => {
		const { context, target, loadDiff, writes } = daily(2);
		await expect(
			reviewDailyRelease(context, "123/2", loadDiff)
		).resolves.toEqual(target);
		await expect(
			mergeDailyRelease(context, "123/2", target, {
				token: "write-token",
				loadDiff,
			})
		).rejects.toThrow("first preparation attempt");
		expect(writes).toEqual([]);
	});

	it("revalidates, approves the exact commit and waits for Codeowners before a SHA-bound squash", async ({
		expect,
	}) => {
		const { approveAndMerge, loadDiff, wait, writes } = automatic();
		await approveAndMerge();
		expect(loadDiff).toHaveBeenCalledWith(base, head);
		expect(wait).toHaveBeenCalledTimes(1);
		expect(writes).toEqual([
			{
				path: "pulls/42/reviews",
				body: {
					event: "APPROVE",
					commit_id: head,
					body: expect.stringContaining(head),
				},
			},
			{ path: "pulls/42/merge", body: { sha: head, merge_method: "squash" } },
		]);
	});

	it("does not approve if GitHub would accept Codeowners as the sole approval", async ({
		expect,
	}) => {
		const { approvalRule, approveAndMerge, writes } = automatic();
		approvalRule.required_approving_review_count = 1;
		await expect(approveAndMerge()).rejects.toThrow(
			"require at least two approvals"
		);
		expect(writes).toEqual([]);
	});

	it("waits for GitHub to compute mergeability before approving", async ({
		expect,
	}) => {
		const { pr, approveAndMerge, wait, writes } = automatic();
		pr.mergeable = null;
		wait.mockImplementationOnce(async () => {
			expect(writes).toEqual([]);
			pr.mergeable = true;
		});
		await approveAndMerge();
		expect(wait).toHaveBeenCalledTimes(2);
		expect(writes.map(({ path }) => path)).toEqual([
			"pulls/42/reviews",
			"pulls/42/merge",
		]);
	});

	it("stops without approving if GitHub does not compute mergeability", async ({
		expect,
	}) => {
		const { pr, approveAndMerge, wait, writes } = automatic();
		pr.mergeable = null;
		wait.mockResolvedValue(undefined);
		await expect(approveAndMerge()).rejects.toThrow(
			"Timed out waiting for GitHub to compute mergeability"
		);
		expect(wait).toHaveBeenCalledTimes(4);
		expect(writes).toEqual([]);
	});

	it("rechecks holds while waiting for GitHub to compute mergeability", async ({
		expect,
	}) => {
		const { pr, approveAndMerge, wait, writes } = automatic();
		pr.mergeable = null;
		wait.mockImplementationOnce(async () => {
			pr.labels.push({ name: "release:hold" });
		});
		await expect(approveAndMerge()).rejects.toThrow("release:hold");
		expect(writes).toEqual([]);
	});

	it.for([
		"manual",
		"failed preparation",
		"hold",
		"new target",
		"unexpected diff",
		"pending CI",
		"native auto-merge",
	])(
		"makes no writes on %s after a positive recommendation",
		async (reason, { expect }) => {
			const { pr, run, target, loadDiff, checks, approveAndMerge, writes } =
				automatic();
			switch (reason) {
				case "manual":
					run.event = "workflow_dispatch";
					break;
				case "failed preparation":
					run.conclusion = "failure";
					break;
				case "hold":
					pr.labels.push({ name: "release:hold" });
					break;
				case "new target":
					target.head = later;
					break;
				case "unexpected diff":
					loadDiff.mockImplementation(() => {
						throw new Error("Unexpected dependency change");
					});
					break;
				case "pending CI":
					checks[0].status = "in_progress";
					break;
				case "native auto-merge":
					pr.auto_merge = { merge_method: "squash" };
					break;
			}
			await expect(approveAndMerge()).rejects.toThrow();
			expect(writes).toEqual([]);
		}
	);

	it.for([
		"late hold",
		"failing CI",
		"new objection",
		"stale Codeowners approval",
		"blocked branch",
		"withdrawn approval",
		"weakened approval rule",
	])(
		"stops and withdraws the release review on %s",
		async (reason, { expect }) => {
			const {
				approvalRule,
				pr,
				checks,
				reviews,
				approval,
				owner,
				wait,
				approveAndMerge,
				writes,
			} = automatic();
			wait.mockImplementation(async () => {
				switch (reason) {
					case "late hold":
						pr.labels.push({ name: "release:hold" });
						break;
					case "failing CI":
						checks[0].conclusion = "failure";
						break;
					case "new objection":
						reviews.push({
							...approval,
							id: 27,
							user: { login: "maintainer" },
							state: "CHANGES_REQUESTED",
						});
						break;
					case "stale Codeowners approval":
						owner.commit_id = base;
						break;
					case "blocked branch":
						pr.mergeable_state = "blocked";
						break;
					case "withdrawn approval":
						approval.state = "DISMISSED";
						break;
					case "weakened approval rule":
						approvalRule.required_approving_review_count = 1;
						break;
				}
				reviews.push(owner);
			});
			await expect(approveAndMerge()).rejects.toThrow();
			expect(writes.map(({ path }) => path)).toEqual([
				"pulls/42/reviews",
				"pulls/42/reviews/25/dismissals",
			]);
		}
	);

	it.for(["closed", "refreshed"])(
		"does not touch a %s PR while waiting for Codeowners",
		async (change, { expect }) => {
			const { pr, wait, approveAndMerge, writes } = automatic();
			wait.mockImplementationOnce(async () => {
				if (change === "closed") {
					pr.state = "closed";
				} else {
					pr.head.sha = later;
				}
			});
			await expect(approveAndMerge()).rejects.toThrow(
				"closed, replaced or returned to draft"
			);
			expect(writes.map(({ path }) => path)).toEqual(["pulls/42/reviews"]);
		}
	);

	it.for([200, 409])(
		"withdraws approval without retrying when GitHub declines the merge (HTTP %s)",
		async (status, { expect }) => {
			const { approveAndMerge, writes } = automatic(
				Response.json({ merged: false }, { status })
			);
			await expect(approveAndMerge()).rejects.toThrow(
				status === 409 ? "HTTP 409" : "did not merge"
			);
			expect(writes.map(({ path }) => path)).toEqual([
				"pulls/42/reviews",
				"pulls/42/merge",
				"pulls/42/reviews/25/dismissals",
			]);
		}
	);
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
		await expect(beforePreparation(next)).resolves.toEqual({
			prepare: true,
			open: undefined,
		});
		await expect(beforePreparation({ ...context, sha: later })).rejects.toThrow(
			"Outdated snapshot"
		);
	});
});
