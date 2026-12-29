import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import {
	createGitHubReleaseRequest,
	getGitHubReleaseContext,
	getReleaseApproverToken,
} from "./github-release-api.ts";
import { getVersionPR } from "./release-candidate.ts";
import { checkReleaseGates, inspectDailyRelease } from "./release-review.ts";
import type { GitHubReleaseContext } from "./github-release-api.ts";
import type { Review } from "./release-candidate.ts";
import type { ReleaseTarget } from "./release-review.ts";

type ApprovalOptions = {
	token: string;
	loadDiff?: Parameters<typeof inspectDailyRelease>[2];
	wait?: () => Promise<void>;
};

async function readMergeGates(
	context: GitHubReleaseContext,
	target: ReleaseTarget
) {
	const gates = await checkReleaseGates(context, target, {
		requireSeparateApprovals: true,
	});
	assert(
		gates.pending.every((name) => name === "mergeability"),
		`No longer ready: ${gates.pending.join(", ")}`
	);
	return gates;
}

async function waitForMergeability(
	context: GitHubReleaseContext,
	target: ReleaseTarget,
	wait: () => Promise<void>
) {
	for (let attempt = 0; ; attempt++) {
		const { pending } = await readMergeGates(context, target);
		if (!pending.length) {
			return;
		}
		assert(attempt < 4, "Timed out waiting for GitHub to compute mergeability");
		await wait();
	}
}

async function waitForApproval(
	context: GitHubReleaseContext,
	target: ReleaseTarget,
	approval: Review,
	wait: () => Promise<void>
) {
	for (let attempt = 0; ; attempt++) {
		const { pr, reviews, pending } = await readMergeGates(context, target);
		const reviewer = reviews.find(
			(review) => review.user.login === approval.user.login
		);
		if (reviewer) {
			assert(
				reviewer.id === approval.id &&
					reviewer.state === "APPROVED" &&
					reviewer.commit_id === target.head,
				"Release approval was withdrawn or superseded"
			);
		}
		const owner = reviews.some(
			(review) =>
				review.user.login === "ant-approval-bot" &&
				review.state === "APPROVED" &&
				review.commit_id === target.head
		);
		if (
			!pending.length &&
			reviewer &&
			owner &&
			pr.mergeable_state === "clean"
		) {
			return;
		}
		assert(
			attempt < 20,
			"Timed out waiting for Codeowners and branch protections"
		);
		await wait();
	}
}

/** Approves only the recommended head and waits for the normal Codeowners gate, never bypassing it. */
export async function mergeDailyRelease(
	context: GitHubReleaseContext,
	preparation: string,
	target: ReleaseTarget,
	{ token, loadDiff, wait = () => setTimeout(15_000) }: ApprovalOptions
) {
	assert(
		/^[1-9]\d*\/1$/.test(preparation),
		"Only the first preparation attempt may merge automatically"
	);
	const candidate = await inspectDailyRelease(context, preparation, loadDiff);
	assert.deepStrictEqual(
		candidate,
		target,
		"The recommended release is no longer current"
	);
	await waitForMergeability(context, target, wait);
	const request = createGitHubReleaseRequest({ ...context, token });
	const path = `pulls/${target.number}`;
	const response = await request(`${path}/reviews`, {
		event: "APPROVE",
		commit_id: target.head,
		body: `Automatic release review passed for ${target.head} (daily preparation ${preparation}).`,
	});
	const approval = (await response.json()) as Review;
	assert(
		Number.isSafeInteger(approval.id) && approval.id > 0,
		"Invalid review ID"
	);
	try {
		assert(
			approval.state === "APPROVED" &&
				approval.commit_id === target.head &&
				approval.user.login !== "ant-approval-bot",
			"Expected a separate approval on the candidate"
		);
		await waitForApproval(context, target, approval, wait);
		const result = await request(
			`${path}/merge`,
			{ sha: target.head, merge_method: "squash" },
			"PUT"
		);
		const { merged } = (await result.json()) as { merged: boolean };
		assert(merged === true, "GitHub did not merge the candidate");
		console.log(`Merged Version Packages #${target.number} at ${target.head}.`);
	} catch (error) {
		try {
			const pr = await getVersionPR(context, target.number);
			if (pr.state === "open" && pr.head.sha === target.head) {
				await request(
					`${path}/reviews/${approval.id}/dismissals`,
					{
						event: "DISMISS",
						message: "Automatic release stopped. Please review manually.",
					},
					"PUT"
				);
			}
		} catch (dismissalError) {
			throw new AggregateError(
				[error, dismissalError],
				`Check review ${approval.id} manually; could not confirm dismissal`
			);
		}
		throw error;
	}
}

if (import.meta.main) {
	const [preparation, number, head] = process.argv.slice(2);
	await mergeDailyRelease(
		getGitHubReleaseContext(),
		preparation,
		{ number: Number(number), head },
		{ token: getReleaseApproverToken() }
	);
}
