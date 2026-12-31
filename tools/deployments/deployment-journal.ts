import {
	createGitHubReleaseRequest,
	encodeRef,
	releaseOrderSha,
} from "./github-release-api.ts";
import type { UpdatedPackage } from "./deploy-non-npm-packages.ts";
import type { GitHubReleaseContext } from "./github-release-api.ts";

export type DeploymentJournal = {
	prepare(
		pkg: UpdatedPackage
	): Promise<
		| { state: "deploy" | "superseded" }
		| { state: "deployed"; sha: string; latest: boolean }
	>;
	complete(pkg: UpdatedPackage): Promise<void>;
};

/** Records deployment attempts and successful versions in Git refs, independently of release tags. */
export function createDeploymentJournal(
	context: GitHubReleaseContext
): DeploymentJournal {
	const request = createGitHubReleaseRequest(context);
	const attemptSha = context.mergeSha ?? context.sha;
	function successRef({ name, version }: UpdatedPackage) {
		return `tags/workers-sdk-deployments/${name}/versions/${version}`;
	}
	async function writeRef(ref: string, sha: string) {
		await request("git/refs", { ref: `refs/${ref}`, sha });
	}
	return {
		async prepare(pkg) {
			const success = await request(`git/ref/${encodeRef(successRef(pkg))}`);
			const attemptRef = `tags/workers-sdk-deployments/${pkg.name}/latest-attempt`;
			const encodedRef = encodeRef(attemptRef);
			const response = await request(`git/ref/${encodedRef}`);
			if (success.ok) {
				const { object } = (await success.json()) as {
					object: { sha: string };
				};
				const latest =
					response.ok &&
					((await response.json()) as { object: { sha: string } }).object
						.sha === (await releaseOrderSha(context, object.sha));
				return { state: "deployed", sha: object.sha, latest };
			}
			if (!response.ok) {
				await writeRef(attemptRef, attemptSha);
				return { state: "deploy" };
			}
			const { object } = (await response.json()) as { object: { sha: string } };
			if (object.sha === attemptSha) {
				return { state: "deploy" };
			}
			const comparison = await request(
				`compare/${object.sha}...${attemptSha}?per_page=1`
			);
			if (!comparison.ok) {
				throw new Error(
					`Could not compare deployment commits for ${pkg.name}: HTTP ${comparison.status}`
				);
			}
			const { status } = (await comparison.json()) as { status: string };
			if (status === "behind") {
				return { state: "superseded" };
			}
			if (status !== "ahead") {
				throw new Error(
					`Refusing to deploy ${pkg.name} from a commit that does not descend from ${object.sha}`
				);
			}
			await request(
				`git/refs/${encodedRef}`,
				{ sha: attemptSha, force: false },
				"PATCH"
			);
			return { state: "deploy" };
		},
		async complete(pkg) {
			await writeRef(successRef(pkg), context.sha);
		},
	};
}
