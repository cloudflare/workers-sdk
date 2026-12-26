import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import timers from "node:timers/promises";
import { getUpdatedPackages } from "./deploy-non-npm-packages.ts";
import {
	createGitHubReleaseRequest,
	encodeRef,
	getGitHubReleaseContext,
	releaseOrderSha,
} from "./github-release-api.ts";
import type { ReleasePackage } from "./deploy-non-npm-packages.ts";
import type { GitHubReleaseContext } from "./github-release-api.ts";

type Release = ReleasePackage & { notes?: string };

/** Reads the matching release notes without treating headings in fenced code as versions. */
export function getReleaseNotes(
	changelog: string,
	version: string
): string | undefined {
	let fence: string | undefined;
	let start: number | undefined;
	const headings = /^ {0,3}(?:(`{3,}|~{3,})(.*)|(#{1,6})[ \t]+([^\r\n]+))/gm;
	for (const match of changelog.matchAll(headings)) {
		const [, marker, fenceSuffix, heading, title] = match;
		if (marker) {
			if (!fence) {
				fence = marker;
			} else if (marker.startsWith(fence) && !fenceSuffix?.trim()) {
				fence = undefined;
			}
		} else if (!fence && heading && heading.length <= 2) {
			if (start !== undefined) {
				return changelog.slice(start, match.index).trim();
			}
			if (heading === "##" && title?.trim() === version) {
				start = match.index + match[0].length;
			}
		}
	}
	if (start === undefined) {
		return undefined;
	}
	return changelog.slice(start).trim();
}

/** GitHub can briefly return 404 for a new ref. Bound both the reads and the backoff. */
async function waitForTag(
	tagExists: (signal: AbortSignal) => Promise<boolean>
): Promise<boolean> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 30_000);
	try {
		let delay = 1_000;
		while (!(await tagExists(controller.signal))) {
			await timers.setTimeout(delay, undefined, { signal: controller.signal });
			delay = Math.min(delay * 2, 5_000);
		}
		return true;
	} catch (error) {
		if (controller.signal.aborted) {
			return false;
		}
		throw error;
	} finally {
		clearTimeout(timeout);
	}
}

/** Creates tags and releases at the deployed or workflow SHA, never at the default branch tip. */
export async function finalizeGitHubReleases(
	releases: Release[],
	context: GitHubReleaseContext
): Promise<void> {
	const request = createGitHubReleaseRequest(context);
	async function readTagTarget(tag: string, signal?: AbortSignal) {
		const get = createGitHubReleaseRequest(context, signal);
		const response = await get(`git/ref/tags/${encodeRef(tag)}`);
		if (response.status === 404) {
			return undefined;
		}
		let { object } = (await response.json()) as {
			object: { type: string; sha: string };
		};
		if (object.type === "tag") {
			const annotated = await get(`git/tags/${object.sha}`);
			if (annotated.status === 404) {
				throw new Error(`Could not resolve annotated GitHub tag ${tag}`);
			}
			({ object } = (await annotated.json()) as { object: typeof object });
		}
		return object;
	}
	async function canBecomeLatest(sha: string) {
		const latest = await request("releases/latest");
		if (latest.status === 404) {
			return true;
		}
		const { tag_name: latestTag } = (await latest.json()) as {
			tag_name: string;
		};
		const latestTarget = await readTagTarget(latestTag);
		if (latestTarget?.type !== "commit") {
			return false;
		}
		if (latestTarget.sha === sha) {
			return true;
		}
		const previous = await releaseOrderSha(context, latestTarget.sha);
		const next = await releaseOrderSha(context, sha);
		const comparison = await request(
			`compare/${previous}...${next}?per_page=1`
		);
		return (
			comparison.ok &&
			((await comparison.json()) as { status: string }).status === "ahead"
		);
	}
	for (const { name, version, notes, deploymentSha, superseded } of releases) {
		const sha = deploymentSha ?? context.sha;
		const tag = `${name}@${version}`;
		async function tagExists(signal?: AbortSignal) {
			const object = await readTagTarget(tag, signal);
			if (!object) {
				return false;
			}
			if (object.type !== "commit" || object.sha !== sha) {
				throw new Error(
					`GitHub tag ${tag} does not point to release commit ${sha}`
				);
			}
			return true;
		}

		const exists = await tagExists();
		if (notes === undefined) {
			if (!exists) {
				await request("git/refs", { ref: `refs/tags/${tag}`, sha });
			}
		} else if (
			!exists ||
			(await request(`releases/tags/${encodeURIComponent(tag)}`)).status === 404
		) {
			const prerelease = version.includes("-");
			const makeLatest =
				!prerelease && !superseded && (await canBecomeLatest(sha));
			await request("releases", {
				name: tag,
				tag_name: tag,
				target_commitish: sha,
				body: notes,
				prerelease,
				make_latest: makeLatest ? "true" : "false",
			});
		}
		const verified = exists || (await waitForTag(tagExists));
		if (!verified) {
			throw new Error(`GitHub tag ${tag} was not created at ${sha}`);
		}
	}
}

async function main() {
	const context = getGitHubReleaseContext();
	const env = { ...process.env };
	delete env.GITHUB_TOKEN;
	const packages: { name: string; path: string }[] = JSON.parse(
		execFileSync("pnpm", ["--recursive", "list", "--depth", "-1", "--json"], {
			encoding: "utf8",
			env,
		})
	);
	const paths = new Map(packages.map(({ name, path }) => [name, path]));
	const releases = getUpdatedPackages().map((pkg) => {
		const { name, version } = pkg;
		const packageDir = paths.get(name);
		if (!packageDir) {
			throw new Error(`No workspace package found for ${name}`);
		}
		const changelog = join(packageDir, "CHANGELOG.md");
		const notes = existsSync(changelog)
			? getReleaseNotes(readFileSync(changelog, "utf8"), version)
			: undefined;
		return { ...pkg, notes };
	});
	await finalizeGitHubReleases(releases, context);
}

if (import.meta.main) {
	void main().catch((error: unknown) => {
		console.error(error);
		process.exitCode = 1;
	});
}
