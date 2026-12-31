import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import {
	getGitHubReleaseContext,
	GitHubReleaseHttpError,
	GitHubReleaseTransportError,
} from "./github-release-api.ts";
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
const pollIntervalMs = 60_000;
const reviewTimeoutMs = 60 * pollIntervalMs;

function getRetryDelay(error: unknown): number | undefined {
	if (error instanceof GitHubReleaseTransportError) {
		return pollIntervalMs;
	}
	if (!(error instanceof GitHubReleaseHttpError)) {
		return undefined;
	}
	if (error.status >= 500 && error.status < 600) {
		return pollIntervalMs;
	}
	if (error.status !== 403 && error.status !== 429) {
		return undefined;
	}
	const retryAfter = error.headers.get("retry-after");
	const exhausted = error.headers.get("x-ratelimit-remaining") === "0";
	if (error.status === 403 && retryAfter === null && !exhausted) {
		return undefined;
	}
	const reset = exhausted ? error.headers.get("x-ratelimit-reset") : null;
	return Math.max(
		pollIntervalMs,
		Number(retryAfter) * 1000 || 0,
		Number(reset) * 1000 - Date.now() || 0
	);
}

export type ReleaseTarget = { number: number; head: string };

type BranchRule = {
	type: string;
	parameters: {
		require_code_owner_review?: boolean;
		required_approving_review_count?: number;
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

async function requiredChecks(
	context: GitHubReleaseContext,
	requireSeparateApprovals: boolean
) {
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
	if (requireSeparateApprovals) {
		assert(
			rules.some(
				(rule) =>
					rule.type === "pull_request" &&
					(rule.parameters.required_approving_review_count ?? 0) >= 2
			),
			"Automatic releases require at least two approvals enforced on main"
		);
	}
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
	{ number, head }: ReleaseTarget,
	{ requireSeparateApprovals = false } = {}
) {
	const [required, checks, reviews] = await Promise.all([
		requiredChecks(context, requireSeparateApprovals),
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

function inspectDiff(base: string, head: string, timeout?: number) {
	assert(/^[a-f0-9]{40}$/.test(head), "Invalid candidate commit");
	execFileSync("git", ["fetch", "--no-tags", "--depth=2", "origin", head], {
		timeout,
	});
	return verifyReleaseDiff(base, head);
}

async function readDailyCandidate(
	context: GitHubReleaseContext,
	preparation: string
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
	return {
		target: { number: pr.number, head: pr.head.sha },
		base: source.base,
	};
}

function reportDailyDiff(
	context: GitHubReleaseContext,
	{ target, base }: { target: ReleaseTarget; base: string },
	loadDiff: (base: string, head: string) => ReturnType<typeof inspectDiff>
) {
	const link = `https://github.com/${context.repository}/pull/${target.number}`;
	console.log(
		`## [Version Packages #${target.number}](${link})\n\nCutoff: \`${base}\`  \nCandidate: \`${target.head}\`\n`
	);
	const diff = loadDiff(base, target.head);
	console.log(
		`${diff.changesets} changeset(s) consumed; ${diff.packages} package(s) versioned.\n`
	);
}

/** Only inspect the candidate created by this scheduled preparation, never a manual replacement. */
export async function inspectDailyRelease(
	context: GitHubReleaseContext,
	preparation: string,
	loadDiff = inspectDiff
) {
	const candidate = await readDailyCandidate(context, preparation);
	if (candidate) {
		reportDailyDiff(context, candidate, loadDiff);
		return candidate.target;
	}
}

/** Wait for CI without holding the queue or granting the report job write access. */
export async function reviewDailyRelease(
	context: GitHubReleaseContext,
	preparation: string,
	loadDiff = inspectDiff,
	wait?: (delay: number) => Promise<void>
) {
	const deadline = performance.now() + reviewTimeoutMs;
	const timeout = AbortSignal.timeout(reviewTimeoutMs);
	const signal = context.signal
		? AbortSignal.any([context.signal, timeout])
		: timeout;
	const readContext = { ...context, signal };
	function remainingTime(reason: string) {
		const remainingMs = deadline - performance.now();
		assert(
			!timeout.aborted && remainingMs > 0,
			`Timed out waiting for ${reason}`
		);
		signal.throwIfAborted();
		return remainingMs;
	}
	async function waitFor(delay: number, reason: string) {
		assert(delay < remainingTime(reason), `Timed out waiting for ${reason}`);
		console.error(`Waiting for ${reason}`);
		try {
			await (wait ? wait(delay) : setTimeout(delay, undefined, { signal }));
		} catch (error) {
			remainingTime(reason);
			throw error;
		}
	}
	async function retryReads<Result>(
		reason: string,
		read: () => Promise<Result>
	) {
		let retryBackoffMs = pollIntervalMs;
		for (;;) {
			remainingTime(reason);
			try {
				const result = await read();
				remainingTime(reason);
				return result;
			} catch (error) {
				const remainingMs = remainingTime(reason);
				const retryDelay = getRetryDelay(error);
				if (retryDelay === undefined) {
					throw error;
				}
				const delay = Math.max(retryDelay, retryBackoffMs);
				if (delay >= remainingMs) {
					throw error;
				}
				retryBackoffMs *= 2;
				await waitFor(delay, "GitHub API availability");
			}
		}
	}

	const candidate = await retryReads("the release candidate", () =>
		readDailyCandidate(readContext, preparation)
	);
	if (!candidate) {
		return;
	}
	reportDailyDiff(context, candidate, (base, head) => {
		const diff = loadDiff(
			base,
			head,
			Math.ceil(remainingTime("release diff verification"))
		);
		remainingTime("release diff verification");
		return diff;
	});
	const { target } = candidate;
	for (;;) {
		const { pending, checks } = await retryReads("release gates", () =>
			checkReleaseGates(readContext, target)
		);
		if (!pending.length) {
			remainingTime("release gates");
			console.log(
				`**Would approve** — ${checks} required checks satisfied, no conflicts, objections or hold.`
			);
			return target;
		}
		await waitFor(pollIntervalMs, pending.join(", "));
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
