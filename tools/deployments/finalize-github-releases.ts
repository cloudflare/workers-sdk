import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getUpdatedPackages } from "./deploy-non-npm-packages";
import {
	createGitHubReleaseRequest,
	encodeRef,
	getGitHubReleaseContext,
} from "./github-release-api";
import type { ReleasePackage } from "./deploy-non-npm-packages";
import type { GitHubReleaseContext } from "./github-release-api";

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

/** Creates tags and releases at the deployed or workflow SHA, never at the default branch tip. */
export async function finalizeGitHubReleases(
	releases: Release[],
	context: GitHubReleaseContext
): Promise<void> {
	const request = createGitHubReleaseRequest(context);
	for (const { name, version, notes, deploymentSha, superseded } of releases) {
		const sha = deploymentSha ?? context.sha;
		const tag = `${name}@${version}`;
		const encodedTag = encodeRef(tag);
		async function tagExists() {
			const response = await request(`git/ref/tags/${encodedTag}`);
			if (response.status === 404) {
				return false;
			}
			let { object } = (await response.json()) as {
				object: { type: string; sha: string };
			};
			if (object.type === "tag") {
				const annotated = await request(`git/tags/${object.sha}`);
				({ object } = (await annotated.json()) as { object: typeof object });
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
			await request("releases", {
				name: tag,
				tag_name: tag,
				target_commitish: sha,
				body: notes,
				prerelease: version.includes("-"),
				...(superseded ? { make_latest: "false" } : {}),
			});
		}
		if (!(await tagExists())) {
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

if (require.main === module) {
	void main().catch((error: unknown) => {
		console.error(error);
		process.exitCode = 1;
	});
}
