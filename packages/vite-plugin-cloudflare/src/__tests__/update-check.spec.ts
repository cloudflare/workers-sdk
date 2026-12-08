import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { removeDirSync } from "@cloudflare/workers-utils";
import { createLogger } from "vite";
import { test as baseTest, describe, vi } from "vitest";
import { fetchLatestNpmVersion } from "../update-check";
import type * as vite from "vite";

const PACKAGE_NAME = "@cloudflare/vite-plugin";
const PACKUMENT_URL = "https://registry.npmjs.org/%40cloudflare%2Fvite-plugin";

const COMPATIBILITY_DATE_WARNING =
	'The latest compatibility date supported by the installed Cloudflare Workers Runtime is "2026-12-01",\n' +
	'but you\'ve requested "2026-12-08". Falling back to "2026-12-01"...';

type Packument = {
	"dist-tags": Record<string, string>;
	versions: Record<string, { deprecated?: string }>;
};

interface MockRegistry {
	/** The URLs fetched by the update check, in order. */
	requestedUrls: string[];
	/** Serve `response` for every later request. */
	respondWith(response: Packument | Response): void;
}

const test = baseTest.extend<{ cacheDir: string; registry: MockRegistry }>({
	cacheDir: [
		// oxlint-disable-next-line no-empty-pattern -- Vitest requires the 1st argument to use object destructuring
		async ({}, use) => {
			const cacheDir = mkdtempSync(
				path.join(tmpdir(), "vite-plugin-update-check-")
			);
			// `os.tmpdir()` reads these at call time, so pointing them at a fresh
			// directory isolates the on-disk cache between tests (and from the
			// real cache on the developer's machine).
			vi.stubEnv("TMPDIR", cacheDir);
			vi.stubEnv("TEMP", cacheDir);
			vi.stubEnv("TMP", cacheDir);
			await use(cacheDir);
			vi.unstubAllEnvs();
			removeDirSync(cacheDir);
		},
		{ auto: true },
	],
	registry: [
		// oxlint-disable-next-line no-empty-pattern -- Vitest requires the 1st argument to use object destructuring
		async ({}, use) => {
			const requestedUrls: string[] = [];
			// Fail by default, so that no test can reach the real registry.
			let response: Packument | Response = new Response("Not found", {
				status: 404,
			});
			vi.stubGlobal(
				"fetch",
				vi.fn(async (input: string | URL) => {
					requestedUrls.push(String(input));
					return response instanceof Response
						? response.clone()
						: Response.json(response);
				})
			);
			await use({
				requestedUrls,
				respondWith(next) {
					response = next;
				},
			});
			vi.unstubAllGlobals();
		},
		{ auto: true },
	],
});

function packument(
	distTags: Record<string, string>,
	versions: Record<string, { deprecated?: string }>
): Packument {
	return { "dist-tags": distTags, versions };
}

function cacheFilePath(cacheDir: string, distTag: string) {
	return path.join(
		cacheDir,
		"update-check",
		`${PACKAGE_NAME.replace("/", "-")}-${distTag}.json`
	);
}

describe("fetchLatestNpmVersion", () => {
	test("compares stable versions against the latest-1 dist tag rather than latest", async ({
		expect,
		cacheDir,
		registry,
	}) => {
		registry.respondWith(
			packument(
				{ latest: "2.0.0", "latest-1": "1.72.3" },
				{ "1.9.0": {}, "1.72.3": {}, "2.0.0": {} }
			)
		);

		await expect(fetchLatestNpmVersion(PACKAGE_NAME, "1.9.0")).resolves.toEqual(
			{ status: "update-available", latest: "1.72.3" }
		);
		expect(registry.requestedUrls).toEqual([PACKUMENT_URL]);
		expect(
			JSON.parse(readFileSync(cacheFilePath(cacheDir, "latest-1"), "utf8"))
		).toMatchObject({ latest: "1.72.3" });
	});

	test("reports up-to-date on the latest-1 dist tag version even when latest is newer", async ({
		expect,
		registry,
	}) => {
		registry.respondWith(
			packument(
				{ latest: "2.0.0", "latest-1": "1.72.3" },
				{ "1.72.3": {}, "2.0.0": {} }
			)
		);

		await expect(
			fetchLatestNpmVersion(PACKAGE_NAME, "1.72.3")
		).resolves.toEqual({ status: "up-to-date" });
	});

	test("falls back to the newest non-deprecated release below a deprecated latest-1 version", async ({
		expect,
		registry,
	}) => {
		registry.respondWith(
			packument(
				{ latest: "2.0.0", "latest-1": "1.72.3" },
				{
					"1.72.1": {},
					"1.72.2": {},
					"1.72.3": { deprecated: "broken" },
					"2.0.0": {},
				}
			)
		);

		await expect(
			fetchLatestNpmVersion(PACKAGE_NAME, "1.72.1")
		).resolves.toEqual({ status: "update-available", latest: "1.72.2" });
	});

	test("reports a failure instead of using latest when the latest-1 dist tag does not exist", async ({
		expect,
		registry,
	}) => {
		registry.respondWith(
			packument({ latest: "2.0.0" }, { "1.72.1": {}, "2.0.0": {} })
		);

		await expect(
			fetchLatestNpmVersion(PACKAGE_NAME, "1.72.1")
		).resolves.toEqual({ status: "failed" });
	});

	test("ignores a latest lookup cached by an earlier version of the plugin", async ({
		expect,
		cacheDir,
		registry,
	}) => {
		const latestCacheFile = cacheFilePath(cacheDir, "latest");
		await mkdir(path.dirname(latestCacheFile), { recursive: true });
		writeFileSync(
			latestCacheFile,
			JSON.stringify({ latest: "2.0.0", lastUpdate: Date.now() })
		);
		registry.respondWith(
			packument(
				{ latest: "2.0.0", "latest-1": "1.72.3" },
				{ "1.72.3": {}, "2.0.0": {} }
			)
		);

		await expect(
			fetchLatestNpmVersion(PACKAGE_NAME, "1.72.1")
		).resolves.toEqual({ status: "update-available", latest: "1.72.3" });
	});

	test("compares pre-release versions against the beta dist tag", async ({
		expect,
		cacheDir,
		registry,
	}) => {
		registry.respondWith(
			packument(
				{ latest: "2.0.0", "latest-1": "1.72.3", beta: "0.0.0-def456" },
				{ "0.0.0-abc123": {}, "0.0.0-def456": {}, "1.72.3": {}, "2.0.0": {} }
			)
		);

		await expect(
			fetchLatestNpmVersion(PACKAGE_NAME, "0.0.0-abc123")
		).resolves.toEqual({ status: "update-available", latest: "0.0.0-def456" });
		expect(
			JSON.parse(readFileSync(cacheFilePath(cacheDir, "beta"), "utf8"))
		).toMatchObject({ latest: "0.0.0-def456" });
	});

	test("reports a failure when the registry responds with an error", async ({
		expect,
		registry,
	}) => {
		registry.respondWith(
			new Response("Internal Server Error", { status: 500 })
		);

		await expect(
			fetchLatestNpmVersion(PACKAGE_NAME, "1.72.1")
		).resolves.toEqual({ status: "failed" });
	});
});

describe("compatibility date fallback warning", () => {
	async function warnAboutCompatibilityDate() {
		// `checkForNpmUpdate()` memoises its result for the process lifetime, so
		// each test needs fresh modules.
		vi.resetModules();
		const { ViteMiniflareLogger } = await import("../miniflare-options");
		const { checkForNpmUpdate } = await import("../update-check");
		const logger = createLogger("info");
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

		new ViteMiniflareLogger({
			logLevel: "info",
			logger,
		} as vite.ResolvedConfig).warn(COMPATIBILITY_DATE_WARNING);
		// The logger's own `then()` callback runs before this `await` resumes.
		await checkForNpmUpdate();

		return warn;
	}

	test("recommends the latest-1 dist tag version rather than latest", async ({
		expect,
		registry,
	}) => {
		registry.respondWith(
			packument(
				{ latest: "2.0.0", "latest-1": "1.999.0" },
				{ "1.999.0": {}, "2.0.0": {} }
			)
		);

		const warn = await warnAboutCompatibilityDate();

		expect(registry.requestedUrls).toEqual([PACKUMENT_URL]);
		expect(warn.mock.calls).toEqual([
			[
				`${COMPATIBILITY_DATE_WARNING}\n` +
					"Features enabled by your requested compatibility date may not be available.\n" +
					"Upgrade to `@cloudflare/vite-plugin@1.999.0` to remove this warning.",
			],
		]);
	});

	test("is not shown when only latest is newer than the installed version", async ({
		expect,
		registry,
	}) => {
		registry.respondWith(
			packument(
				{ latest: "2.0.0", "latest-1": "1.0.0" },
				{ "1.0.0": {}, "2.0.0": {} }
			)
		);

		const warn = await warnAboutCompatibilityDate();

		expect(warn).not.toHaveBeenCalled();
	});

	test("is not shown when the latest-1 dist tag does not exist", async ({
		expect,
		registry,
	}) => {
		registry.respondWith(packument({ latest: "2.0.0" }, { "2.0.0": {} }));

		const warn = await warnAboutCompatibilityDate();

		expect(warn).not.toHaveBeenCalled();
	});
});
