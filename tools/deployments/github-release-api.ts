/* eslint-disable turbo/no-undeclared-env-vars -- this script reads CI environment variables */
import assert from "node:assert/strict";

export type GitHubReleaseContext = {
	apiUrl: string;
	repository: string;
	sha: string;
	mergeSha?: string;
	token: string;
	fetchImpl?: typeof fetch;
	signal?: AbortSignal;
};

/** An unsuccessful GitHub response, with the headers needed to interpret rate limits. */
export class GitHubReleaseHttpError extends Error {
	readonly status: number;
	readonly headers: Headers;

	constructor(message: string, status: number, headers: Headers) {
		super(message);
		this.status = status;
		this.headers = headers;
	}
}

/** A GitHub API read failed before a response was available. */
export class GitHubReleaseTransportError extends Error {}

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
		mergeSha: process.env.RELEASE_MERGE_SHA,
		token: GITHUB_TOKEN,
	};
}

/** Only the opt-in merge job has a separate reviewer identity for writes. */
export function getReleaseApproverToken() {
	const token = process.env.RELEASE_APPROVER_TOKEN;
	assert(
		token,
		"Missing RELEASE_APPROVER_TOKEN in the release-automation environment"
	);
	return token;
}

/** Looks up the main-branch squash recorded after a successful publication. */
export async function publishedMerge(
	context: GitHubReleaseContext,
	sha: string
): Promise<string | undefined> {
	const request = createGitHubReleaseRequest(context);
	const response = await request(`git/ref/tags/workers-sdk-published/${sha}`);
	if (!response.ok) {
		return undefined;
	}
	const { object } = (await response.json()) as {
		object: { type: string; sha: string };
	};
	assert(
		object.type === "commit" && object.sha,
		`Invalid publication for ${sha}`
	);
	return object.sha;
}

/** Older releases were published directly from main, without a separate candidate. */
export async function releaseOrderSha(
	context: GitHubReleaseContext,
	sha: string
) {
	if (context.mergeSha === undefined) {
		return sha;
	}
	return context.sha === sha
		? context.mergeSha
		: ((await publishedMerge(context, sha)) ?? sha);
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
		const url = `${apiUrl}/repos/${repository}/${path}`;
		const init: RequestInit = {
			signal,
			method,
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/vnd.github+json",
				"Content-Type": "application/json",
			},
			body: body ? JSON.stringify(body) : undefined,
			redirect: "error",
		};
		let response: Response;
		try {
			response = await fetchImpl(url, init);
		} catch (error) {
			if (
				method !== "GET" ||
				signal?.aborted ||
				!(error instanceof TypeError)
			) {
				throw error;
			}
			throw new GitHubReleaseTransportError(`GitHub ${method} ${path} failed`, {
				cause: error,
			});
		}
		if (!response.ok && (body || response.status !== 404)) {
			throw new GitHubReleaseHttpError(
				`GitHub ${method} ${path} failed: HTTP ${response.status}`,
				response.status,
				response.headers
			);
		}
		return response;
	};
}

/** Encodes a slash-delimited Git ref without escaping its path separators. */
export function encodeRef(ref: string): string {
	return ref.split("/").map(encodeURIComponent).join("/");
}
