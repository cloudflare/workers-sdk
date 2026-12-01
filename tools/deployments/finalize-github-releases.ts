/* eslint-disable turbo/no-undeclared-env-vars -- this script reads CI environment variables */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getUpdatedPackages } from "./deploy-non-npm-packages";

type Release = { name: string; version: string; notes?: string };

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

/** Creates tags and releases at the workflow SHA, never at the default branch tip. */
export async function finalizeGitHubReleases(
	releases: Release[],
	{
		apiUrl,
		repository,
		sha,
		token,
		fetchImpl = fetch,
	}: {
		apiUrl: string;
		repository: string;
		sha: string;
		token: string;
		fetchImpl?: typeof fetch;
	}
): Promise<void> {
	async function request(path: string, body?: Record<string, unknown>) {
		const response = await fetchImpl(`${apiUrl}/repos/${repository}/${path}`, {
			method: body ? "POST" : "GET",
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/vnd.github+json",
				"Content-Type": "application/json",
			},
			body: body ? JSON.stringify(body) : undefined,
			redirect: "error",
		});
		if (!response.ok && (body || response.status !== 404)) {
			throw new Error(
				`GitHub ${body ? "POST" : "GET"} ${path} failed: HTTP ${response.status}`
			);
		}
		return response;
	}

	for (const { name, version, notes } of releases) {
		const tag = `${name}@${version}`;
		const encodedTag = tag.split("/").map(encodeURIComponent).join("/");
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
			});
		}
		if (!(await tagExists())) {
			throw new Error(`GitHub tag ${tag} was not created at ${sha}`);
		}
	}
}

async function main() {
	const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_TOKEN } =
		process.env;
	if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_SHA || !GITHUB_TOKEN) {
		throw new Error(
			"GitHub release finalization requires a GitHub Actions environment and token"
		);
	}
	const packages: { name: string; path: string }[] = JSON.parse(
		execFileSync("pnpm", ["--recursive", "list", "--depth", "-1", "--json"], {
			encoding: "utf8",
		})
	);
	const paths = new Map(packages.map(({ name, path }) => [name, path]));
	const releases = getUpdatedPackages().map(({ name, version }) => {
		const packageDir = paths.get(name);
		if (!packageDir) {
			throw new Error(`No workspace package found for ${name}`);
		}
		const changelog = join(packageDir, "CHANGELOG.md");
		const notes = existsSync(changelog)
			? getReleaseNotes(readFileSync(changelog, "utf8"), version)
			: undefined;
		return { name, version, notes };
	});
	await finalizeGitHubReleases(releases, {
		apiUrl: GITHUB_API_URL,
		repository: GITHUB_REPOSITORY,
		sha: GITHUB_SHA,
		token: GITHUB_TOKEN,
	});
}

if (require.main === module) {
	void main().catch((error: unknown) => {
		console.error(error);
		process.exitCode = 1;
	});
}
