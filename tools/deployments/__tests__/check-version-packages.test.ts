import { it } from "vitest";
import { includesVersionPackages } from "../check-version-packages";

it("matches the release anywhere up to the candidate, regardless of file changes", ({
	expect,
}) => {
	const entries = [
		"first-release-prep",
		"changeset-release/main",
		"next-fix",
	].map((headRefName, position) => ({
		position,
		headCommit: { oid: `sha-${position}` },
		pullRequest: { headRefName, isCrossRepository: false },
	}));
	expect(includesVersionPackages(entries, "sha-0")).toBe(false);
	expect(includesVersionPackages(entries, "sha-1")).toBe(true);
	expect(includesVersionPackages(entries, "sha-2")).toBe(true);
	expect(() => includesVersionPackages(entries, "stale")).toThrow(
		"No merge queue entry"
	);
});

it("ignores a fork using the release branch name", ({ expect }) => {
	expect(
		includesVersionPackages(
			[
				{
					position: 1,
					headCommit: { oid: "candidate" },
					pullRequest: {
						headRefName: "changeset-release/main",
						isCrossRepository: true,
					},
				},
			],
			"candidate"
		)
	).toBe(false);
});
