import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, it, vitest } from "vitest";
import {
	deployNonNpmPackages,
	deployPackage,
	findDeployablePackageNames,
	getUpdatedPackages,
} from "../deploy-non-npm-packages";
import { createDeploymentJournal } from "../deployment-journal";
import { finalizeGitHubReleases } from "../finalize-github-releases";
import type { UpdatedPackage } from "../deploy-non-npm-packages";
import type { Mock } from "vitest";

vitest.mock("node:child_process", async () => {
	return {
		spawnSync: vitest.fn(),
	};
});

const successfulSpawn = {
	status: 0,
	signal: null,
	pid: 1,
	output: [],
	stdout: "",
	stderr: "",
};
const journal = {
	prepare: vitest.fn(async () => ({ state: "deploy" as const })),
	complete: vitest.fn(async () => {}),
};

beforeEach(() => {
	vitest.clearAllMocks();
	vitest.mocked(spawnSync).mockReturnValue(successfulSpawn);
});

afterEach(() => {
	vitest.restoreAllMocks();
	vitest.unstubAllEnvs();
});

describe("getUpdatedPackages()", () => {
	const originalEnv = process.env;

	afterEach(() => {
		process.env = originalEnv;
	});

	it("should default to an empty array", ({ expect }) => {
		expect(getUpdatedPackages()).toEqual([]);
	});

	it("should parse JSON from the PUBLISHED_PACKAGES env var", ({ expect }) => {
		const expectedPackages = [
			{ name: "a", version: "1.0.0" },
			{ name: "b", version: "2.3.4" },
		];
		process.env = {
			PUBLISHED_PACKAGES: JSON.stringify(expectedPackages),
		};
		expect(getUpdatedPackages()).toEqual(expectedPackages);
	});

	it("should validate the shape of the PUBLISHED_PACKAGES JSON", ({
		expect,
	}) => {
		process.env = {
			PUBLISHED_PACKAGES: `"bad"`,
		};
		expect(() => getUpdatedPackages()).toThrowErrorMatchingInlineSnapshot(
			`[AssertionError: Expected PUBLISHED_PACKAGES to be an array but got string.]`
		);

		process.env = {
			PUBLISHED_PACKAGES: `["bad"]`,
		};
		expect(() => getUpdatedPackages()).toThrowErrorMatchingInlineSnapshot(
			`[AssertionError: Expected item 0 in array to be an array but got string.]`
		);

		process.env = {
			PUBLISHED_PACKAGES: `[{}]`,
		};
		expect(() => getUpdatedPackages()).toThrowErrorMatchingInlineSnapshot(
			`[AssertionError: Expected item 0 to have a "name" property of type string but got undefined.]`
		);

		process.env = {
			PUBLISHED_PACKAGES: `[{ "name": 123 }]`,
		};
		expect(() => getUpdatedPackages()).toThrowErrorMatchingInlineSnapshot(
			`[AssertionError: Expected item 0 to have a "name" property of type string but got 123.]`
		);

		process.env = {
			PUBLISHED_PACKAGES: `[{ "name": "package" }]`,
		};
		expect(() => getUpdatedPackages()).toThrowErrorMatchingInlineSnapshot(
			`[AssertionError: Expected item 0 to have a "version" property of type string but got undefined.]`
		);

		process.env = {
			PUBLISHED_PACKAGES: `[{ "name": "package", "version": ["bad"] }]`,
		};
		expect(() => getUpdatedPackages()).toThrowErrorMatchingInlineSnapshot(
			`[AssertionError: Expected item 0 to have a "version" property of type string but got bad.]`
		);

		process.env = {
			PUBLISHED_PACKAGES: `[{ "name": "package", "version": "1.2.3" }, {}]`,
		};
		expect(() => getUpdatedPackages()).toThrowErrorMatchingInlineSnapshot(
			`[AssertionError: Expected item 1 to have a "name" property of type string but got undefined.]`
		);
	});
});

describe("findDeployablePackageNames()", () => {
	it("should return all the private packages which contain deploy scripts", ({
		expect,
	}) => {
		expect(findDeployablePackageNames()).toMatchInlineSnapshot(`
			Set {
			  "@cloudflare/chrome-devtools-patches",
			  "@cloudflare/devprod-status-bot",
			  "@cloudflare/edge-preview-authenticated-proxy",
			  "@cloudflare/format-errors",
			  "@cloudflare/playground-preview-worker",
			  "@cloudflare/quick-edit",
			  "@cloudflare/turbo-r2-archive",
			  "@cloudflare/workers-playground",
			  "@cloudflare/workers-shared",
			}
		`);
	});
});

describe("deployPackage", () => {
	it("should run `pnpm deploy` for the given package via `spawnSync`", ({
		expect,
	}) => {
		vitest.stubEnv("GITHUB_TOKEN", "test-token");
		deployPackage("foo");
		expect(spawnSync).toHaveBeenCalledWith(
			"pnpm",
			["-F", "foo", "run", "deploy"],
			expect.any(Object)
		);
		expect(vitest.mocked(spawnSync).mock.calls[0]?.[2]?.env).not.toHaveProperty(
			"GITHUB_TOKEN"
		);
	});

	it.for([
		{ result: { status: 1 }, message: "exited with status 1" },
		{
			result: { signal: "SIGTERM" as const, status: null },
			message: "terminated by SIGTERM",
		},
		{
			result: { error: new Error("spawn failed"), status: null },
			message: "spawn failed",
		},
	])(
		"reports an unsuccessful deploy command (%o)",
		({ result, message }, { expect }) => {
			vitest
				.mocked(spawnSync)
				.mockReturnValueOnce({ ...successfulSpawn, ...result });
			expect(() => deployPackage("foo")).toThrow(message);
		}
	);
});

describe("deployNonNpmPackages()", () => {
	it("should run `pnpm deploy` on each deployable updated package", async ({
		expect,
	}) => {
		const updatedPackages: UpdatedPackage[] = [
			{ name: "a", version: "1.0.0" },
			{ name: "b", version: "2.0.4" },
			{ name: "c", version: "3.0.0" },
			{ name: "d", version: "4.0.0" },
		];
		const deployablePackageNames = new Set(["a", "c", "e"]);
		vitest.spyOn(console, "log").mockImplementation(() => {});
		const result = await deployNonNpmPackages(
			updatedPackages,
			deployablePackageNames,
			journal
		);
		expect(result.releasePackages).toEqual(updatedPackages);
		expect((console.log as Mock).mock.calls.flat()).toMatchInlineSnapshot(`
			[
			  "Checking for non-npm packages to deploy...",
			  "Package "a@1.0.0": deploying...",
			  "Package "b@2.0.4": already deployed via npm.",
			  "Package "c@3.0.0": deploying...",
			  "Package "d@4.0.0": already deployed via npm.",
			  "Deployed 2 non-npm packages.",
			]
		`);
	});

	it("displays an informative message if there are no packages to deploy", async ({
		expect,
	}) => {
		const updatedPackages: UpdatedPackage[] = [];
		const deployablePackageNames = new Set(["a", "c", "e"]);
		vitest.spyOn(console, "log").mockImplementation(() => {});
		await deployNonNpmPackages(
			updatedPackages,
			deployablePackageNames,
			journal
		);
		expect((console.log as Mock).mock.calls.flat()).toMatchInlineSnapshot(`
			[
			  "Checking for non-npm packages to deploy...",
			  "No non-npm packages to deploy.",
			]
		`);
	});

	it("omits a failed deployment from the release handoff without blocking other packages", async ({
		expect,
	}) => {
		const failed = { name: "failed", version: "1.0.0" };
		const deployed = { name: "deployed", version: "1.0.0" };
		const published = { name: "published", version: "1.0.0" };
		vitest
			.mocked(spawnSync)
			.mockReturnValueOnce({ ...successfulSpawn, status: 1 });
		const { releasePackages, deploymentErrors } = await deployNonNpmPackages(
			[failed, deployed, published],
			new Set([failed.name, deployed.name]),
			journal
		);
		expect(releasePackages).toEqual([deployed, published]);
		expect(deploymentErrors.get(failed.name)).toContain("status 1");
		expect(journal.complete).toHaveBeenCalledExactlyOnceWith(deployed);
	});
});

describe("deployment and GitHub release retries", () => {
	function setup({ annotateReleases = false } = {}) {
		const older = { name: "@cloudflare/quick-edit", version: "0.4.9" };
		const newer = { ...older, version: "0.4.10" };
		const refs = new Map<string, string>();
		const annotatedTags = new Map<string, string>();
		const releases: string[] = [];
		const releaseTargets = new Map<
			string,
			{ sha: string; makeLatest?: string }
		>();
		let failRelease = false;
		let failConfirmation = false;
		let latestTag: string | undefined;
		const fetchImpl: typeof fetch = async (input, init) => {
			const path = decodeURIComponent(new URL(String(input)).pathname).slice(
				"/repos/cloudflare/workers-sdk/".length
			);
			if (path.startsWith("git/ref/")) {
				const sha = refs.get(path.slice("git/ref/".length));
				return sha
					? Response.json({
							object: { type: annotatedTags.has(sha) ? "tag" : "commit", sha },
						})
					: new Response(null, { status: 404 });
			}
			if (path.startsWith("git/tags/")) {
				const sha = annotatedTags.get(path.slice("git/tags/".length));
				return sha
					? Response.json({ object: { type: "commit", sha } })
					: new Response(null, { status: 404 });
			}
			if (path === "releases/latest") {
				return latestTag
					? Response.json({ tag_name: latestTag })
					: new Response(null, { status: 404 });
			}
			if (
				path === "compare/older...newer" ||
				path === "compare/newer...older"
			) {
				return Response.json({
					status: path === "compare/older...newer" ? "ahead" : "behind",
				});
			}
			if (
				path === "git/refs" ||
				(path.startsWith("git/refs/") && init?.method === "PATCH")
			) {
				const body = JSON.parse(String(init?.body)) as {
					ref?: string;
					sha: string;
				};
				const ref =
					body.ref?.slice("refs/".length) ?? path.slice("git/refs/".length);
				if (failConfirmation && ref.includes("/versions/")) {
					failConfirmation = false;
					return new Response(null, { status: 500 });
				}
				refs.set(ref, body.sha);
				return new Response(null, { status: 201 });
			}
			if (path === "releases" && init?.method === "POST") {
				if (failRelease) {
					failRelease = false;
					return new Response(null, { status: 500 });
				}
				const body = JSON.parse(String(init.body)) as {
					tag_name: string;
					target_commitish: string;
					make_latest?: string;
				};
				const refSha = annotateReleases
					? `annotation-for-${body.tag_name}`
					: body.target_commitish;
				if (annotateReleases) {
					annotatedTags.set(refSha, body.target_commitish);
				}
				refs.set(`tags/${body.tag_name}`, refSha);
				releases.push(body.tag_name);
				releaseTargets.set(body.tag_name, {
					sha: body.target_commitish,
					makeLatest: body.make_latest,
				});
				if (body.make_latest !== "false") {
					latestTag = body.tag_name;
				}
				return new Response(null, { status: 201 });
			}
			throw new Error(`Unexpected request: ${init?.method} ${path}`);
		};
		async function run(
			pkg: UpdatedPackage,
			sha: string,
			deploy = true,
			mergeSha?: string
		) {
			const context = {
				apiUrl: "https://api.github.test",
				repository: "cloudflare/workers-sdk",
				token: "test-token",
				sha,
				mergeSha,
				fetchImpl,
			};
			const { releasePackages, deploymentErrors } = await deployNonNpmPackages(
				[pkg],
				new Set(deploy ? [pkg.name] : []),
				createDeploymentJournal(context)
			);
			await finalizeGitHubReleases(
				releasePackages.map((candidate) => ({
					...candidate,
					notes: "Release notes",
				})),
				context
			);
			return deploymentErrors;
		}
		return {
			older,
			newer,
			refs,
			run,
			releases,
			releaseTargets,
			getLatestTag: () => latestTag,
			failNextRelease: () => {
				failRelease = true;
			},
			failNextConfirmation: () => {
				failConfirmation = true;
			},
		};
	}

	it("orders squash merges on main but tags each deployed candidate, including on retry", async ({
		expect,
	}) => {
		const { older, newer, refs, run, releaseTargets, failNextRelease } =
			setup();
		failNextRelease();
		await expect(run(older, "candidate-a", true, "older")).rejects.toThrow(
			"HTTP 500"
		);
		await run(older, "candidate-a", true, "older");
		refs.set("tags/workers-sdk-published/candidate-a", "older");
		await run(newer, "candidate-b", true, "newer");
		expect(spawnSync).toHaveBeenCalledTimes(2);
		expect(
			refs.get(`tags/workers-sdk-deployments/${newer.name}/latest-attempt`)
		).toBe("newer");
		expect(releaseTargets.get(`${older.name}@${older.version}`)).toEqual({
			sha: "candidate-a",
			makeLatest: "true",
		});
		expect(releaseTargets.get(`${newer.name}@${newer.version}`)).toEqual({
			sha: "candidate-b",
			makeLatest: "true",
		});
	});

	it("does not replace the repository's latest release when an older npm release retries", async ({
		expect,
	}) => {
		const { run, releaseTargets, getLatestTag, failNextRelease } = setup();
		const older = { name: "wrangler", version: "4.0.0" };
		const newer = { name: "miniflare", version: "3.0.0" };
		const olderTag = `${older.name}@${older.version}`;
		const newerTag = `${newer.name}@${newer.version}`;
		failNextRelease();
		await expect(run(older, "older", false)).rejects.toThrow("HTTP 500");
		await run(newer, "newer", false);
		await run(older, "older", false);
		expect(releaseTargets.get(olderTag)).toEqual({
			sha: "older",
			makeLatest: "false",
		});
		expect(getLatestTag()).toBe(newerTag);
		expect(spawnSync).not.toHaveBeenCalled();
	});

	it("promotes a stable release from a newer commit past an annotated Latest tag", async ({
		expect,
	}) => {
		const { older, newer, run, getLatestTag } = setup({
			annotateReleases: true,
		});
		await run(older, "older", false);
		await run(newer, "newer", false);
		expect(getLatestTag()).toBe(`${newer.name}@${newer.version}`);
	});

	it.for(["older", "newer"])(
		"finalizes 0.4.9 from the %s commit after 0.4.10 ships, without redeploying 0.4.9",
		async (retrySha, { expect }) => {
			const { older, newer, run, releases, releaseTargets, failNextRelease } =
				setup();
			failNextRelease();
			await expect(run(older, "older")).rejects.toThrow("HTTP 500");
			expect(releases).toEqual([]);
			await run(newer, "newer");
			await run(older, retrySha);
			expect(spawnSync).toHaveBeenCalledTimes(2);
			expect(releases).toEqual([
				`${newer.name}@${newer.version}`,
				`${older.name}@${older.version}`,
			]);
			expect(releaseTargets.get(`${older.name}@${older.version}`)).toEqual({
				sha: "older",
				makeLatest: "false",
			});
		}
	);

	it.for([false, true])(
		"handles a failed confirmation write with a newer intervening attempt: %s",
		async (newerAttempt, { expect }) => {
			const { older, newer, run, releases, failNextConfirmation } = setup();
			failNextConfirmation();
			expect((await run(older, "older")).get(older.name)).toContain("HTTP 500");
			expect(spawnSync).toHaveBeenCalledTimes(1);
			expect(releases).toEqual([]);
			if (newerAttempt) {
				await run(newer, "newer");
			}
			await run(older, "older");
			expect(spawnSync).toHaveBeenCalledTimes(2);
			const released = newerAttempt ? newer : older;
			expect(releases).toEqual([`${released.name}@${released.version}`]);
		}
	);

	it("does not redeploy or release an unconfirmed older deployment after a newer attempt", async ({
		expect,
	}) => {
		const { older, newer, run, releases } = setup();
		vitest
			.mocked(spawnSync)
			.mockReturnValueOnce({ ...successfulSpawn, status: 1 });
		expect((await run(older, "older")).get(older.name)).toContain("status 1");
		vitest
			.mocked(spawnSync)
			.mockReturnValueOnce({ ...successfulSpawn, status: 1 });
		expect((await run(newer, "newer")).get(newer.name)).toContain("status 1");
		await run(older, "older");
		expect(spawnSync).toHaveBeenCalledTimes(2);
		expect(releases).toEqual([]);
	});

	it("allows a failed current deployment to retry and release", async ({
		expect,
	}) => {
		const { older, run, releases } = setup();
		vitest
			.mocked(spawnSync)
			.mockReturnValueOnce({ ...successfulSpawn, status: 1 });
		await run(older, "older");
		expect(releases).toEqual([]);
		await run(older, "older");
		expect(spawnSync).toHaveBeenCalledTimes(2);
		expect(releases).toEqual([`${older.name}@${older.version}`]);
	});
});
