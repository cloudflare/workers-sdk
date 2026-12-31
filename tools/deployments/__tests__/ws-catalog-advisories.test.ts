import { it } from "vitest";
import { loadCatalog } from "../validate-catalog-usage";

// `ws` advisories GHSA-rx28-c24h-x234 and GHSA-w7p6-25gg-jppr are fixed in 8.23.2,
// GHSA-8862-65x6-997w and GHSA-25qv-j4h4-x525 in 8.23.4 (#17928).
const MINIMUM_PATCHED_WS = [8, 23, 4];

it("pins `ws` in the workspace catalog to a release with the security fixes", ({
	expect,
}) => {
	const version = loadCatalog().get("ws");
	expect(version).toMatch(/^\d+\.\d+\.\d+$/);

	const [major, minor, patch] = (version ?? "").split(".").map(Number);
	const [minMajor, minMinor, minPatch] = MINIMUM_PATCHED_WS;
	const isPatched =
		major > minMajor ||
		(major === minMajor &&
			(minor > minMinor || (minor === minMinor && patch >= minPatch)));

	expect(
		isPatched,
		`ws is pinned to ${version}, but its advisories are only fixed in ${MINIMUM_PATCHED_WS.join(".")}`
	).toBe(true);
});
