import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	createGitHubReleaseRequest,
	getGitHubReleaseContext,
	publishedMerge,
} from "./github-release-api.ts";
import type { GitHubReleaseContext } from "./github-release-api.ts";

const branch = "changeset-release/main";
const author = "workers-devprod";
const workflow = ".github/workflows/prepare-release.yml";
const preparationCommit = /^Version Packages \(prepare (\d+)\/(\d+)\)$/;

export type VersionPR = {
	number: number;
	state: "open" | "closed";
	draft: boolean;
	labels: { name: string }[];
	mergeable?: boolean | null;
	mergeable_state?: string;
	auto_merge: unknown;
	body: string;
	user: { login: string };
	base: { ref: string };
	head: { ref: string; sha: string; repo: { full_name: string } };
	merged_at: string | null;
	merge_commit_sha: string | null;
};

export type Review = {
	id: number;
	user: { login: string };
	state: string;
	commit_id: string;
};

type Commit = {
	author: { login: string } | null;
	committer: { login: string } | null;
	parents: { sha: string }[];
	commit: {
		message: string;
		verification: { verified: boolean };
		tree: { sha: string };
	};
};

type Preparation = {
	head_sha: string;
	head_branch: string;
	path: string;
	event: string;
	conclusion: string | null;
};

/** Reads a required resource from the current repository, including on retries. */
export async function readGitHub<Result>(
	context: GitHubReleaseContext,
	path: string
): Promise<Result> {
	const response = await createGitHubReleaseRequest(
		context,
		context.signal
	)(path);
	assert(response.ok, `GitHub resource not found: ${path}`);
	return (await response.json()) as Result;
}

function assertVersionPR(context: GitHubReleaseContext, pr: VersionPR) {
	assert(
		pr.base.ref === "main" &&
			pr.head.ref === branch &&
			pr.head.repo.full_name === context.repository &&
			pr.user.login === author,
		`#${pr.number} is not a trusted Version Packages PR`
	);
}

/** Fetches Version Packages only if the repository, branches and author match. */
export async function getVersionPR(
	context: GitHubReleaseContext,
	number: number
) {
	assert(
		Number.isSafeInteger(number) && number > 0,
		"Invalid Version Packages PR number"
	);
	const pr = await readGitHub<VersionPR>(context, `pulls/${number}`);
	assertVersionPR(context, pr);
	return pr;
}

async function getReviews(context: GitHubReleaseContext, number: number) {
	const reviews: Review[] = [];
	for (let page = 1; ; page++) {
		const batch = await readGitHub<Review[]>(
			context,
			`pulls/${number}/reviews?per_page=100&page=${page}`
		);
		reviews.push(...batch);
		if (batch.length < 100) {
			return reviews;
		}
	}
}

/** GitHub returns reviews in submission order. Comments do not supersede votes. */
export async function getCurrentReviews(
	context: GitHubReleaseContext,
	number: number
) {
	const latest = new Map<string, Review>();
	for (const review of await getReviews(context, number)) {
		if (review.state !== "COMMENTED" && review.state !== "PENDING") {
			latest.set(review.user.login, review);
		}
	}
	return [...latest.values()];
}

async function lastMerged(context: GitHubReleaseContext) {
	const owner = context.repository.split("/")[0];
	for (let page = 1; ; page++) {
		const prs = await readGitHub<VersionPR[]>(
			context,
			`pulls?base=main&head=${owner}:${branch}&state=closed&sort=created&direction=desc&per_page=100&page=${page}`
		);
		const merged = prs.find((pr) => pr.merged_at);
		if (merged || prs.length < 100) {
			return merged;
		}
	}
}

async function assertIncludes(context: GitHubReleaseContext, previous: string) {
	if (previous === context.sha) {
		return;
	}
	const comparison = await readGitHub<{ status: string }>(
		context,
		`compare/${previous}...${context.sha}?per_page=1`
	);
	assert(
		comparison.status === "ahead",
		`Outdated snapshot. Run Prepare Release again on main to include ${previous}.`
	);
}

/** Finds the single release PR without treating a fork as a release branch. */
export async function getOpenVersionPR(context: GitHubReleaseContext) {
	const owner = context.repository.split("/")[0];
	const [open, other] = await readGitHub<VersionPR[]>(
		context,
		`pulls?base=main&head=${owner}:${branch}&state=open`
	);
	assert(!other, "Multiple open Version Packages PRs");
	if (open) {
		assertVersionPR(context, open);
	}
	return open;
}

/** Maintainers may hold the current candidate across scheduled runs. */
export function isHeld(pr: VersionPR) {
	return pr.labels.some(({ name }) => name.toLowerCase() === "release:hold");
}

/** Rejects stale snapshots and unfinished publications before touching an open PR. */
export async function beforePreparation(
	context: GitHubReleaseContext,
	event = "workflow_dispatch"
) {
	const open = await getOpenVersionPR(context);
	if (open) {
		if (event === "schedule" && isHeld(open)) {
			return { prepare: false, open };
		}
		const previous = await readGitHub<Commit>(
			context,
			`commits/${open.head.sha}`
		);
		if (preparationCommit.test(previous.commit.message)) {
			await assertIncludes(context, previous.parents[0].sha);
		}
	}
	const merged = await lastMerged(context);
	if (merged) {
		assert(merged.merge_commit_sha);
		await assertIncludes(context, merged.merge_commit_sha);
		const published = await publishedMerge(context, merged.head.sha);
		if (!published) {
			const atMerge = await readGitHub<{ path: string }[]>(
				context,
				`contents/.github/workflows?ref=${merged.merge_commit_sha}`
			);
			assert(
				atMerge.some(
					(file) => file.path === ".github/workflows/changesets.yml"
				) && !atMerge.some((file) => file.path === workflow),
				`Finish publishing #${merged.number} before preparing another release.`
			);
		} else {
			assert.equal(
				published,
				merged.merge_commit_sha,
				`Incorrect publication record for #${merged.number}`
			);
		}
	}
	return { prepare: true, open };
}

function candidateTag(pr: VersionPR) {
	return `workers-sdk-candidates/${pr.number}/${pr.head.sha}`;
}

async function readCandidate(context: GitHubReleaseContext, pr: VersionPR) {
	const {
		author: creator,
		committer,
		commit,
		parents,
	} = await readGitHub<Commit>(context, `commits/${pr.head.sha}`);
	const match = preparationCommit.exec(commit.message);
	assert(
		creator?.login === author &&
			committer?.login === "web-flow" &&
			commit.verification.verified &&
			parents.length === 1 &&
			match,
		"Expected the signed commit generated by Prepare Release"
	);
	return {
		base: parents[0].sha,
		tree: commit.tree.sha,
		run: match[1],
		attempt: match[2],
	};
}

/** Binds the versioned tree to its preparation attempt before marking the PR ready. */
export async function recordCandidate(
	context: GitHubReleaseContext,
	number: number,
	preparation: string,
	tree: string
) {
	const pr = await getVersionPR(context, number);
	assert(
		pr.state === "open" && pr.draft,
		"Expected a draft Version Packages PR"
	);
	const candidate = await readCandidate(context, pr);
	assert.equal(
		`${candidate.run}/${candidate.attempt}`,
		preparation,
		"Wrong preparation run"
	);
	assert.equal(candidate.base, context.sha, "Unexpected release cutoff");
	assert.equal(
		candidate.tree,
		tree,
		"Version Packages differs from the generated tree"
	);
	const request = createGitHubReleaseRequest(context);
	for (const review of await getReviews(context, number)) {
		if (review.state === "APPROVED" && review.commit_id !== pr.head.sha) {
			await request(
				`pulls/${number}/reviews/${review.id}/dismissals`,
				{
					event: "DISMISS",
					message:
						"Prepare Release replaced this candidate. Please review the new commit.",
				},
				"PUT"
			);
		}
	}
	const url = `https://github.com/${context.repository}`;
	const header = [
		`Merging this PR publishes **${pr.head.sha}**, prepared from main at ${candidate.base}.`,
		`[Changes since the cutoff](${url}/compare/${candidate.base}...main) wait for the next release.`,
		`To include them or resolve a conflict, run [Prepare Release](${url}/actions/workflows/prepare-release.yml) again. This replaces the candidate and requires fresh CI and approval.`,
	].join("\n\n");
	await request(
		`pulls/${number}`,
		{ body: pr.body.replace(/^[^\n]*/, header) },
		"PATCH"
	);
	await request("git/refs", {
		ref: `refs/tags/${candidateTag(pr)}`,
		sha: pr.head.sha,
	});
	return pr.head.sha;
}

/** Verifies that the recorded commit was prepared from the workflow's main snapshot. */
export async function verifyCandidate(
	context: GitHubReleaseContext,
	pr: VersionPR
) {
	const candidate = await readCandidate(context, pr);
	const tag = await readGitHub<{ object: { sha: string } }>(
		context,
		`git/ref/tags/${candidateTag(pr)}`
	);
	assert.equal(
		tag.object.sha,
		pr.head.sha,
		"Candidate tag does not match the PR head"
	);
	const run = await readGitHub<Preparation>(
		context,
		`actions/runs/${candidate.run}/attempts/${candidate.attempt}`
	);
	assert(
		[workflow, `${workflow}@main`, `${workflow}@refs/heads/main`].includes(
			run.path
		) &&
			run.head_branch === "main" &&
			run.head_sha === candidate.base &&
			(run.event === "workflow_dispatch" || run.event === "schedule"),
		"Cannot verify the preparation on main"
	);
	return { ...candidate, event: run.event, conclusion: run.conclusion };
}

/** Returns the squash and source tag for a merged, outstanding release only. */
export async function verifyPublication(
	context: GitHubReleaseContext,
	number: number
) {
	const pr = await getVersionPR(context, number);
	assert(
		pr.merged_at && pr.merge_commit_sha && pr.head.sha === context.sha,
		"Expected the merged Version Packages head"
	);
	const published = await publishedMerge(context, context.sha);
	if (published) {
		assert.equal(
			published,
			pr.merge_commit_sha,
			"Mismatched publication record"
		);
		console.error(`#${pr.number} was already published.`);
		return;
	}
	assert.equal(
		(await lastMerged(context))?.number,
		pr.number,
		"A newer release has merged"
	);
	const preparation = await verifyCandidate(context, pr);
	assert.equal(
		preparation.conclusion,
		"success",
		"Preparation did not complete successfully"
	);
	const approvals = (await getCurrentReviews(context, pr.number)).filter(
		(review) => review.state === "APPROVED" && review.commit_id === context.sha
	);
	assert(
		approvals.some((review) => review.user.login === "ant-approval-bot") &&
			approvals.some((review) => review.user.login !== "ant-approval-bot"),
		"Expected fresh reviewer and Codeowners approvals for the merged commit"
	);
	return { merge: pr.merge_commit_sha, tag: candidateTag(pr) };
}

/** Starts a tag-scoped run so the workflow SHA matches the source submitted to npm. */
export async function dispatchPublication(
	context: GitHubReleaseContext,
	number: number,
	head: string
) {
	const release = await verifyPublication({ ...context, sha: head }, number);
	if (release) {
		assert.equal(
			release.merge,
			context.mergeSha,
			"Unexpected Version Packages merge commit"
		);
		await createGitHubReleaseRequest(context)(
			"actions/workflows/changesets.yml/dispatches",
			{ ref: release.tag }
		);
	}
}

/** Runs a release workflow step, emitting its GitHub Actions outputs on stdout. */
export async function runCandidateCommand(
	context: GitHubReleaseContext,
	[command, value, revision]: string[]
) {
	switch (command) {
		case "prepare": {
			const { prepare, open } = await beforePreparation(context, value);
			if (!prepare) {
				console.error(
					"Version Packages is on hold. Skipping scheduled refresh."
				);
				break;
			}
			console.log("prepare=true");
			if (open && !open.draft) {
				console.log(`draft=${open.number}`);
			}
			break;
		}
		case "record": {
			execFileSync("git", ["add", "--all"]);
			const tree = execFileSync("git", ["write-tree"], {
				encoding: "utf8",
			}).trim();
			const head = await recordCandidate(
				context,
				Number(value),
				revision,
				tree
			);
			console.log(`head=${head}`);
			break;
		}
		case "verify": {
			const match = /^workers-sdk-candidates\/(\d+)\/([a-f0-9]{40})$/.exec(
				value
			);
			assert(
				match && match[2] === context.sha,
				"Expected an immutable candidate tag"
			);
			const release = await verifyPublication(context, Number(match[1]));
			if (release) {
				console.log(`merge=${release.merge}`);
			}
			break;
		}
		case "dispatch": {
			await dispatchPublication(context, Number(value), revision);
			break;
		}
		case "complete": {
			assert(context.mergeSha);
			await createGitHubReleaseRequest(context)("git/refs", {
				ref: `refs/tags/workers-sdk-published/${context.sha}`,
				sha: context.mergeSha,
			});
			break;
		}
		default:
			throw new Error(`Unknown release command: ${command}`);
	}
}

if (import.meta.main) {
	await runCandidateCommand(getGitHubReleaseContext(), process.argv.slice(2));
}
