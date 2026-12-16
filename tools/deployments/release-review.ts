import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { getGitHubReleaseContext } from "./github-release-api.ts";
import {
	getCurrentReviews,
	getOpenVersionPR,
	getVersionPR,
	isHeld,
	readGitHub,
	verifyCandidate,
} from "./release-candidate.ts";
import { verifyReleaseDiff } from "./release-diff.ts";
import type { GitHubReleaseContext } from "./github-release-api.ts";

const gitHubActionsAppId = 15368;

export type ReleaseTarget = { number: number; head: string };

type BranchRule = {
	type: string;
	parameters: {
		require_code_owner_review?: boolean;
		required_status_checks?: { context: string; integration_id: number }[];
	};
};

type CheckRun = {
	name: string;
	app: { id: number };
	head_sha: string;
	status: string;
	conclusion: string | null;
};

async function requiredChecks(context: GitHubReleaseContext) {
	const rules = await readGitHub<BranchRule[]>(
		context,
		"rules/branches/main?per_page=100"
	);
	assert(rules.length < 100, "Cannot verify all main branch rules");
	assert(
		rules.some(
			(rule) =>
				rule.type === "pull_request" &&
				rule.parameters.require_code_owner_review
		),
		"Missing Codeowners protection on main"
	);
	const checks = rules.flatMap((rule) => {
		if (rule.type !== "required_status_checks") {
			return [];
		}
		const required = rule.parameters.required_status_checks;
		assert(
			required?.length &&
				required.every((check) => check.integration_id === gitHubActionsAppId),
			"Expected checks from GitHub Actions"
		);
		return required.map((check) => check.context);
	});
	for (const gate of [
		"Tests",
		"Checks",
		"Wrangler E2E",
		"Wrangler Starters",
		"Vite Plugin E2E (",
		"Vite Plugin Playground (",
		"Local Explorer UI E2E",
	]) {
		assert(
			checks.some((name) =>
				gate.endsWith("(") ? name.startsWith(gate) : name === gate
			),
			`Missing required release gate: ${gate}`
		);
	}
	return checks;
}

async function readChecks(context: GitHubReleaseContext, head: string) {
	const all: CheckRun[] = [];
	for (let page = 1; ; page++) {
		const { check_runs, total_count } = await readGitHub<{
			check_runs: CheckRun[];
			total_count: number;
		}>(
			context,
			`commits/${head}/check-runs?filter=latest&per_page=100&page=${page}`
		);
		all.push(...check_runs);
		if (all.length >= total_count || check_runs.length < 100) {
			assert.equal(all.length, total_count, "Incomplete check results");
			return all.filter(
				(check) =>
					check.app.id === gitHubActionsAppId && check.head_sha === head
			);
		}
	}
}

/** Re-read the current protections and votes, then check that the PR still points at this unheld head. */
export async function checkReleaseGates(
	context: GitHubReleaseContext,
	{ number, head }: ReleaseTarget
) {
	const [required, checks, reviews] = await Promise.all([
		requiredChecks(context),
		readChecks(context, head),
		getCurrentReviews(context, number),
	]);
	const pending = required.filter((name) => {
		const matching = checks.filter((check) => check.name === name);
		for (const check of matching) {
			if (check.status === "completed") {
				const skippedDescription =
					name === "Check" && check.conclusion === "skipped";
				assert(
					check.conclusion === "success" || skippedDescription,
					`${name}: ${check.conclusion}`
				);
			}
		}
		return (
			!matching.length || matching.some((check) => check.status !== "completed")
		);
	});
	assert(
		!reviews.some((review) => review.state === "CHANGES_REQUESTED"),
		"A reviewer requested changes"
	);
	const pr = await getVersionPR(context, number);
	assert(
		pr.state === "open" && pr.draft === false && pr.head.sha === head,
		"The candidate was closed, replaced or returned to draft"
	);
	assert(!isHeld(pr), "A maintainer set release:hold");
	assert(pr.auto_merge === null, "GitHub auto-merge was enabled independently");
	assert(pr.mergeable !== false, "Version Packages has merge conflicts");
	if (pr.mergeable !== true) {
		pending.push("mergeability");
	}
	return { pending, checks: required.length, reviews, pr };
}

function inspectDiff(base: string, head: string) {
	assert(/^[a-f0-9]{40}$/.test(head), "Invalid candidate commit");
	execFileSync("git", ["fetch", "--no-tags", "--depth=2", "origin", head]);
	return verifyReleaseDiff(base, head);
}

/** Only inspect the candidate created by this scheduled preparation, never a manual replacement. */
export async function inspectDailyRelease(
	context: GitHubReleaseContext,
	preparation: string,
	loadDiff = inspectDiff
) {
	const pr = await getOpenVersionPR(context);
	if (!pr || isHeld(pr)) {
		console.log(
			pr ? `#${pr.number} is on hold.` : "No open Version Packages PR."
		);
		return;
	}
	const source = await verifyCandidate(context, pr);
	if (`${source.run}/${source.attempt}` !== preparation) {
		console.log(
			"The open candidate is from a different preparation. No action."
		);
		return;
	}
	assert(
		source.event === "schedule" && source.conclusion === "success",
		"Expected a successful daily preparation"
	);
	const target = { number: pr.number, head: pr.head.sha };
	const link = `https://github.com/${context.repository}/pull/${pr.number}`;
	console.log(
		`## [Version Packages #${pr.number}](${link})\n\nCutoff: \`${source.base}\`  \nCandidate: \`${target.head}\`\n`
	);
	const diff = loadDiff(source.base, target.head);
	console.log(
		`${diff.changesets} changeset(s) consumed; ${diff.packages} package(s) versioned.\n`
	);
	return target;
}

/** Wait for CI without holding the queue or granting the report job write access. */
export async function reviewDailyRelease(
	context: GitHubReleaseContext,
	preparation: string,
	loadDiff = inspectDiff
) {
	const target = await inspectDailyRelease(context, preparation, loadDiff);
	if (!target) {
		return;
	}
	for (let minute = 0; ; minute++) {
		const { pending, checks } = await checkReleaseGates(context, target);
		if (!pending.length) {
			console.log(
				`**Would approve** — ${checks} required checks satisfied, no conflicts, objections or hold.`
			);
			return target;
		}
		assert(minute < 60, `Timed out waiting for ${pending.join(", ")}`);
		console.error(`Waiting for ${pending.join(", ")}`);
		await setTimeout(60_000);
	}
}

if (import.meta.main) {
	console.log(
		"Recommendation only. Approval and merge require a separate, enabled job or a maintainer.\n"
	);
	try {
		const target = await reviewDailyRelease(
			getGitHubReleaseContext(),
			process.argv[2]
		);
		if (target && process.argv[3]) {
			appendFileSync(
				process.argv[3],
				`pr=${target.number}\nhead=${target.head}\n`
			);
		}
	} catch (error) {
		const reason =
			error instanceof Error ? error.message : "Unable to verify the candidate";
		console.log(
			`**Would stop.**\n\n    ${reason.split("\n")[0].slice(0, 300)}`
		);
		throw error;
	}
}
