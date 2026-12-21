import { readFileSync, writeFileSync } from "node:fs";
import { getInstalledPackageVersion } from "@cloudflare/autoconfig";
import { getSubdomainValues } from "@cloudflare/deploy-helpers";
import { DEFAULT_COMPAT_DATE } from "@cloudflare/workers-utils";
import {
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
/* eslint-disable-next-line no-restricted-imports --
 * Uses expect in MSW handlers outside test callbacks
 * TODO: remove this `expect` import
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearOutputFilePath } from "../../output";
import { detectAgent } from "../../utils/detect-agent";
import { mockAccountId, mockApiToken } from "../helpers/mock-account-id";
import { mockConsoleMethods } from "../helpers/mock-console";
import { clearDialogs, mockConfirm, mockPrompt } from "../helpers/mock-dialogs";
import { mockGetZones } from "../helpers/mock-get-zone-from-host";
import { useMockIsTTY } from "../helpers/mock-istty";
import { mockUploadWorkerRequest } from "../helpers/mock-upload-worker";
import { mockGetSettings } from "../helpers/mock-worker-settings";
import {
	mockGetWorkerSubdomain,
	mockSubDomainRequest,
	mockUpdateWorkerSubdomain,
} from "../helpers/mock-workers-subdomain";
import { mockGetZoneWorkerRoutes } from "../helpers/mock-zone-routes";
import { createFetchResult, msw } from "../helpers/msw";
import { mswListNewDeploymentsLatestFull } from "../helpers/msw/handlers/versions";
import { runWrangler } from "../helpers/run-wrangler";
import { writeWorkerSource } from "../helpers/write-worker-source";
import {
	mockDeploymentsListRequest,
	mockLastDeploymentRequest,
	mockPatchScriptSettings,
	mockPublishRoutesRequest,
} from "./helpers";
import type { RawConfig } from "@cloudflare/workers-utils/config";

vi.mock("command-exists");

vi.mock("../../package-manager", async (importOriginal) => ({
	...(await importOriginal()),
	sniffUserAgent: () => "npm",
	getPackageManager() {
		return {
			type: "npm",
			npx: "npx",
		};
	},
}));

vi.mock("@cloudflare/autoconfig", async (importOriginal) => ({
	...(await importOriginal()),
	runAutoConfig: vi.fn(),
	getInstalledPackageVersion: vi.fn(),
}));
vi.mock("@cloudflare/cli-shared-helpers/command");

describe("deploy", () => {
	mockAccountId();
	mockApiToken();
	runInTempDir();
	const { setIsTTY } = useMockIsTTY();
	const std = mockConsoleMethods();

	beforeEach(() => {
		vi.stubGlobal("setTimeout", (fn: () => void) => {
			setImmediate(fn);
		});
		setIsTTY(true);
		mockLastDeploymentRequest();
		mockDeploymentsListRequest();
		mockPatchScriptSettings();
		mockGetSettings();
		msw.use(...mswListNewDeploymentsLatestFull);
		// Pretend all R2 buckets exist for the purposes of deployment testing.
		// Otherwise, wrangler deploy would try to provision them. The provisioning
		// behaviour is tested in provision.test.ts
		msw.use(
			http.get("*/accounts/:accountId/r2/buckets/:bucketName", async () => {
				return HttpResponse.json(createFetchResult({}));
			}),
			http.get(
				"*/accounts/:accountId/workers/scripts/:scriptName/secrets",
				() => HttpResponse.json(createFetchResult([]))
			)
		);
		vi.mocked(getInstalledPackageVersion).mockReturnValue(undefined);
	});

	afterEach(() => {
		vi.mocked(detectAgent).mockReturnValue({ isAgent: false, id: null });
		vi.unstubAllGlobals();
		clearDialogs();
		clearOutputFilePath();
	});

	describe("workers_dev defaults", () => {
		const tests = [
			// workers_dev
			{
				name: "workers_dev=undefined, routes empty",
				config_workers_dev: undefined,
				config_preview_urls: false,
				config_routes: [],
				expected: {
					workers_dev: true,
					preview_urls: false,
				},
			},
			{
				name: "workers_dev=undefined, routes populated",
				config_workers_dev: undefined,
				config_preview_urls: false,
				config_routes: ["https://example.com/*"],
				expected: {
					workers_dev: false,
					preview_urls: false,
				},
			},
			{
				name: "workers_dev override, routes empty",
				config_workers_dev: false,
				config_preview_urls: false,
				config_routes: [],
				expected: {
					workers_dev: false,
					preview_urls: false,
				},
			},
			{
				name: "workers_dev override, routes populated",
				config_workers_dev: true,
				config_preview_urls: false,
				config_routes: ["https://example.com/*"],
				expected: {
					workers_dev: true,
					preview_urls: false,
				},
			},
			// workers_dev object form
			{
				name: "workers_dev={ http: false }, routes empty",
				config_workers_dev: { http: false },
				config_preview_urls: false,
				config_routes: [],
				expected: {
					workers_dev: false,
					preview_urls: false,
				},
			},
			{
				name: "workers_dev={ email: true }, routes empty",
				config_workers_dev: { email: true },
				config_preview_urls: false,
				config_routes: [],
				expected: {
					workers_dev: true,
					preview_urls: false,
				},
			},
			// preview_urls
			{
				name: "preview_urls=undefined, workers_dev=default=true",
				config_workers_dev: undefined,
				config_preview_urls: undefined,
				config_routes: [],
				expected: {
					workers_dev: true,
					preview_urls: undefined,
				},
			},
			{
				name: "preview_urls=undefined, workers_dev=default=false",
				config_workers_dev: undefined,
				config_preview_urls: undefined,
				config_routes: ["https://example.com/*"],
				expected: {
					workers_dev: false,
					preview_urls: undefined,
				},
			},
			{
				name: "preview_urls=undefined, workers_dev=explicit=true",
				config_workers_dev: true,
				config_preview_urls: undefined,
				config_routes: ["https://example.com/*"],
				expected: {
					workers_dev: true,
					preview_urls: undefined,
				},
			},
			{
				name: "preview_urls override",
				config_workers_dev: true,
				config_preview_urls: false,
				config_routes: ["https://example.com/*"],
				expected: {
					workers_dev: true,
					preview_urls: false,
				},
			},
		];
		it.each(tests)(
			"$name",
			async ({
				config_workers_dev,
				config_preview_urls,
				config_routes,
				expected,
			}) => {
				const result = getSubdomainValues(
					config_workers_dev,
					config_preview_urls,
					config_routes
				);
				expect(result).toEqual(expected);
			}
		);
	});
	describe("workers_dev setting", () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it("should include Cloudflare-Workers-Script-Api-Date header", async ({
			expect,
		}) => {
			writeWranglerConfig();
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false });
			mockSubDomainRequest();
			msw.use(
				http.post(
					`*/accounts/:accountId/workers/scripts/:scriptName/subdomain`,
					async ({ request, params }) => {
						expect(params.accountId).toEqual("some-account-id");
						expect(params.scriptName).toEqual("test-name");
						expect(
							request.headers.get("Cloudflare-Workers-Script-Api-Date")
						).toEqual("2025-08-01");
						return HttpResponse.json(
							createFetchResult({ enabled: true, previews_enabled: false })
						);
					},
					{ once: true }
				)
			);

			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should deploy to a workers.dev domain if workers_dev is undefined", async ({
			expect,
		}) => {
			writeWranglerConfig();
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false });
			mockSubDomainRequest();
			mockUpdateWorkerSubdomain({ enabled: true });

			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should deploy successfully if the /subdomain POST request is flaky", async ({
			expect,
		}) => {
			writeWranglerConfig();
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false });
			mockSubDomainRequest();
			mockUpdateWorkerSubdomain({ enabled: true, flakeCount: 1 });

			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should deploy to the workers.dev domain if workers_dev is `true`", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: true,
			});
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockSubDomainRequest();
			mockGetWorkerSubdomain({ enabled: false });
			mockUpdateWorkerSubdomain({ enabled: true });

			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should not try to enable the workers.dev domain if it has been enabled before and previews are in sync", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: true,
			});
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: true });
			mockSubDomainRequest();

			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should sync the workers.dev domain if it has been enabled before but previews should be enabled", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: true,
			});
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: true, previews_enabled: false });
			mockSubDomainRequest();
			mockUpdateWorkerSubdomain({ enabled: true });

			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should sync the workers.dev domain if it has been enabled before but previews should be enabled", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: true,
				preview_urls: false,
			});
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: true, previews_enabled: true });
			mockSubDomainRequest();
			mockUpdateWorkerSubdomain({ enabled: true, previews_enabled: false });

			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should disable the workers.dev domain if workers_dev is `false`", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: false,
			});
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: true });
			mockUpdateWorkerSubdomain({ enabled: false });

			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				No targets deployed for test-name (TIMINGS)
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should not try to disable the workers.dev domain if it is not already available and previews are in sync", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: false,
			});
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false });

			// note the lack of a mock for the subdomain disable request

			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				No targets deployed for test-name (TIMINGS)
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should sync the workers.dev domain if it is not available but previews should be enabled", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: false,
			});
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false, previews_enabled: false });
			mockUpdateWorkerSubdomain({ enabled: false });

			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				No targets deployed for test-name (TIMINGS)
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should sync the workers.dev domain if it is not available but previews should be disabled", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: false,
				preview_urls: false,
			});
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false, previews_enabled: true });
			mockUpdateWorkerSubdomain({ enabled: false, previews_enabled: false });

			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				No targets deployed for test-name (TIMINGS)
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should disable the workers.dev domain if workers_dev is undefined but overwritten to `false` in environment", async ({
			expect,
		}) => {
			writeWranglerConfig({
				env: {
					dev: {
						workers_dev: false,
					},
				},
			});
			writeWorkerSource();
			mockUploadWorkerRequest({
				env: "dev",
			});
			mockGetWorkerSubdomain({ enabled: true, env: "dev" });
			mockUpdateWorkerSubdomain({ enabled: false, env: "dev" });

			await runWrangler("deploy ./index --env dev");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name-dev (TIMINGS)
				No targets deployed for test-name-dev (TIMINGS)
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should disable the workers.dev domain if workers_dev is `true` but overwritten to `false` in environment", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: true,
				env: {
					dev: {
						workers_dev: false,
					},
				},
			});
			writeWorkerSource();
			mockUploadWorkerRequest({
				env: "dev",
			});
			mockGetWorkerSubdomain({ enabled: true, env: "dev" });
			mockUpdateWorkerSubdomain({ enabled: false, env: "dev" });

			await runWrangler("deploy ./index --env dev");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name-dev (TIMINGS)
				No targets deployed for test-name-dev (TIMINGS)
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should deploy to a workers.dev domain if workers_dev is undefined but overwritten to `true` in environment", async ({
			expect,
		}) => {
			writeWranglerConfig({
				env: {
					dev: {
						workers_dev: true,
					},
				},
			});
			writeWorkerSource();
			mockUploadWorkerRequest({
				env: "dev",
			});
			mockGetWorkerSubdomain({ enabled: false, env: "dev" });
			mockSubDomainRequest();
			mockUpdateWorkerSubdomain({ enabled: true, env: "dev" });

			await runWrangler("deploy ./index --env dev");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name-dev (TIMINGS)
				Deployed test-name-dev triggers (TIMINGS)
				  https://test-name-dev.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should deploy to a workers.dev domain if workers_dev is `false` but overwritten to `true` in environment", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: false,
				env: {
					dev: {
						workers_dev: true,
					},
				},
			});
			writeWorkerSource();
			mockUploadWorkerRequest({
				env: "dev",
			});
			mockGetWorkerSubdomain({ enabled: false, env: "dev" });
			mockSubDomainRequest();
			mockUpdateWorkerSubdomain({ enabled: true, env: "dev" });

			await runWrangler("deploy ./index --env dev");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name-dev (TIMINGS)
				Deployed test-name-dev triggers (TIMINGS)
				  https://test-name-dev.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should use the global compatibility_date and compatibility_flags if they are not overwritten by the environment", async ({
			expect,
		}) => {
			writeWranglerConfig({
				compatibility_date: "2022-01-12",
				compatibility_flags: ["no_global_navigator"],
				env: {
					dev: {},
				},
			});
			writeWorkerSource();
			mockUploadWorkerRequest({
				env: "dev",
				expectedCompatibilityDate: "2022-01-12",
				expectedCompatibilityFlags: ["no_global_navigator"],
			});
			mockSubDomainRequest();
			mockGetWorkerSubdomain({ enabled: true, env: "dev" });

			await runWrangler("deploy ./index --env dev");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name-dev (TIMINGS)
				Deployed test-name-dev triggers (TIMINGS)
				  https://test-name-dev.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should use the environment specific compatibility_date and compatibility_flags", async ({
			expect,
		}) => {
			writeWranglerConfig({
				compatibility_date: "2022-01-12",
				compatibility_flags: ["no_global_navigator"],
				env: {
					dev: {
						compatibility_date: "2022-01-13",
						compatibility_flags: ["global_navigator"],
					},
				},
			});
			writeWorkerSource();
			mockUploadWorkerRequest({
				env: "dev",
				expectedCompatibilityDate: "2022-01-13",
				expectedCompatibilityFlags: ["global_navigator"],
			});
			mockGetWorkerSubdomain({ enabled: true, env: "dev" });
			mockSubDomainRequest();

			await runWrangler("deploy ./index --env dev");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name-dev (TIMINGS)
				Deployed test-name-dev triggers (TIMINGS)
				  https://test-name-dev.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should use the command line --compatibility-date and --compatibility-flags if they are specified", async ({
			expect,
		}) => {
			writeWranglerConfig({
				compatibility_date: "2022-01-12",
				compatibility_flags: ["no_global_navigator"],
				env: {
					dev: {
						compatibility_date: "2022-01-13",
						compatibility_flags: ["global_navigator"],
					},
				},
			});
			writeWorkerSource();
			mockUploadWorkerRequest({
				env: "dev",
				expectedCompatibilityDate: "2022-01-14",
				expectedCompatibilityFlags: ["url_standard"],
			});
			mockGetWorkerSubdomain({ enabled: true, env: "dev" });
			mockSubDomainRequest();

			await runWrangler(
				"deploy ./index --env dev --compatibility-date 2022-01-14 --compatibility-flags url_standard"
			);

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name-dev (TIMINGS)
				Deployed test-name-dev triggers (TIMINGS)
				  https://test-name-dev.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should error if a compatibility_date is not available in wrangler.toml or cli args", async ({
			expect,
		}) => {
			setIsTTY(false);
			writeWorkerSource();
			let err: undefined | Error;
			try {
				await runWrangler("deploy ./index.js --name my-worker");
			} catch (e) {
				err = e as Error;
			}

			expect(err?.message.replaceAll(/\d/g, "X")).toMatchInlineSnapshot(`
				"A compatibility_date is required when uploading a Worker. Add the following to your Wrangler configuration file:
				    \`\`\`
				    {"compatibility_date":"XXXX-XX-XX"}
				    \`\`\`
				    Or you could pass it in your terminal as \`--compatibility-date XXXX-XX-XX\`
				See https://developers.cloudflare.com/workers/platform/compatibility-dates for more information."
			`);
		});

		it("should error if a compatibility_date is missing and suggest the correct date", async ({
			expect,
		}) => {
			setIsTTY(false);

			writeWorkerSource();

			await expect(
				async () => await runWrangler("deploy ./index.js --name my-worker")
			).rejects
				.toThrow(`A compatibility_date is required when uploading a Worker. Add the following to your Wrangler configuration file:
    \`\`\`
    {"compatibility_date":"${DEFAULT_COMPAT_DATE}"}
    \`\`\`
    Or you could pass it in your terminal as \`--compatibility-date ${DEFAULT_COMPAT_DATE}\`
See https://developers.cloudflare.com/workers/platform/compatibility-dates for more information.`);
		});

		it("should enable the workers.dev domain if workers_dev is undefined and subdomain is not already available", async ({
			expect,
		}) => {
			writeWranglerConfig();
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false });
			mockSubDomainRequest();
			mockUpdateWorkerSubdomain({ enabled: true });

			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should enable the workers.dev domain if workers_dev is true and subdomain is not already available", async ({
			expect,
		}) => {
			writeWranglerConfig({ workers_dev: true });
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false });
			mockSubDomainRequest();
			mockUpdateWorkerSubdomain({ enabled: true });

			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should get the workers.dev URL from the Worker resource", async ({
			expect,
		}) => {
			vi.stubEnv("WRANGLER_OUTPUT_FILE_PATH", "output.json");
			writeWranglerConfig({ workers_dev: true });
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false });
			mockUpdateWorkerSubdomain({ enabled: true });
			await runWrangler("deploy ./index");

			expect(std.out).toContain("Uploaded test-name");
			expect(std.out).toContain("Current Version ID");
			expect(std.out).toContain("Deployed test-name triggers");
			expect(std.out).toContain(
				"https://test-name.test-sub-domain.workers.dev"
			);
			expect(std.out).not.toContain("No targets deployed");
			expect(std.err).toBe("");

			const outputEntries = readFileSync("output.json", "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line));
			expect(
				outputEntries.find((entry) => entry.type === "deploy")
			).toMatchObject({
				targets: ["https://test-name.test-sub-domain.workers.dev"],
			});
		});

		it("should fail to deploy to the workers.dev domain if email is unverified", async ({
			expect,
		}) => {
			writeWranglerConfig({ workers_dev: true });
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false });
			mockSubDomainRequest();
			msw.use(
				http.post(
					`*/accounts/:accountId/workers/scripts/:scriptName/subdomain`,
					async () => {
						return HttpResponse.json(
							createFetchResult(null, /* success */ false, [
								{
									code: 10034,
									message: "workers.api.error.email_verification_required",
								},
							])
						);
					},
					{ once: true }
				)
			);

			await expect(runWrangler("deploy ./index")).rejects.toMatchObject({
				text: "Please verify your account's email address and try again.",
				notes: [
					{
						text: "Check your email for a verification link, or login to https://dash.cloudflare.com and request a new one.",
					},
					{},
				],
			});
		});

		it("should offer to create a new workers.dev subdomain when publishing to workers_dev without one", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: true,
			});
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false, subdomain: false });
			mockSubDomainRequest("does-not-exist", false);

			mockConfirm({
				text: "Would you like to register a workers.dev subdomain now?",
				result: false,
			});

			await expect(runWrangler("deploy ./index")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: You can either deploy your worker to one or more routes by specifying them in your wrangler.toml file, or register a workers.dev subdomain here:
				https://dash.cloudflare.com/some-account-id/workers/onboarding]
			`);
		});

		describe("brand-new account / first deploy (no workers.dev subdomain yet)", () => {
			// Pretend the Worker does not exist yet so `preUploadApiChecks` treats
			// this as a first-ever upload. This is the scenario where the worker
			// upload API rejects the request with error 10063 until a workers.dev
			// subdomain has been registered for the account.
			function mockWorkerDoesNotExist() {
				msw.use(
					http.get("*/accounts/:accountId/workers/services/:scriptName", () =>
						HttpResponse.json(
							createFetchResult(null, false, [
								{ code: 10090, message: "workers.api.error.service_not_found" },
							])
						)
					)
				);
			}

			it("registers a workers.dev subdomain before uploading a new Worker", async ({
				expect,
			}) => {
				writeWranglerConfig();
				writeWorkerSource();
				mockWorkerDoesNotExist();
				// The account-level subdomain lookup reports "not registered" until we
				// register one before upload.
				mockSubDomainRequest("test-sub-domain", false, true);
				mockUploadWorkerRequest({ useOldUploadApi: true });

				mockConfirm({
					text: "Would you like to register a workers.dev subdomain now?",
					result: true,
				});
				mockPrompt({
					text: "What would you like your workers.dev subdomain to be? It will be accessible at https://<subdomain>.workers.dev",
					result: "test-sub-domain",
				});
				mockConfirm({
					text: "Creating a workers.dev subdomain for your account at https://test-sub-domain.workers.dev. Ok to proceed?",
					result: true,
				});
				msw.use(
					// During registration wrangler checks subdomain availability; the
					// API returns 10032 ("subdomain_unavailable") when the subdomain
					// does not yet exist and so can be registered.
					http.get(
						"*/accounts/:accountId/workers/subdomains/:subdomain",
						() =>
							HttpResponse.json(
								createFetchResult(null, false, [
									{ code: 10032, message: "subdomain_unavailable" },
								])
							),
						{ once: true }
					),
					http.put(
						"*/accounts/:accountId/workers/subdomain",
						async ({ request }) => {
							expect(await request.json()).toEqual({
								subdomain: "test-sub-domain",
							});
							return HttpResponse.json(
								createFetchResult({ subdomain: "test-sub-domain" })
							);
						},
						{ once: true }
					)
				);

				await runWrangler("deploy ./index");

				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					Success! It may take a few minutes for DNS records to update.
					Visit https://dash.cloudflare.com/some-account-id/workers/subdomain to edit your workers.dev subdomain
					Total Upload: xx KiB / gzip: xx KiB
					Worker Startup Time: 100 ms
					Uploaded test-name (TIMINGS)
					Deployed test-name triggers (TIMINGS)
					  https://test-name.test-sub-domain.workers.dev
					Current Version ID: Galaxy-Class"
				`);
				expect(std.warn).toMatchInlineSnapshot(`
					"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mYou need to register a workers.dev subdomain before publishing to workers.dev[0m

					"
				`);
			});

			it("fails when workers.dev subdomain registration is unauthorized", async ({
				expect,
			}) => {
				writeFileSync(
					"package.json",
					JSON.stringify({ name: "agent-project-name" })
				);
				writeWranglerConfig({ name: undefined as unknown as string });
				writeWorkerSource();
				mockWorkerDoesNotExist();
				mockSubDomainRequest("agent-project-name", false, false);
				mockUploadWorkerRequest({
					expectedScriptName: "agent-project-name",
					useOldUploadApi: true,
				});
				vi.mocked(detectAgent).mockReturnValue({
					isAgent: true,
					id: "test-agent",
				});
				msw.use(
					http.get("*/accounts/:accountId/workers/subdomains/:subdomain", () =>
						HttpResponse.json(
							createFetchResult(null, false, [
								{ code: 10032, message: "subdomain_unavailable" },
							])
						)
					),
					http.put("*/accounts/:accountId/workers/subdomain", () =>
						HttpResponse.json(
							createFetchResult(null, false, [
								{ code: 10000, message: "Authentication error" },
							]),
							{ status: 403 }
						)
					)
				);

				await expect(runWrangler("deploy ./index")).rejects.toThrow(
					'Could not automatically register "agent-project-name" as your `workers.dev` subdomain. Register a subdomain at https://dash.cloudflare.com/some-account-id/workers/onboarding.'
				);
			});

			it("uses the project name without prompting when run by an agent", async ({
				expect,
			}) => {
				writeFileSync(
					"package.json",
					JSON.stringify({ name: "agent-project-name" })
				);
				writeWranglerConfig({ name: undefined as unknown as string });
				writeWorkerSource();
				mockWorkerDoesNotExist();
				mockSubDomainRequest("agent-project-name", true, false);
				mockSubDomainRequest("agent-project-name", false, true);
				mockUploadWorkerRequest({
					expectedScriptName: "agent-project-name",
					useOldUploadApi: true,
				});
				mockGetWorkerSubdomain({
					enabled: true,
					expectedScriptName: "agent-project-name",
					subdomain: "agent-project-name",
				});
				vi.mocked(detectAgent).mockReturnValue({
					isAgent: true,
					id: "test-agent",
				});
				msw.use(
					http.get(
						"*/accounts/:accountId/workers/subdomains/:subdomain",
						() =>
							HttpResponse.json(
								createFetchResult(null, false, [
									{ code: 10032, message: "subdomain_unavailable" },
								])
							),
						{ once: true }
					),
					http.put(
						"*/accounts/:accountId/workers/subdomain",
						async ({ request }) => {
							expect(await request.json()).toEqual({
								subdomain: "agent-project-name",
							});
							return HttpResponse.json(
								createFetchResult({ subdomain: "agent-project-name" })
							);
						},
						{ once: true }
					)
				);

				await runWrangler("deploy ./index");

				expect(std.out).toContain(
					'Using the project name "agent-project-name" as the Worker name.'
				);
				expect(std.out).toContain(
					"Visit https://dash.cloudflare.com/some-account-id/workers/subdomain to edit your workers.dev subdomain"
				);
				expect(std.out).toContain(
					"https://agent-project-name.agent-project-name.workers.dev"
				);
			});

			it("fails before uploading when the user declines to register a subdomain", async ({
				expect,
			}) => {
				writeWranglerConfig();
				writeWorkerSource();
				mockWorkerDoesNotExist();
				mockSubDomainRequest("does-not-exist", false);

				mockConfirm({
					text: "Would you like to register a workers.dev subdomain now?",
					result: false,
				});

				// Note: the upload request is deliberately not mocked. The deploy must
				// fail during pre-upload checks, before any upload is attempted
				// (previously the upload request itself failed with a cryptic 10063
				// "You need a workers.dev subdomain in order to proceed" error).
				await expect(runWrangler("deploy ./index")).rejects
					.toThrowErrorMatchingInlineSnapshot(`
					[Error: You can either deploy your worker to one or more routes by specifying them in your wrangler.toml file, or register a workers.dev subdomain here:
					https://dash.cloudflare.com/some-account-id/workers/onboarding]
				`);
			});

			it("uploads a new Worker without prompting when the account already has a subdomain", async ({
				expect,
			}) => {
				writeWranglerConfig();
				writeWorkerSource();
				mockWorkerDoesNotExist();
				// Fetched before upload to confirm that registration is not required.
				mockSubDomainRequest("test-sub-domain");
				mockUploadWorkerRequest({ useOldUploadApi: true });

				await runWrangler("deploy ./index");

				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					Total Upload: xx KiB / gzip: xx KiB
					Worker Startup Time: 100 ms
					Uploaded test-name (TIMINGS)
					Deployed test-name triggers (TIMINGS)
					  https://test-name.test-sub-domain.workers.dev
					Current Version ID: Galaxy-Class"
				`);
				expect(std.warn).toMatchInlineSnapshot(`""`);
			});

			it("falls back to the script subdomain when the newly uploaded Worker is not found", async ({
				expect,
			}) => {
				writeWranglerConfig();
				writeWorkerSource();
				mockWorkerDoesNotExist();
				mockSubDomainRequest("test-sub-domain", true, false);
				mockUploadWorkerRequest({ useOldUploadApi: true });
				const getScriptSubdomain = vi.fn(() =>
					HttpResponse.json(
						createFetchResult({ enabled: true, previews_enabled: true })
					)
				);
				msw.use(
					http.get("*/accounts/some-account-id/workers/workers/test-name", () =>
						HttpResponse.json(
							createFetchResult(null, false, [
								{
									code: 10007,
									message: "This Worker does not exist on your account.",
								},
							]),
							{ status: 404 }
						)
					),
					http.get(
						"*/accounts/some-account-id/workers/scripts/test-name/subdomain",
						getScriptSubdomain
					)
				);

				await runWrangler("deploy ./index");

				expect(getScriptSubdomain).toHaveBeenCalledTimes(1);
				expect(std.out).toContain(
					"https://test-name.test-sub-domain.workers.dev"
				);
				expect(std.out).toContain("Current Version ID: Galaxy-Class");
			});

			it.for([null, undefined])(
				"recovers an interrupted first deploy when script is %s",
				async (script, { expect }) => {
					writeWranglerConfig();
					writeWorkerSource();
					const lookupSubdomain = vi.fn(() =>
						HttpResponse.json(
							createFetchResult({ subdomain: "test-sub-domain" })
						)
					);
					msw.use(
						http.get("*/accounts/:accountId/workers/services/:scriptName", () =>
							HttpResponse.json(
								createFetchResult({
									default_environment: { environment: "production", script },
								})
							)
						),
						http.get("*/accounts/:accountId/workers/subdomain", lookupSubdomain)
					);
					mockUploadWorkerRequest({
						useOldUploadApi: true,
						expectedEntry: () => expect(lookupSubdomain).toHaveBeenCalled(),
					});

					await runWrangler("deploy ./index");

					expect(std.out).toContain("Uploaded test-name");
					expect(std.out).toContain("Current Version ID: Galaxy-Class");
				}
			);

			it("uploads a new Worker when granular auth prevents the account subdomain lookup", async ({
				expect,
			}) => {
				writeWranglerConfig();
				writeWorkerSource();
				mockWorkerDoesNotExist();
				mockUploadWorkerRequest({ useOldUploadApi: true });
				msw.use(
					http.get("*/accounts/:accountId/workers/subdomain", () =>
						HttpResponse.json(
							createFetchResult(null, false, [
								{ code: 10000, message: "Authentication error" },
							]),
							{ status: 403 }
						)
					)
				);

				await runWrangler("deploy ./index");

				expect(std.out).toContain("Uploaded test-name");
				expect(std.out).toContain(
					"https://test-name.test-sub-domain.workers.dev"
				);
				expect(std.out).toContain("Current Version ID");
				expect(std.err).toBe("");
			});

			it("does not check for a workers.dev subdomain when a new Worker only targets routes", async ({
				expect,
			}) => {
				writeWranglerConfig({
					routes: ["http://example.com/*"],
				});
				writeWorkerSource();
				mockWorkerDoesNotExist();
				// A brand-new Worker is uploaded via the old upload API.
				mockUploadWorkerRequest({ useOldUploadApi: true });
				mockGetWorkerSubdomain({ enabled: false });
				mockGetZones(expect, "example.com", [{ id: "example-id" }]);
				mockGetZoneWorkerRoutes(expect, "example-id");
				mockPublishRoutesRequest({ routes: ["http://example.com/*"] });
				// The account-level workers.dev subdomain endpoint is deliberately not
				// mocked: a routes-only deploy does not publish to workers.dev, so the
				// pre-upload check must be skipped entirely. MSW throws on any
				// unhandled request, so a regression that reintroduced the original
				// `!workerExists`-only gate (fetching the subdomain here) would fail.
				await runWrangler("deploy index.js");

				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					Total Upload: xx KiB / gzip: xx KiB
					Worker Startup Time: 100 ms
					Uploaded test-name (TIMINGS)
					Deployed test-name triggers (TIMINGS)
					  http://example.com/*
					Current Version ID: Galaxy-Class"
				`);
				expect(std.err).toMatchInlineSnapshot(`""`);
				expect(std.warn).toMatchInlineSnapshot(`""`);
			});

			it("does not check for a workers.dev subdomain when a new Worker sets workers_dev = false", async ({
				expect,
			}) => {
				writeWranglerConfig({
					workers_dev: false,
				});
				writeWorkerSource();
				mockWorkerDoesNotExist();
				// A brand-new Worker is uploaded via the old upload API.
				mockUploadWorkerRequest({ useOldUploadApi: true });
				mockGetWorkerSubdomain({ enabled: false });
				// As above, the account-level subdomain endpoint must never be hit
				// when the deploy does not target workers.dev.
				await runWrangler("deploy ./index");

				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					Total Upload: xx KiB / gzip: xx KiB
					Worker Startup Time: 100 ms
					Uploaded test-name (TIMINGS)
					No targets deployed for test-name (TIMINGS)
					Current Version ID: Galaxy-Class"
				`);
				expect(std.err).toMatchInlineSnapshot(`""`);
				expect(std.warn).toMatchInlineSnapshot(`""`);
			});
		});

		it("should not deploy to workers.dev if there are any routes defined", async ({
			expect,
		}) => {
			writeWranglerConfig({
				routes: ["http://example.com/*"],
			});
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false });
			// no set-subdomain call
			mockGetZones(expect, "example.com", [{ id: "example-id" }]);
			mockGetZoneWorkerRoutes(expect, "example-id");
			mockPublishRoutesRequest({ routes: ["http://example.com/*"] });
			await runWrangler("deploy index.js");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  http://example.com/*
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should not deploy to workers.dev if there are any routes defined (environments)", async ({
			expect,
		}) => {
			writeWranglerConfig({
				routes: ["http://example.com/*"],
				env: {
					production: {
						routes: ["http://production.example.com/*"],
					},
				},
			});
			writeWorkerSource();
			mockUploadWorkerRequest({
				env: "production",
			});
			mockGetWorkerSubdomain({
				enabled: false,
				env: "production",
			});
			mockGetZones(expect, "production.example.com", [{ id: "example-id" }]);
			mockGetZoneWorkerRoutes(expect, "example-id");
			mockPublishRoutesRequest({
				routes: ["http://production.example.com/*"],
				env: "production",
			});
			await runWrangler("deploy index.js --env production");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name-production (TIMINGS)
				Deployed test-name-production triggers (TIMINGS)
				  http://production.example.com/*
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should not deploy to workers.dev if there are any routes defined (only in environments)", async ({
			expect,
		}) => {
			writeWranglerConfig({
				env: {
					production: {
						routes: ["http://production.example.com/*"],
					},
				},
			});
			writeWorkerSource();
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				env: "production",
			});
			mockGetWorkerSubdomain({
				enabled: false,
				env: "production",
			});
			mockGetZones(expect, "production.example.com", [{ id: "example-id" }]);
			mockGetZoneWorkerRoutes(expect, "example-id");
			mockPublishRoutesRequest({
				routes: ["http://production.example.com/*"],
				env: "production",
			});
			await runWrangler("deploy index.js --env production");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name-production (TIMINGS)
				Deployed test-name-production triggers (TIMINGS)
				  http://production.example.com/*
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("can deploy to both workers.dev and routes if both defined", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: true,
				routes: ["http://example.com/*"],
			});
			writeWorkerSource();
			mockSubDomainRequest();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({
				enabled: false,
				previews_enabled: true,
			});
			mockUpdateWorkerSubdomain({
				enabled: true,
			});
			mockPublishRoutesRequest({
				routes: ["http://example.com/*"],
			});
			await runWrangler("deploy index.js");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				  http://example.com/*
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("can deploy to both workers.dev and routes if both defined (environments: 1)", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: true,
				env: {
					production: {
						routes: ["http://production.example.com/*"],
					},
				},
			});
			writeWorkerSource();
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				env: "production",
			});
			mockGetWorkerSubdomain({
				enabled: false,
				previews_enabled: true,
				env: "production",
			});
			mockUpdateWorkerSubdomain({
				enabled: true,
				env: "production",
			});
			mockPublishRoutesRequest({
				routes: ["http://production.example.com/*"],
				env: "production",
			});
			await runWrangler("deploy index.js --env production");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name-production (TIMINGS)
				Deployed test-name-production triggers (TIMINGS)
				  https://test-name-production.test-sub-domain.workers.dev
				  http://production.example.com/*
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("can deploy to both workers.dev and routes if both defined (environments: 2)", async ({
			expect,
		}) => {
			writeWranglerConfig({
				env: {
					production: {
						workers_dev: true,
						routes: ["http://production.example.com/*"],
					},
				},
			});
			writeWorkerSource();
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				env: "production",
			});
			mockGetWorkerSubdomain({
				enabled: false,
				previews_enabled: true,
				env: "production",
			});
			mockUpdateWorkerSubdomain({
				enabled: true,
				env: "production",
			});
			mockPublishRoutesRequest({
				routes: ["http://production.example.com/*"],
				env: "production",
			});
			await runWrangler("deploy index.js --env production");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name-production (TIMINGS)
				Deployed test-name-production triggers (TIMINGS)
				  https://test-name-production.test-sub-domain.workers.dev
				  http://production.example.com/*
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("will deploy only to routes when workers_dev is false (environments 1) ", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: false,
				env: {
					production: {
						routes: ["http://production.example.com/*"],
					},
				},
			});
			writeWorkerSource();
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				env: "production",
			});
			mockGetWorkerSubdomain({
				enabled: false,
				env: "production",
			});
			mockGetZones(expect, "production.example.com", [{ id: "example-id" }]);
			mockGetZoneWorkerRoutes(expect, "example-id");
			mockPublishRoutesRequest({
				routes: ["http://production.example.com/*"],
				env: "production",
			});
			await runWrangler("deploy index.js --env production");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name-production (TIMINGS)
				Deployed test-name-production triggers (TIMINGS)
				  http://production.example.com/*
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("will deploy only to routes when workers_dev is false (environments 2) ", async ({
			expect,
		}) => {
			writeWranglerConfig({
				env: {
					production: {
						workers_dev: false,
						routes: ["http://production.example.com/*"],
					},
				},
			});
			writeWorkerSource();
			mockSubDomainRequest();
			mockUploadWorkerRequest({
				env: "production",
			});
			mockGetWorkerSubdomain({
				enabled: false,
				env: "production",
			});
			mockGetZones(expect, "production.example.com", [{ id: "example-id" }]);
			mockGetZoneWorkerRoutes(expect, "example-id");
			mockPublishRoutesRequest({
				routes: ["http://production.example.com/*"],
				env: "production",
			});
			await runWrangler("deploy index.js --env production");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name-production (TIMINGS)
				Deployed test-name-production triggers (TIMINGS)
				  http://production.example.com/*
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should warn with TOML syntax if workers_dev default is different from remote when using wrangler.toml", async ({
			expect,
		}) => {
			writeWranglerConfig({}, "./wrangler.toml"); // Default workers_dev should be true, since there's no routes.
			writeWorkerSource();
			mockSubDomainRequest();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false, previews_enabled: true });
			mockUpdateWorkerSubdomain({ enabled: true });
			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mBecause 'workers_dev' is not in your wrangler.toml, it will be enabled for this deployment by default.[0m

				  To override this setting, you can disable workers.dev by explicitly setting 'workers_dev = false'
				  in your wrangler.toml.

				"
			`);
		});
		it("should warn the user if preview_urls default is different from remote", async ({
			expect,
		}) => {
			writeWranglerConfig({}); // Default preview_urls should be same as workers_dev (i.e. true).
			writeWorkerSource();
			mockSubDomainRequest();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: true, previews_enabled: false });
			mockUpdateWorkerSubdomain({ enabled: true });
			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mBecause your 'workers.dev' route is enabled and your 'preview_urls' setting is not in your wrangler.toml, Preview URLs will be enabled for this deployment by default.[0m

				  To override this setting, you can disable Preview URLs by explicitly setting 'preview_urls =
				  false' in your wrangler.toml.

				"
			`);
		});
	});
	describe("workers_dev email", () => {
		/** Mocks the Worker subdomain POST with one response per request, and returns the request bodies. */
		function mockSubdomainPosts(
			...responses: { status?: number; result: unknown; errors?: unknown[] }[]
		) {
			const bodies: Record<string, unknown>[] = [];
			msw.use(
				...responses.map(({ status = 200, result, errors = [] }) =>
					http.post(
						`*/accounts/:accountId/workers/scripts/:scriptName/subdomain`,
						async ({ request }) => {
							bodies.push((await request.json()) as Record<string, unknown>);
							return HttpResponse.json(
								{ success: errors.length === 0, errors, messages: [], result },
								{ status }
							);
						},
						{ once: true }
					)
				)
			);
			return bodies;
		}

		/** Sets up a deploy of an existing Worker whose workers.dev URL is on. */
		function setUpDeploy(workers_dev: RawConfig["workers_dev"]) {
			writeWranglerConfig({ workers_dev });
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockSubDomainRequest();
			mockGetWorkerSubdomain({ enabled: true, previews_enabled: false });
		}

		it("should send email_enabled and print the address when it receives mail", async ({
			expect,
		}) => {
			setUpDeploy({ http: true, email: true });
			const bodies = mockSubdomainPosts({
				result: {
					enabled: true,
					previews_enabled: false,
					email_enabled: true,
					email_active: true,
				},
			});

			await runWrangler("deploy ./index");

			expect(bodies).toEqual([{ enabled: true, email_enabled: true }]);
			expect(std.out).toContain(
				[
					"  https://test-name.test-sub-domain.workers.dev",
					"  Email: test-name@test-sub-domain.workers.dev",
				].join("\n")
			);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should send email_enabled false when email is off", async ({
			expect,
		}) => {
			setUpDeploy({ http: true, email: false });
			const bodies = mockSubdomainPosts({
				result: {
					enabled: true,
					previews_enabled: false,
					email_enabled: false,
					email_active: false,
					email_inactive_reason: "email_off",
				},
			});

			await runWrangler("deploy ./index");

			expect(bodies).toEqual([{ enabled: true, email_enabled: false }]);
			expect(std.out).not.toContain("Email:");
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		const unsetEmail = {
			email_enabled: null,
			email_active: false,
			email_inactive_reason: "email_unset",
		};
		it.for([
			["the boolean form", true, unsetEmail],
			["an object without email", { http: true }, unsetEmail],
			["an API without the email part", true, {}],
		] as const)(
			"should send one request without email_enabled for %s",
			async ([, workers_dev, email], { expect }) => {
				setUpDeploy(workers_dev);
				const bodies = mockSubdomainPosts({
					result: { enabled: true, previews_enabled: false, ...email },
				});

				await runWrangler("deploy ./index");

				expect(bodies).toEqual([{ enabled: true }]);
				expect(std.out).not.toContain("Email:");
				expect(std.warn).toMatchInlineSnapshot(`""`);
			}
		);

		it("should warn and reset an email setting that is on when the config does not set it", async ({
			expect,
		}) => {
			setUpDeploy(true);
			const bodies = mockSubdomainPosts(
				{
					result: {
						enabled: true,
						previews_enabled: false,
						email_enabled: true,
						email_active: true,
					},
				},
				{
					result: {
						enabled: true,
						previews_enabled: false,
						email_enabled: null,
						email_active: false,
						email_inactive_reason: "email_unset",
					},
				}
			);

			await runWrangler("deploy ./index");

			expect(bodies).toEqual([
				{ enabled: true },
				{ enabled: true, email_enabled: null },
			]);
			expect(std.out).not.toContain("Email:");
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mBecause 'workers_dev.email' is not in your wrangler.toml, the workers.dev email address of this Worker will be reset to its default (off during the beta) for this deployment. It was turned on, for example in the dashboard.[0m

				  To keep it on, set 'workers_dev.email' to true in your wrangler.toml.

				"
			`);
		});

		it("should warn and reset an email setting that is off when the config does not set it", async ({
			expect,
		}) => {
			setUpDeploy({ http: true });
			const bodies = mockSubdomainPosts(
				{
					result: {
						enabled: true,
						previews_enabled: false,
						email_enabled: false,
						email_active: false,
						email_inactive_reason: "email_off",
					},
				},
				{
					result: {
						enabled: true,
						previews_enabled: false,
						email_enabled: null,
						email_active: false,
						email_inactive_reason: "email_unset",
					},
				}
			);

			await runWrangler("deploy ./index");

			expect(bodies).toEqual([
				{ enabled: true },
				{ enabled: true, email_enabled: null },
			]);
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mBecause 'workers_dev.email' is not in your wrangler.toml, the workers.dev email address of this Worker will be reset to its default (off during the beta) for this deployment. It was turned off, for example in the dashboard.[0m

				  To keep it off, set 'workers_dev.email' to false in your wrangler.toml.

				"
			`);
		});

		it("should tell the user to turn on the URL when it resets an email setting that is on and the URL is off", async ({
			expect,
		}) => {
			setUpDeploy(false);
			const bodies = mockSubdomainPosts(
				{
					result: {
						enabled: false,
						previews_enabled: false,
						email_enabled: true,
						email_active: false,
						email_inactive_reason: "workers_dev_disabled",
					},
				},
				{
					result: {
						enabled: false,
						previews_enabled: false,
						email_enabled: null,
						email_active: false,
						email_inactive_reason: "workers_dev_disabled",
					},
				}
			);

			await runWrangler("deploy ./index");

			expect(bodies).toEqual([
				{ enabled: false },
				{ enabled: false, email_enabled: null },
			]);
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mBecause 'workers_dev.email' is not in your wrangler.toml, the workers.dev email address of this Worker will be reset to its default (off during the beta) for this deployment. It was turned on, for example in the dashboard.[0m

				  To keep it on, set 'workers_dev.email' to true in your wrangler.toml. The address also needs the
				  workers.dev URL, so set 'workers_dev.http' to true.

				"
			`);
		});

		it.for([
			[{ email: false }, ""],
			[
				{ email: true },
				" The workers.dev email address needs the workers.dev URL, so also set 'workers_dev.email' to false.",
			],
		] as const)(
			"should name the http part when %j turns the workers.dev URL on by default",
			async ([workers_dev, emailAdvice], { expect }) => {
				writeWranglerConfig({ workers_dev });
				writeWorkerSource();
				mockUploadWorkerRequest();
				mockSubDomainRequest();
				mockGetWorkerSubdomain({ enabled: false, previews_enabled: true });
				mockSubdomainPosts({
					result: { enabled: true, previews_enabled: true },
				});

				await runWrangler("deploy ./index");

				const warning = std.warn.replace(/\s+/g, " ");
				expect(warning).toContain(
					"Because 'workers_dev.http' is not in your wrangler.toml, it will be enabled for this deployment by default."
				);
				expect(warning).toContain(
					`To override this setting, you can disable workers.dev by setting 'workers_dev.http' to false in your wrangler.toml.${emailAdvice} `
				);
			}
		);

		it.for([
			[
				"version_without_email",
				"  Email: test-name@test-sub-domain.workers.dev (off: a deployed version does not export email())",
			],
			[
				"not_deployed",
				"  Email: test-name@test-sub-domain.workers.dev (off: the Worker has no deployment)",
			],
			// A reason that Wrangler does not know shows as plain "off".
			[
				"a_future_reason",
				"  Email: test-name@test-sub-domain.workers.dev (off)",
			],
		] as const)(
			"should print the address as off when email is on and the API gives the reason %s",
			async ([reason, line], { expect }) => {
				setUpDeploy({ http: true, email: true });
				mockSubdomainPosts({
					result: {
						enabled: true,
						previews_enabled: false,
						email_enabled: true,
						email_active: false,
						email_inactive_reason: reason,
					},
				});

				await runWrangler("deploy ./index");

				expect(std.out).toContain(
					["  https://test-name.test-sub-domain.workers.dev", line].join("\n")
				);
				expect(std.warn).toMatchInlineSnapshot(`""`);
			}
		);

		// The deploy checks the URL default, because it depends on the routes of the deployed
		// environment, including routes from the command line.
		it.for([
			["the config", ["http://example.com/*"], ""],
			["the command line", [], " --route http://example.com/*"],
		] as const)(
			"should error before the upload when email is on but routes from %s turn the workers.dev URL off",
			async ([, routes, args], { expect }) => {
				writeWranglerConfig({
					routes: [...routes],
					workers_dev: { email: true },
				});
				writeWorkerSource();

				await expect(
					runWrangler(`deploy ./index${args}`)
				).rejects.toThrowErrorMatchingInlineSnapshot(
					`[Error: "workers_dev.email" is true, but the workers.dev URL is off by default because this deployment has routes. The workers.dev email address needs the workers.dev URL: set "workers_dev.http" to true.]`
				);
			}
		);

		it("should deploy without the email part when the account can't use the address", async ({
			expect,
		}) => {
			setUpDeploy({ http: true, email: true });
			const bodies = mockSubdomainPosts(
				{
					status: 401,
					result: null,
					errors: [
						{
							code: 10015,
							message:
								"You do not have access to use workers.dev email. Please ensure it is enabled. If you are an Enterprise user, reach out to your account team.",
						},
					],
				},
				{ result: { enabled: true, previews_enabled: false } }
			);

			await runWrangler("deploy ./index");

			expect(bodies).toEqual([
				{ enabled: true, email_enabled: true },
				{ enabled: true },
			]);
			expect(std.out).toContain(
				"  https://test-name.test-sub-domain.workers.dev"
			);
			expect(std.out).not.toContain("Email:");
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mCould not set the workers.dev email address of this Worker, so "workers_dev.email" was not applied:[0m

				    You do not have access to use workers.dev email. Please ensure it is enabled. If you are an
				  Enterprise user, reach out to your account team. [code: 10015]

				"
			`);
		});

		// For an account without the address, the API stores `email: false` but returns no email
		// fields, so the deploy cannot tell whether the value was applied, and does not warn.
		it("should not warn when the API does not return the email part", async ({
			expect,
		}) => {
			setUpDeploy({ http: true, email: false });
			const bodies = mockSubdomainPosts({
				result: { enabled: true, previews_enabled: false },
			});

			await runWrangler("deploy ./index");

			expect(bodies).toEqual([{ enabled: true, email_enabled: false }]);
			expect(std.out).not.toContain("Email:");
			expect(std.warn).toBe("");
		});

		it("should still fail on other subdomain errors", async ({ expect }) => {
			setUpDeploy({ http: true, email: true });
			mockSubdomainPosts({
				status: 400,
				result: null,
				errors: [{ code: 10021, message: "Some other error" }],
			});

			await expect(runWrangler("deploy ./index")).rejects.toThrow(
				"A request to the Cloudflare API (/accounts/some-account-id/workers/scripts/test-name/subdomain) failed."
			);
		});
	});
	describe("workers_dev mixed state warnings", () => {
		beforeEach(() => {
			vi.stubEnv("WRANGLER_DISABLE_SUBDOMAIN_MIXED_STATE_CHECK", "false");
		});

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		it("should not warn when config is the same as remote", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: false,
				preview_urls: true,
			});
			writeWorkerSource();
			mockSubDomainRequest("test-sub-domain", true, false);
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false, previews_enabled: true });
			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				No targets deployed for test-name (TIMINGS)
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should not warn when workers_dev=false,preview_urls=false", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: false,
				preview_urls: false,
			});
			writeWorkerSource();
			mockSubDomainRequest("test-sub-domain", true, false);
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: true, previews_enabled: true });
			mockUpdateWorkerSubdomain({ enabled: false, previews_enabled: false });
			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				No targets deployed for test-name (TIMINGS)
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should not warn when workers_dev=true,preview_urls=true", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: true,
				preview_urls: true,
			});
			writeWorkerSource();
			mockSubDomainRequest("test-sub-domain", true, false);
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false, previews_enabled: false });
			mockUpdateWorkerSubdomain({ enabled: true, previews_enabled: true });
			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should warn when workers_dev=false,preview_urls=true", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: false,
				preview_urls: true,
			});
			writeWorkerSource();
			mockSubDomainRequest("test-sub-domain", true, false);
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: true, previews_enabled: true });
			mockUpdateWorkerSubdomain({ enabled: false, previews_enabled: true });
			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				No targets deployed for test-name (TIMINGS)
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mYou are disabling the 'workers.dev' subdomain for this Worker, but Preview URLs are still enabled.[0m

				  Preview URLs will automatically generate a unique, shareable link for each new version which will
				  be accessible at:
				    [4mhttps://<VERSION_PREFIX>-test-name.test-sub-domain.workers.dev[0m

				  To prevent this Worker from being unintentionally public, you may want to disable the Preview URLs
				  as well by setting \`preview_urls = false\` in your wrangler.toml.

				"
			`);
		});

		it("should use the Worker preview URL suffix in mixed-state warnings", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: false,
				preview_urls: true,
			});
			writeWorkerSource();
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: true, previews_enabled: true });
			mockUpdateWorkerSubdomain({ enabled: false, previews_enabled: true });
			await runWrangler("deploy ./index");

			expect(std.out).toContain("Uploaded test-name");
			expect(std.warn).toContain(
				"You are disabling the 'workers.dev' subdomain for this Worker, but Preview URLs are still enabled."
			);
			expect(std.warn).toContain(
				"https://<VERSION_PREFIX>-test-name.test-sub-domain.workers.dev"
			);
		});

		it("should warn when workers_dev=true,preview_urls=false", async ({
			expect,
		}) => {
			writeWranglerConfig({
				workers_dev: true,
				preview_urls: false,
			});
			writeWorkerSource();
			mockSubDomainRequest("test-sub-domain", true, false);
			mockUploadWorkerRequest();
			mockGetWorkerSubdomain({ enabled: false, previews_enabled: false });
			mockUpdateWorkerSubdomain({ enabled: true, previews_enabled: false });
			await runWrangler("deploy ./index");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mYou are enabling the 'workers.dev' subdomain for this Worker, but Preview URLs are still disabled.[0m

				  Preview URLs will automatically generate a unique, shareable link for each new version which will
				  be accessible at:
				    [4mhttps://<VERSION_PREFIX>-test-name.test-sub-domain.workers.dev[0m

				  You may want to enable the Preview URLs as well by setting \`preview_urls = true\` in your
				  wrangler.toml.

				"
			`);
		});
	});
});
