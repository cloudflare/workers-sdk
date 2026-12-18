/* eslint-disable turbo/no-undeclared-env-vars -- this script reads CI environment variables */
import assert from "node:assert/strict";

export type GitHubReleaseContext = {
	apiUrl: string;
	repository: string;
	sha: string;
	token: string;
	fetchImpl?: typeof fetch;
};

/** Reads the GitHub Actions configuration used by the release workflow. */
export function getGitHubReleaseContext(): GitHubReleaseContext {
	const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_TOKEN } =
		process.env;
	assert(
		GITHUB_API_URL && GITHUB_REPOSITORY && GITHUB_SHA && GITHUB_TOKEN,
		"Release automation requires a GitHub Actions environment and token"
	);
	return {
		apiUrl: GITHUB_API_URL,
		repository: GITHUB_REPOSITORY,
		sha: GITHUB_SHA,
		token: GITHUB_TOKEN,
	};
}

/** Creates a GitHub repository API client for release automation. */
export function createGitHubReleaseRequest(
	{ apiUrl, repository, token, fetchImpl = fetch }: GitHubReleaseContext,
	signal?: AbortSignal
) {
	return async function request(
		path: string,
		body?: Record<string, unknown>,
		method = body ? "POST" : "GET"
	) {
		const response = await fetchImpl(`${apiUrl}/repos/${repository}/${path}`, {
			signal,
			method,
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
				`GitHub ${method} ${path} failed: HTTP ${response.status}`
			);
		}
		return response;
	};
}

/** Encodes a slash-delimited Git ref without escaping its path separators. */
export function encodeRef(ref: string): string {
	return ref.split("/").map(encodeURIComponent).join("/");
}
