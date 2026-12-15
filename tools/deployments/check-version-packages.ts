import { resolve } from "node:path";
import { context, getOctokit } from "@actions/github";
import { getGitHubReleaseContext } from "./github-release-api.ts";
import { readChangesets } from "./validate-changesets.ts";

type QueueEntry = {
	position: number;
	headCommit: { oid: string } | null;
	pullRequest: { headRefName: string; isCrossRepository: boolean };
};

/** Each candidate includes its own PR and the PRs ahead of it in the queue. */
export function includesVersionPackages(entries: QueueEntry[], sha: string) {
	const candidate = entries.find((entry) => entry.headCommit?.oid === sha);
	if (!candidate) {
		throw new Error(
			`No merge queue entry for ${sha}. Check the latest candidate.`
		);
	}
	return entries.some(
		({ position, pullRequest }) =>
			position <= candidate.position &&
			!pullRequest.isCrossRepository &&
			pullRequest.headRefName === "changeset-release/main"
	);
}

async function releaseInQueue() {
	const { token, sha } = getGitHubReleaseContext();
	// GitHub builds at most 100 queue entries concurrently.
	const { repository } = await getOctokit(token).graphql<{
		repository: { mergeQueue: { entries: { nodes: QueueEntry[] } } };
	}>(
		`query($owner: String!, $repo: String!) {
			repository(owner: $owner, name: $repo) {
				mergeQueue(branch: "main") {
					entries(first: 100) {
						nodes { position headCommit { oid } pullRequest { headRefName isCrossRepository } }
					}
				}
			}
		}`,
		context.repo
	);
	return includesVersionPackages(repository.mergeQueue.entries.nodes, sha);
}

if (import.meta.main) {
	const pending = readChangesets(resolve(".changeset"));
	if (
		pending.length &&
		(context.eventName === "pull_request" || (await releaseInQueue()))
	) {
		throw new Error(
			`Version Packages would skip publishing. Wait for Handle Changesets to refresh it. Pending changesets: ${pending.map(({ file }) => file).join(", ")}`
		);
	}
}
