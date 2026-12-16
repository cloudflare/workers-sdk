import timers from "node:timers/promises";
import { describe, it, vi } from "vitest";
import {
	finalizeGitHubReleases,
	getReleaseNotes,
} from "../finalize-github-releases";

const options = {
	apiUrl: "https://api.example.com",
	repository: "example/repo",
	sha: "release-sha",
	token: "test-token",
};
const pkg = { name: "@example/private", version: "1.0.0-beta.1" };
const tag = `${pkg.name}@${pkg.version}`;

function missing() {
	return new Response(null, { status: 404 });
}

function ref(sha = options.sha, type = "commit") {
	return Response.json({ object: { type, sha } });
}

describe("finalizeGitHubReleases", () => {
	it("creates the release and its missing tag at the workflow commit", async ({
		expect,
	}) => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(missing())
			.mockResolvedValueOnce(new Response(null, { status: 201 }))
			.mockResolvedValueOnce(ref());
		await finalizeGitHubReleases([{ ...pkg, notes: "Release notes" }], {
			...options,
			fetchImpl,
		});
		expect(
			fetchImpl.mock.calls.map(([url, init]) => [
				String(url).split("/repo/")[1],
				init?.method,
			])
		).toEqual([
			["git/ref/tags/%40example/private%401.0.0-beta.1", "GET"],
			["releases", "POST"],
			["git/ref/tags/%40example/private%401.0.0-beta.1", "GET"],
		]);
		expect(fetchImpl.mock.calls[1]?.[1]?.body).toBe(
			JSON.stringify({
				name: tag,
				tag_name: tag,
				target_commitish: options.sha,
				body: "Release notes",
				prerelease: true,
				make_latest: "false",
			})
		);
	});

	it("creates only a tag when there are no release notes", async ({
		expect,
	}) => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(missing())
			.mockResolvedValueOnce(new Response(null, { status: 201 }))
			.mockResolvedValueOnce(ref());
		await finalizeGitHubReleases([pkg], { ...options, fetchImpl });
		expect(fetchImpl).toHaveBeenCalledWith(
			`${options.apiUrl}/repos/${options.repository}/git/refs`,
			expect.objectContaining({
				method: "POST",
				body: JSON.stringify({ ref: `refs/tags/${tag}`, sha: options.sha }),
			})
		);
	});

	it("backs off on missing refs without repeating the release POST", async ({
		expect,
	}) => {
		const sleep = vi.spyOn(timers, "setTimeout").mockResolvedValue(undefined);
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(missing())
			.mockResolvedValueOnce(new Response(null, { status: 201 }))
			.mockResolvedValueOnce(missing())
			.mockResolvedValueOnce(missing())
			.mockResolvedValueOnce(ref());
		await finalizeGitHubReleases([{ ...pkg, notes: "Release notes" }], {
			...options,
			fetchImpl,
		});
		expect(sleep.mock.calls.map(([delay]) => delay)).toEqual([1_000, 2_000]);
		expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual([
			"GET",
			"POST",
			"GET",
			"GET",
			"GET",
		]);
	});

	it.for(["missing", "stalled"])(
		"stops after 30 seconds for a %s tag lookup after creating a ref",
		async (lookup, { expect, onTestFinished }) => {
			vi.useFakeTimers({ now: 0 });
			onTestFinished(() => {
				vi.useRealTimers();
			});
			const fetchImpl = vi
				.fn<typeof fetch>()
				.mockResolvedValueOnce(missing())
				.mockResolvedValueOnce(new Response(null, { status: 201 }))
				.mockImplementation(async (_, init) => {
					if (lookup === "stalled") {
						return timers.setTimeout(60_000, missing(), {
							signal: init?.signal ?? undefined,
						});
					}
					return missing();
				});
			const result = expect(
				finalizeGitHubReleases([pkg], { ...options, fetchImpl })
			).rejects.toThrow(`GitHub tag ${tag} was not created at ${options.sha}`);
			await Promise.all([result, vi.runAllTimersAsync()]);
			expect(Date.now()).toBe(30_000);
			expect(
				fetchImpl.mock.calls.filter(([, init]) => init?.method === "POST")
			).toHaveLength(1);
		}
	);

	it("fails immediately if the new tag points to the wrong commit", async ({
		expect,
	}) => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(missing())
			.mockResolvedValueOnce(new Response(null, { status: 201 }))
			.mockResolvedValueOnce(ref("wrong-sha"));
		await expect(
			finalizeGitHubReleases([pkg], { ...options, fetchImpl })
		).rejects.toThrow("does not point to release commit");
		expect(fetchImpl).toHaveBeenCalledTimes(3);
	});

	it("does not update an existing annotated tag and release on a rerun", async ({
		expect,
	}) => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(ref("annotated-sha", "tag"))
			.mockResolvedValueOnce(ref())
			.mockResolvedValueOnce(Response.json({ tag_name: tag }))
			.mockResolvedValueOnce(ref());
		await finalizeGitHubReleases([{ ...pkg, notes: "Release notes" }], {
			...options,
			fetchImpl,
		});
		expect(fetchImpl.mock.calls.map(([, init]) => init?.method)).toEqual([
			"GET",
			"GET",
			"GET",
			"GET",
		]);
	});

	it("rejects a tag on the wrong commit before writing a release", async ({
		expect,
	}) => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(ref("wrong-sha"));
		await expect(
			finalizeGitHubReleases([{ ...pkg, notes: "Release notes" }], {
				...options,
				fetchImpl,
			})
		).rejects.toThrow("does not point to release commit");
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it("surfaces API write failures instead of continuing", async ({
		expect,
	}) => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(missing())
			.mockResolvedValueOnce(new Response(null, { status: 422 }));
		await expect(
			finalizeGitHubReleases([{ ...pkg, notes: "Release notes" }], {
				...options,
				fetchImpl,
			})
		).rejects.toThrow("GitHub POST releases failed: HTTP 422");
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});
});

it("extracts only the requested changelog entry, including its nested headings and code", ({
	expect,
}) => {
	const notes =
		"### Patch Changes\n\n```md\n## example heading\n```\n\n- Fix release tags";
	const changelog = `# private\n\n## 2.0.0\n\nNewer\n\n## 1.0.0\n\n${notes}\n\n## 0.9.0\n\nOlder`;
	expect(getReleaseNotes(changelog, "1.0.0")).toBe(notes);
	expect(getReleaseNotes(changelog, "3.0.0")).toBeUndefined();
});
