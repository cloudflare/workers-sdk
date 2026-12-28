/* eslint-disable @typescript-eslint/no-deprecated -- formData() is the standard Web API for parsing multipart bodies; only deprecated on undici's server-side types */
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { ContainerImagePreparationStatus } from "@cloudflare/containers-shared";
import {
	ACTOR_BINDING_DEPENDS_ON_EXPORT_CODE,
	generatePreviewAlias,
} from "@cloudflare/deploy-helpers";
import { TEMPORARY_TERMS_NOTICE } from "@cloudflare/workers-auth";
import { DEFAULT_COMPAT_DATE } from "@cloudflare/workers-utils";
import {
	runInTempDir,
	writeRedirectedWranglerConfig,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
/* eslint-disable-next-line no-restricted-imports --
 * Uses assert/expect in MSW handlers and top-level mock setup
 * TODO: remove this `expect` import
 */
import { beforeEach, describe, expect, it, test, vi } from "vitest";
import { logger } from "../../logger";
import * as metrics from "../../metrics";
import { dedent } from "../../utils/dedent";
import { mockAccountV4 as mockContainersAccount } from "../cloudchamber/utils";
import { makeApiRequestAsserter } from "../helpers/assert-request";
import { captureRequestsFrom } from "../helpers/capture-requests-from";
import { mockAccountId, mockApiToken } from "../helpers/mock-account-id";
import { mockConsoleMethods } from "../helpers/mock-console";
import { mockConfirm } from "../helpers/mock-dialogs";
import { useMockIsTTY } from "../helpers/mock-istty";
import { mockGetSettings } from "../helpers/mock-worker-settings";
import {
	mockGetWorkerSubdomain,
	mockSubDomainRequest,
} from "../helpers/mock-workers-subdomain";
import { createFetchResult, msw } from "../helpers/msw";
import { runWrangler } from "../helpers/run-wrangler";
import { toString } from "../helpers/serialize-form-data-entry";
import { writeWorkerSource } from "../helpers/write-worker-source";
import type { WorkerMetadata } from "@cloudflare/workers-utils";

describe("versions upload", () => {
	runInTempDir();
	mockAccountId();
	mockApiToken();
	const { setIsTTY } = useMockIsTTY();
	const std = mockConsoleMethods();
	const assertApiRequest = makeApiRequestAsserter(std);
	const temporaryPreviewAccountUrl =
		"https://api.cloudflare.com/client/v4/provisioning/previews";

	/**
	 * Mocks service metadata for a Worker.
	 *
	 * @param result - The service metadata result.
	 * @param options - Controls whether the handler can respond more than once.
	 * @returns Nothing.
	 */
	function mockGetScript(result?: unknown, options: { once?: boolean } = {}) {
		msw.use(
			http.get(
				`*/accounts/:accountId/workers/services/:scriptName`,
				({ params }) => {
					expect(params.scriptName).toMatch(/^test-name(-test)?/);

					return HttpResponse.json(
						createFetchResult(
							result ?? {
								default_environment: {
									script: {
										last_deployed_from: "wrangler",
									},
								},
							}
						)
					);
				},
				{ once: options.once ?? true }
			)
		);
	}

	function mockGetScriptWithTags(tags: string[] | null) {
		mockGetScript({
			default_environment: {
				script: {
					last_deployed_from: "wrangler",
					tags,
				},
			},
		});
	}

	const mockPatchScriptSettings = captureRequestsFrom(
		http.patch(
			`*/accounts/:accountId/workers/scripts/:scriptName/script-settings`,
			async ({ request }) => {
				return HttpResponse.json(
					createFetchResult(await request.clone().json())
				);
			}
		)
	);

	function mockUploadVersion(
		has_preview: boolean,
		flakeCount = 1,
		expectedAnnotations?: Record<string, string | undefined>
	) {
		const requests: Request[] = [];
		msw.use(
			http.post(
				`*/accounts/:accountId/workers/scripts/:scriptName/versions`,
				async ({ params, request }) => {
					requests.push(request.clone());
					const formBody = await request.formData();
					const metadata = JSON.parse(
						await toString(formBody.get("metadata"))
					) as WorkerMetadata;

					if (expectedAnnotations) {
						expect(metadata.annotations).toEqual(expectedAnnotations);
					}

					if (flakeCount > 0) {
						flakeCount--;
						return HttpResponse.error();
					}

					expect(params.scriptName).toMatch(/^test-name(-test)?/);

					return HttpResponse.json(
						createFetchResult({
							id: "51e4886e-2db7-4900-8d38-fbfecfeab993",
							startup_time_ms: 500,
							metadata: {
								has_preview: has_preview,
							},
						})
					);
				}
			)
		);
		return requests;
	}

	/** Parse the WorkerMetadata from a captured upload request */
	async function getMetadata(request: Request) {
		const formBody = await request.clone().formData();
		return JSON.parse(
			await toString(formBody.get("metadata"))
		) as WorkerMetadata;
	}

	beforeEach(() => {
		msw.use(
			http.get("*/applications/:id", () =>
				HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 1000, message: "Application not found" },
					]),
					{ status: 404 }
				)
			)
		);
		// Mock the secrets endpoint that checkRemoteSecretsOverride calls
		msw.use(
			http.get(
				"*/accounts/:accountId/workers/scripts/:scriptName/secrets",
				() => HttpResponse.json(createFetchResult([]))
			)
		);
	});

	/**
	 * Mocks the 6 endpoints that downloadWorkerConfig calls when
	 * last_deployed_from === "dash". The remote config matches a minimal
	 * local wrangler config so the diff is non-destructive by default.
	 * Pass `remoteBindings` to create a destructive diff.
	 */
	function mockRemoteWorkerConfig(remoteBindings: unknown[] = []) {
		msw.use(
			http.get(
				"*/accounts/:accountId/workers/scripts/:serviceName/bindings",
				() => HttpResponse.json(createFetchResult(remoteBindings))
			),
			http.get(
				"*/accounts/:accountId/workers/scripts/:serviceName/routes",
				() => HttpResponse.json(createFetchResult([]))
			),
			http.get("*/accounts/:accountId/workers/domains/records", () =>
				HttpResponse.json(createFetchResult([]))
			),
			http.get(
				"*/accounts/:accountId/workers/scripts/:serviceName/subdomain",
				() =>
					HttpResponse.json(
						createFetchResult({ enabled: false, previews_enabled: false })
					)
			),
			http.get("*/accounts/:accountId/workers/services/:serviceName", () =>
				HttpResponse.json(
					createFetchResult({
						default_environment: {
							environment: "production",
							script: {
								last_deployed_from: "dash",
								tag: "test-tag",
								tags: null,
								compatibility_date: "2024-01-01",
							},
						},
					})
				)
			),
			http.get(
				"*/accounts/:accountId/workers/scripts/:workerName/schedules",
				() => HttpResponse.json(createFetchResult({ schedules: [] }))
			)
		);
	}

	describe("with --temporary", () => {
		mockAccountId({ accountId: null });
		mockApiToken({ apiToken: null });

		test("should create a temporary account in non-interactive mode after printing terms notice", async ({
			expect,
		}) => {
			let previewAccountRequests = 0;
			msw.use(
				http.post(`${temporaryPreviewAccountUrl}/challenge`, () =>
					HttpResponse.json({
						success: true,
						result: {
							challengeToken: "challenge-token",
							seed: Buffer.alloc(32, 1).toString("base64url"),
							k: 2,
							g: 2,
							s: 16,
							expiresAt: 9999999999,
						},
						errors: [],
						messages: [],
					})
				),
				http.post(temporaryPreviewAccountUrl, async () => {
					previewAccountRequests += 1;
					return HttpResponse.json({
						success: true,
						result: {
							account: {
								id: "preview-account-id",
								name: "Preview Account Alpha",
								type: "standard",
								apiToken: "preview-account-token",
								tokenId: "preview-token-id",
								expiresAt: "2027-01-01T00:00:00.000Z",
							},
							claim: {
								token: "claim-token",
								url: "https://dash.cloudflare.com/claim-preview?claimToken=claim-token",
								expiresAt: "2027-01-02T00:00:00.000Z",
							},
						},
						errors: [],
						messages: [],
					});
				})
			);

			mockGetScript();
			mockUploadVersion(false, 0);
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();
			setIsTTY(false);

			await expect(
				runWrangler("versions upload --temporary")
			).resolves.toBeUndefined();

			expect(previewAccountRequests).toBe(1);
			expect(std.err).toContain(TEMPORARY_TERMS_NOTICE);
			expect(std.err).toContain("Temporary account ready:");
			expect(std.err).toContain("Account: Preview Account Alpha (created)");
			expect(std.out).toContain("Uploaded test-name");
		});
	});

	test("should print bindings & startup time on versions upload", async () => {
		mockGetScript();
		mockUploadVersion(false);

		// Setup
		writeWranglerConfig({
			name: "test-name",
			main: "./index.js",
			vars: {
				TEST: "test-string",
				JSON: {
					abc: "def",
					bool: true,
				},
			},
			kv_namespaces: [{ binding: "KV", id: "xxxx-xxxx-xxxx-xxxx" }],
		});
		writeWorkerSource();
		setIsTTY(false);

		const result = runWrangler("versions upload");

		await expect(result).resolves.toBeUndefined();

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Total Upload: xx KiB / gzip: xx KiB
			Worker Startup Time: 500 ms
			Your Worker has access to the following bindings:
			Binding                                   Resource
			env.KV (xxxx-xxxx-xxxx-xxxx)              KV Namespace
			env.TEST ("test-string")                  Environment Variable
			env.JSON ({"abc":"def","bool":true})      Environment Variable

			Uploaded test-name (TIMINGS)
			Worker Version ID: 51e4886e-2db7-4900-8d38-fbfecfeab993"
		`);
	});

	test("should render config vars literally and --var as hidden", async () => {
		mockGetScript();
		mockUploadVersion(false);

		writeWranglerConfig({
			name: "test-name",
			main: "./index.js",
			vars: {
				CONFIG_VAR: "visible value",
			},
		});
		writeWorkerSource();
		setIsTTY(false);

		const result = runWrangler("versions upload --var CLI_VAR:from_cli");

		await expect(result).resolves.toBeUndefined();

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Total Upload: xx KiB / gzip: xx KiB
			Worker Startup Time: 500 ms
			Your Worker has access to the following bindings:
			Binding                               Resource
			env.CONFIG_VAR ("visible value")      Environment Variable
			env.CLI_VAR ("(hidden)")              Environment Variable

			Uploaded test-name (TIMINGS)
			Worker Version ID: 51e4886e-2db7-4900-8d38-fbfecfeab993"
		`);
	});

	test("should accept script as a positional arg", async () => {
		mockGetScript();
		mockUploadVersion(false);

		// Setup
		writeWranglerConfig({
			name: "test-name",
			// i.e. would error if the arg wasn't picked up
			main: "./nope.js",
		});
		writeWorkerSource();
		setIsTTY(false);

		const result = runWrangler("versions upload index.js");

		await expect(result).resolves.toBeUndefined();

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Total Upload: xx KiB / gzip: xx KiB
			Worker Startup Time: 500 ms
			Uploaded test-name (TIMINGS)
			Worker Version ID: 51e4886e-2db7-4900-8d38-fbfecfeab993"
		`);
	});

	test("should print preview url if version has preview", async () => {
		mockGetScript();
		mockUploadVersion(true);
		mockGetWorkerSubdomain({ enabled: true, previews_enabled: true });
		mockSubDomainRequest();

		// Setup
		writeWranglerConfig({
			name: "test-name",
			main: "./index.js",
			vars: {
				TEST: "test-string",
			},
		});
		writeWorkerSource();
		setIsTTY(false);

		const result = runWrangler("versions upload");

		await expect(result).resolves.toBeUndefined();

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Total Upload: xx KiB / gzip: xx KiB
			Worker Startup Time: 500 ms
			Your Worker has access to the following bindings:
			Binding                       Resource
			env.TEST ("test-string")      Environment Variable

			Uploaded test-name (TIMINGS)
			Worker Version ID: 51e4886e-2db7-4900-8d38-fbfecfeab993
			Version Preview URL: https://51e4886e-test-name.test-sub-domain.workers.dev"
		`);
	});

	test("should get the preview URL suffix from the Worker resource", async () => {
		mockGetScript();
		mockUploadVersion(true);
		mockGetWorkerSubdomain({ enabled: true, previews_enabled: true });
		writeWranglerConfig({ name: "test-name", main: "./index.js" });
		writeWorkerSource();
		setIsTTY(false);

		await expect(runWrangler("versions upload")).resolves.toBeUndefined();

		expect(std.out).toContain("Worker Version ID:");
		expect(std.out).toContain(
			"Version Preview URL: https://51e4886e-test-name.test-sub-domain.workers.dev"
		);
	});

	test("should allow specifying --preview-alias", async () => {
		mockGetScript();
		mockUploadVersion(true, 1, { "workers/alias": "abcd1234" });
		mockGetWorkerSubdomain({ enabled: true, previews_enabled: true });
		mockSubDomainRequest();
		writeWranglerConfig({
			name: "test-name",
			main: "./index.js",
		});
		writeWorkerSource();

		await runWrangler("versions upload --preview-alias abcd1234");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Total Upload: xx KiB / gzip: xx KiB
			Worker Startup Time: 500 ms
			Uploaded test-name (TIMINGS)
			Worker Version ID: 51e4886e-2db7-4900-8d38-fbfecfeab993
			Version Preview URL: https://51e4886e-test-name.test-sub-domain.workers.dev
			Version Preview Alias URL: https://abcd1234-test-name.test-sub-domain.workers.dev"
		`);
	});

	it("should not print preview url when preview_urls is false", async () => {
		mockGetScript();
		mockUploadVersion(true);
		mockGetWorkerSubdomain({ enabled: true, previews_enabled: false });

		// Setup
		writeWranglerConfig({
			name: "test-name",
			main: "./index.js",
			vars: {
				TEST: "test-string",
			},
		});
		writeWorkerSource();
		setIsTTY(false);

		const result = runWrangler("versions upload", { WRANGLER_LOG: "debug" });

		await expect(result).resolves.toBeUndefined();

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Total Upload: xx KiB / gzip: xx KiB
			Worker Startup Time: 500 ms
			Your Worker has access to the following bindings:
			Binding                       Resource
			env.TEST ("test-string")      Environment Variable

			Uploaded test-name (TIMINGS)
			Worker Version ID: 51e4886e-2db7-4900-8d38-fbfecfeab993"
		`);

		expect(std.debug).toContain("Retrying API call after error...");
	});

	test("correctly detects python workers", async () => {
		mockGetScript();
		mockUploadVersion(true);
		mockGetWorkerSubdomain({ enabled: true, previews_enabled: true });
		mockSubDomainRequest();

		// Setup
		writeWranglerConfig({
			name: "test-name",
			main: "./index.py",
			compatibility_flags: ["python_workers"],
		});
		writeWorkerSource({ type: "python", format: "py" });
		setIsTTY(false);

		await runWrangler("versions upload");

		assertApiRequest(expect, /.*?workers\/scripts\/test-name\/versions/, {
			method: "POST",
			// Make sure the main module (index.py) has a text/x-python content type
			body: /Content-Disposition: form-data; name="index.py"; filename="index.py"\nContent-Type: text\/x-python/,
		});

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			┌─┬─┬─┐
			│ Name │ Type │ Size │
			├─┼─┼─┤
			│ another.py │ python │ xx KiB │
			├─┼─┼─┤
			│ Total (1 module) │ │ xx KiB │
			└─┴─┴─┘
			Total Upload: xx KiB / gzip: xx KiB
			Worker Startup Time: 500 ms
			Uploaded test-name (TIMINGS)
			Worker Version ID: 51e4886e-2db7-4900-8d38-fbfecfeab993
			Version Preview URL: https://51e4886e-test-name.test-sub-domain.workers.dev"
		`);
	});

	describe("Service and environment tagging", () => {
		beforeEach(() => {
			msw.resetHandlers();

			mockUploadVersion(true);
			mockGetWorkerSubdomain({
				enabled: true,
				previews_enabled: true,
				expectedScriptName: false,
			});
			mockSubDomainRequest();
			writeWorkerSource();
			setIsTTY(false);
		});

		test("has environments, no existing tags, top-level env", async () => {
			mockGetScriptWithTags(null);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					production: {},
				},
			});

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload");

			await expect(patchScriptSettings.requests[0].json()).resolves.toEqual({
				tags: ["cf:service=test-name"],
			});
		});

		test("has environments, no existing tags, named env", async () => {
			mockGetScriptWithTags(null);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					production: {},
				},
			});

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload --env production");

			await expect(patchScriptSettings.requests[0].json()).resolves.toEqual({
				tags: ["cf:service=test-name", "cf:environment=production"],
			});
		});

		test("has environments, missing tags, top-level env", async () => {
			mockGetScriptWithTags(["some-tag"]);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					production: {},
				},
			});

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload");

			await expect(patchScriptSettings.requests[0].json()).resolves.toEqual({
				tags: ["some-tag", "cf:service=test-name"],
			});
		});

		test("has environments, missing tags, named env", async () => {
			mockGetScriptWithTags(["some-tag"]);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					production: {},
				},
			});

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload --env production");

			await expect(patchScriptSettings.requests[0].json()).resolves.toEqual({
				tags: ["some-tag", "cf:service=test-name", "cf:environment=production"],
			});
		});

		test("has environments, missing environment tag, named env", async () => {
			mockGetScriptWithTags(["some-tag", "cf:service=test-name"]);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					production: {},
				},
			});

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload --env production");

			await expect(patchScriptSettings.requests[0].json()).resolves.toEqual({
				tags: ["some-tag", "cf:service=test-name", "cf:environment=production"],
			});
		});

		test("has environments, stale service tag, top-level env", async () => {
			mockGetScriptWithTags(["some-tag", "cf:service=some-other-service"]);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					production: {},
				},
			});

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload");

			await expect(patchScriptSettings.requests[0].json()).resolves.toEqual({
				tags: ["some-tag", "cf:service=test-name"],
			});
		});

		test("has environments, stale service tag, named env", async () => {
			mockGetScriptWithTags([
				"some-tag",
				"cf:service=some-other-service",
				"cf:environment=production",
			]);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					production: {},
				},
			});

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload --env production");

			await expect(patchScriptSettings.requests[0].json()).resolves.toEqual({
				tags: ["some-tag", "cf:service=test-name", "cf:environment=production"],
			});
		});

		test("has environments, stale environment tag, top-level env", async () => {
			mockGetScriptWithTags([
				"some-tag",
				"cf:service=test-name",
				"cf:environment=some-other-env",
			]);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					production: {},
				},
			});

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload");

			await expect(patchScriptSettings.requests[0].json()).resolves.toEqual({
				tags: ["some-tag", "cf:service=test-name"],
			});
		});

		test("has environments, stale environment tag, named env", async () => {
			mockGetScriptWithTags([
				"some-tag",
				"cf:service=test-name",
				"cf:environment=some-other-env",
			]);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					production: {},
				},
			});

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload --env production");

			await expect(patchScriptSettings.requests[0].json()).resolves.toEqual({
				tags: ["some-tag", "cf:service=test-name", "cf:environment=production"],
			});
		});

		test("has environments, has expected tags, top-level env", async () => {
			mockGetScriptWithTags(["some-tag", "cf:service=test-name"]);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					production: {},
				},
			});

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload");

			expect(patchScriptSettings.requests.length).toBe(0);
		});

		test("has environments, has expected tags, named env", async () => {
			mockGetScriptWithTags([
				"some-tag",
				"cf:service=test-name",
				"cf:environment=production",
			]);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					production: {},
				},
			});

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload --env production");

			expect(patchScriptSettings.requests.length).toBe(0);
		});

		test("no environments", async () => {
			mockGetScriptWithTags([
				"some-tag",
				"cf:service=some-other-service",
				"cf:environment=some-other-env",
			]);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload");

			await expect(patchScriptSettings.requests[0].json()).resolves.toEqual({
				tags: ["some-tag"],
			});
		});

		test("no top-level name", async () => {
			mockGetScriptWithTags(["some-tag", "cf:service=undefined"]);

			writeWranglerConfig({
				name: undefined,
				main: "./index.js",
				env: {
					production: {
						name: "test-name-production",
					},
				},
			});

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload --env production");

			await expect(patchScriptSettings.requests[0].json()).resolves.toEqual({
				tags: ["some-tag"],
			});

			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mNo top-level \`name\` has been defined in your wrangler.toml. Add a top-level \`name\` to group this Worker together with its sibling environments in the Cloudflare dashboard.[0m

				"
			`);
		});

		test("environments with redirected config", async () => {
			mockGetScriptWithTags(["some-tag"]);

			writeWranglerConfig(
				{
					name: "test-name",
					main: "./index.js",
					env: {
						production: {
							name: "test-name-production",
						},
					},
				},
				"./wrangler.toml"
			);

			writeRedirectedWranglerConfig(
				{
					name: "test-name-production",
					main: "../index.js",
					userConfigPath: "./wrangler.toml",
					topLevelName: "test-name",
					targetEnvironment: "production",
					definedEnvironments: ["production"],
				},
				"./dist/wrangler.json"
			);

			const patchScriptSettings = mockPatchScriptSettings();

			await runWrangler("versions upload");

			await expect(patchScriptSettings.requests[0].json()).resolves.toEqual({
				tags: ["some-tag", "cf:service=test-name", "cf:environment=production"],
			});

			expect(std.info).toContain(dedent`
				Using redirected Wrangler configuration.
				 - Configuration being used: "dist/wrangler.json"
				 - Original user's configuration: "wrangler.toml"
				 - Deploy configuration file: ".wrangler/deploy/config.json"`);
		});

		test("displays warning when error updating tags", async () => {
			mockGetScriptWithTags([
				"some-tag",
				"cf:service=some-other-service",
				"cf:environment=some-other-env",
			]);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					production: {},
				},
			});

			const patchScriptSettings = captureRequestsFrom(
				http.patch(
					`*/accounts/:accountId/workers/scripts/:scriptName/script-settings`,
					() => HttpResponse.error()
				)
			)();

			await runWrangler("versions upload --env production");

			await expect(patchScriptSettings.requests[0].json()).resolves.toEqual({
				tags: ["some-tag", "cf:service=test-name", "cf:environment=production"],
			});

			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mCould not apply service and environment tags. This Worker will not appear grouped together with its sibling environments in the Cloudflare dashboard.[0m

				"
			`);
		});
	});

	describe("multi-env warning", () => {
		it("should warn if the wrangler config contains environments but none was specified in the command", async () => {
			mockGetScript();
			mockUploadVersion(true);
			mockPatchScriptSettings();
			mockGetWorkerSubdomain({
				enabled: true,
				previews_enabled: false,
			});

			// Setup
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					test: {},
				},
			});
			writeWorkerSource();
			setIsTTY(false);

			const result = runWrangler("versions upload");

			await expect(result).resolves.toBeUndefined();

			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mMultiple environments are defined in the Wrangler configuration file, but no target environment was specified for the versions upload command.[0m

				  To avoid unintentional changes to the wrong environment, it is recommended to explicitly specify
				  the target environment using the \`-e|--env\` flag or CLOUDFLARE_ENV env variable.
				  If your intention is to use the top-level environment of your configuration simply pass an empty
				  string to the flag to target such environment. For example \`--env=""\`.

				"
			`);
		});

		it("should not warn if the wrangler config contains environments and one was specified in the command", async () => {
			mockGetScript();
			mockUploadVersion(true);
			mockPatchScriptSettings();
			mockGetWorkerSubdomain({
				enabled: true,
				previews_enabled: false,
				env: "test",
			});

			// Setup
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					test: {},
				},
			});
			writeWorkerSource();
			setIsTTY(false);

			const result = runWrangler("versions upload -e test");

			await expect(result).resolves.toBeUndefined();

			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should not warn if the wrangler config doesn't contain environments and none was specified in the command", async () => {
			mockGetScript();
			mockUploadVersion(true);
			mockGetWorkerSubdomain({ enabled: true, previews_enabled: false });

			// Setup
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();
			setIsTTY(false);

			const result = runWrangler("versions upload");

			await expect(result).resolves.toBeUndefined();

			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should not warn if the wrangler config contains environments and CLOUDFLARE_ENV is set", async () => {
			vi.stubEnv("CLOUDFLARE_ENV", "test");
			mockGetScript();
			mockUploadVersion(true);
			mockPatchScriptSettings();
			mockGetWorkerSubdomain({
				enabled: true,
				previews_enabled: false,
				env: "test",
			});

			// Setup
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					test: {},
				},
			});
			writeWorkerSource();
			setIsTTY(false);

			const result = runWrangler("versions upload");

			await expect(result).resolves.toBeUndefined();

			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it('should not warn if --env="" is passed to explicitly target the top-level environment', async () => {
			mockGetScript();
			mockUploadVersion(true);
			mockPatchScriptSettings();
			mockGetWorkerSubdomain({
				enabled: true,
				previews_enabled: false,
			});

			// Setup
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				env: {
					test: {},
				},
			});
			writeWorkerSource();
			setIsTTY(false);

			const result = runWrangler('versions upload --env=""');

			await expect(result).resolves.toBeUndefined();

			expect(std.warn).toMatchInlineSnapshot(`""`);
		});
	});

	describe("keep_vars", () => {
		beforeEach(() => {
			mockGetSettings({ result: { bindings: [] } });
			mockGetScript();
			mockGetWorkerSubdomain({ enabled: true, previews_enabled: false });
			writeWorkerSource();
			setIsTTY(false);
		});

		test.for([
			{ bindingName: "USER_IMAGES", containers: [] },
			{ bindingName: "USER_IMAGES", containers: undefined },
		])(
			"keeps variables without generating Container image bindings: %j",
			async ({ bindingName, containers }, { expect }) => {
				mockGetScript();
				const requests = mockUploadVersion(false, 0);
				writeWranglerConfig({
					name: "test-name",
					main: "./index.js",
					keep_vars: true,
					containers,
				});
				writeWorkerSource();
				msw.use(
					http.get(
						"*/accounts/:accountId/workers/scripts/:scriptName/settings",
						() =>
							HttpResponse.json(
								createFetchResult({
									bindings: [
										{ name: bindingName, type: "json", json: { OldClass: {} } },
									],
								})
							)
					)
				);
				await runWrangler("versions upload");
				const metadata = await getMetadata(requests[requests.length - 1]);
				expect(metadata.containers).toEqual(containers);
				expect(metadata.keep_bindings).toEqual(
					expect.arrayContaining(["json", "plain_text"])
				);
				expect(metadata.bindings).toEqual([]);
			}
		);
		test("should include plain_text and json in keep_bindings when keep_vars is true", async () => {
			const mockUploadVersionCapture = captureRequestsFrom(
				http.post(
					`*/accounts/:accountId/workers/scripts/:scriptName/versions`,
					async () => {
						return HttpResponse.json(
							createFetchResult({
								id: "version-id",
								startup_time_ms: 500,
								metadata: {
									has_preview: false,
								},
							})
						);
					}
				)
			)();

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				keep_vars: true,
			});

			await runWrangler("versions upload");

			const request = mockUploadVersionCapture.requests[0];
			const formBody = await request.clone().formData();
			const metadata = JSON.parse(
				await toString(formBody.get("metadata"))
			) as WorkerMetadata;

			expect(metadata.keep_bindings).toEqual(
				expect.arrayContaining(["plain_text", "json"])
			);
		});

		test("should not include plain_text and json in keep_bindings when keep_vars is false", async () => {
			const mockUploadVersionCapture = captureRequestsFrom(
				http.post(
					`*/accounts/:accountId/workers/scripts/:scriptName/versions`,
					async () => {
						return HttpResponse.json(
							createFetchResult({
								id: "version-id",
								startup_time_ms: 500,
								metadata: {
									has_preview: false,
								},
							})
						);
					}
				)
			)();

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				keep_vars: false,
			});

			await runWrangler("versions upload");

			const request = mockUploadVersionCapture.requests[0];
			const formBody = await request.clone().formData();
			const metadata = JSON.parse(
				await toString(formBody.get("metadata"))
			) as WorkerMetadata;

			expect(metadata.keep_bindings).not.toEqual(
				expect.arrayContaining(["plain_text", "json"])
			);
		});

		test("should not include plain_text and json in keep_bindings when keep_vars is not provided", async () => {
			const mockUploadVersionCapture = captureRequestsFrom(
				http.post(
					`*/accounts/:accountId/workers/scripts/:scriptName/versions`,
					async () => {
						return HttpResponse.json(
							createFetchResult({
								id: "version-id",
								startup_time_ms: 500,
								metadata: {
									has_preview: false,
								},
							})
						);
					}
				)
			)();

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});

			await runWrangler("versions upload");

			const request = mockUploadVersionCapture.requests[0];
			const formBody = await request.clone().formData();
			const metadata = JSON.parse(
				await toString(formBody.get("metadata"))
			) as WorkerMetadata;

			expect(metadata.keep_bindings).not.toEqual(
				expect.arrayContaining(["plain_text", "json"])
			);
		});
	});

	describe("Workflow type", () => {
		const workflow = {
			binding: "WORKFLOW",
			name: "my-workflow",
			class_name: "MyWorkflow",
			type: "example",
		};

		test("should warn that the type of the Worker's own Workflow is not applied", async () => {
			mockGetScript();
			mockGetSettings();
			mockUploadVersion(false, 0);
			msw.use(
				http.get("*/accounts/:accountId/workflows/:workflowName", () =>
					HttpResponse.json(createFetchResult({ script_name: "test-name" }))
				)
			);
			mockGetWorkerSubdomain({ enabled: true, previews_enabled: false });
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				workflows: [workflow],
			});
			fs.writeFileSync(
				"index.js",
				"import { WorkflowEntrypoint } from 'cloudflare:workers';\nexport default {};\nexport class MyWorkflow extends WorkflowEntrypoint {};"
			);

			await runWrangler("versions upload");

			expect(std.out).toContain("Worker Version ID:");
			expect(std.warn).toContain(
				'Workflow "my-workflow" has "type" configured, which `wrangler versions upload` does not apply. To apply it, deploy this version and then run `wrangler triggers deploy`.'
			);
		});

		test("should refuse only the type on a binding to another Worker's Workflow", async () => {
			mockGetScript();
			mockGetSettings();
			const uploads = mockUploadVersion(false, 0);
			mockGetWorkerSubdomain({ enabled: true, previews_enabled: false });
			fs.writeFileSync("index.js", "export default {};");
			const external = {
				...workflow,
				script_name: "another-script",
				limits: { steps: 5000 },
			};

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				workflows: [external],
			});
			await expect(runWrangler("versions upload")).rejects.toThrow(
				'Workflow "my-workflow" has "type" configured but references external script "another-script". Configure type on the worker that defines the workflow.'
			);
			expect(uploads).toHaveLength(0);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				workflows: [{ ...external, type: undefined }],
			});
			await runWrangler("versions upload");
			expect(uploads).toHaveLength(1);
			expect(std.warn).not.toContain('"type" configured');
		});
	});

	describe("containers", () => {
		beforeEach(() => {
			mockGetScript();
			mockGetWorkerSubdomain({ enabled: true, previews_enabled: false });
			writeWorkerSource();
			setIsTTY(false);
		});

		test("should preserve containers config in metadata", async () => {
			// Override the beforeEach mockGetScript() with a handler that also
			// includes migration_tag, so both preUploadApiChecks and
			// getMigrationsToUpload get valid responses from the same endpoint.
			msw.use(
				http.get("*/accounts/:accountId/workers/services/:scriptName", () => {
					return HttpResponse.json(
						createFetchResult({
							default_environment: {
								script: {
									id: "test-name",
									last_deployed_from: "wrangler",
									migration_tag: "v1",
								},
							},
						})
					);
				})
			);

			const mockUploadVersionCapture = captureRequestsFrom(
				http.post(
					`*/accounts/:accountId/workers/scripts/:scriptName/versions`,
					async () => {
						return HttpResponse.json(
							createFetchResult({
								id: "version-id",
								startup_time_ms: 500,
								metadata: {
									has_preview: false,
								},
							})
						);
					}
				)
			)();

			writeWorkerSource({ durableObjects: ["MyDurableObject"] });

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				durable_objects: {
					bindings: [{ name: "MY_DO", class_name: "MyDurableObject" }],
				},
				migrations: [
					{
						tag: "v1",
						new_sqlite_classes: ["MyDurableObject"],
					},
				],
				containers: [
					{
						class_name: "MyDurableObject",
						image: "registry.cloudflare.com/my-image:latest",
						max_instances: 5,
					},
				],
			});

			await runWrangler("versions upload");

			const request = mockUploadVersionCapture.requests[0];
			const formBody = await request.clone().formData();
			const metadata = JSON.parse(
				await toString(formBody.get("metadata"))
			) as WorkerMetadata;

			// The container has no explicit `name`, so validation derives
			// `<worker>-<class>`. Both directions of the container/Durable Object link
			// are sent so that the API can resolve it from either side.
			expect(metadata.containers).toEqual([
				{ name: "test-name-mydurableobject", class_name: "MyDurableObject" },
			]);

			expect(std.warn).toContain(
				"Container configuration changes (such as image, max_instances, etc.) will not be gradually rolled out with versions"
			);
		});
	});

	describe("error validation", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("should error with --node-compat", async ({ expect }) => {
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await expect(
				runWrangler("versions upload --node-compat")
			).rejects.toThrow(
				/The --node-compat flag is no longer supported as of Wrangler v4/
			);
		});

		test("should error when using Workers Sites", async ({ expect }) => {
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				site: { bucket: "./public" },
			});
			writeWorkerSource();

			await expect(runWrangler("versions upload")).rejects.toThrow(
				/Workers Sites does not support uploading versions/
			);
		});

		test("should error when using --site flag", async ({ expect }) => {
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await expect(
				runWrangler("versions upload --site ./public")
			).rejects.toThrow(/Workers Sites does not support uploading versions/);
		});

		test("should error when --script points to a directory", async ({
			expect,
		}) => {
			fs.mkdirSync("assets", { recursive: true });
			fs.writeFileSync("assets/index.html", "<h1>Hello</h1>");

			await expect(runWrangler("versions upload --script ./assets")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: The --script option must point to a Worker entry-point file, not a directory. To deploy a directory of static assets, use the positional path argument or the --assets flag instead:
				  wrangler versions upload ./assets
				  wrangler versions upload --assets ./assets]
			`);
		});

		test("should error when --script points to a directory even when positional path is also provided", async ({
			expect,
		}) => {
			fs.mkdirSync("assets", { recursive: true });
			fs.writeFileSync("assets/index.html", "<h1>Hello</h1>");
			fs.mkdirSync("other-dir", { recursive: true });
			fs.writeFileSync("other-dir/page.html", "<h1>Other</h1>");

			await expect(runWrangler("versions upload ./assets --script ./other-dir"))
				.rejects.toThrowErrorMatchingInlineSnapshot(`
				[Error: The --script option must point to a Worker entry-point file, not a directory. To deploy a directory of static assets, use the positional path argument or the --assets flag instead:
				  wrangler versions upload ./other-dir
				  wrangler versions upload --assets ./other-dir]
			`);
		});

		test("should error when --script points to a directory even when positional path is a file", async ({
			expect,
		}) => {
			fs.mkdirSync("assets", { recursive: true });
			fs.writeFileSync("assets/index.html", "<h1>Hello</h1>");
			fs.writeFileSync("index.js", "export default {}");

			await expect(runWrangler("versions upload ./index.js --script ./assets"))
				.rejects.toThrowErrorMatchingInlineSnapshot(`
				[Error: The --script option must point to a Worker entry-point file, not a directory. To deploy a directory of static assets, use the positional path argument or the --assets flag instead:
				  wrangler versions upload ./assets
				  wrangler versions upload --assets ./assets]
			`);
		});

		test("should error when no name is provided", async ({ expect }) => {
			writeWorkerSource();
			await expect(
				runWrangler("versions upload index.js --latest --dry-run")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`
				[Error: You need to provide the name of your worker. Either pass it as a cli arg with --name <name> or in your config file as {
				  "name": "<name>"
				}]
			`
			);
		});

		test("should error when no compatibility_date is provided", async ({
			expect,
		}) => {
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				compatibility_date: undefined,
			});
			writeWorkerSource();

			await expect(runWrangler("versions upload --dry-run")).rejects.toThrow(
				/A compatibility_date is required when uploading a Worker/
			);
		});

		test("should warn when --no-bundle and --minify are used together", async ({
			expect,
		}) => {
			mockGetScript();
			mockUploadVersion(false);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await runWrangler("versions upload --no-bundle --minify");

			expect(std.warn).toContain(
				"`--minify` and `--no-bundle` can't be used together"
			);
		});
	});

	describe("dashboard/API deploy warnings", () => {
		beforeEach(() => {
			setIsTTY(true);
		});

		test("should warn when worker was last deployed from dashboard with destructive config diff", async ({
			expect,
		}) => {
			mockGetScript({
				default_environment: {
					environment: "production",
					script: {
						last_deployed_from: "dash",
						tag: "test-tag",
						tags: null,
					},
				},
			});
			// Remote config has a binding that local config does not — destructive diff
			mockRemoteWorkerConfig([
				{ name: "REMOTE_VAR", text: "remote-value", type: "plain_text" },
			]);
			mockUploadVersion(false);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			mockConfirm({
				text: "Would you like to continue?",
				result: true,
			});

			await runWrangler("versions upload");

			expect(std.warn).toContain(
				"Uploading the Worker will override the remote configuration with your local one."
			);
		});

		test("should warn when worker was last deployed from API", async ({
			expect,
		}) => {
			mockGetScript({
				default_environment: {
					script: {
						last_deployed_from: "api",
						tag: "test-tag",
						tags: null,
					},
				},
			});
			mockUploadVersion(false);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			mockConfirm({
				text: "Would you like to continue?",
				result: true,
			});

			await runWrangler("versions upload");

			expect(std.warn).toContain(
				"You are about to upload a Worker that was last updated via the script API"
			);
		});

		test("should abort when user declines dashboard override confirmation", async ({
			expect,
		}) => {
			mockGetScript({
				default_environment: {
					environment: "production",
					script: {
						last_deployed_from: "dash",
						tag: "test-tag",
						tags: null,
					},
				},
			});
			// Remote config has a binding that local config does not — destructive diff
			mockRemoteWorkerConfig([
				{ name: "REMOTE_VAR", text: "remote-value", type: "plain_text" },
			]);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			mockConfirm({
				text: "Would you like to continue?",
				result: false,
			});

			await runWrangler("versions upload");

			// Should not have uploaded
			expect(std.out).not.toContain("Uploaded");
		});

		test("should error when worker not found (must deploy first)", async ({
			expect,
		}) => {
			// Mock a 404 for the service lookup
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/services/:scriptName`,
					() => {
						return HttpResponse.json(
							createFetchResult(null, false, [
								{
									code: 10090,
									message: "workers.api.error.service_not_found",
								},
							])
						);
					},
					{ once: true }
				)
			);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await expect(runWrangler("versions upload")).rejects.toThrow(
				"You cannot upload a new version of a Worker that does not yet exist. Please run the `deploy` command first."
			);
		});

		test.for([null, undefined])(
			"should require deploy first when the service script is %s",
			async (script, { expect }) => {
				mockGetScript({ default_environment: { script } });
				writeWranglerConfig({ name: "test-name", main: "./index.js" });
				writeWorkerSource();

				await expect(runWrangler("versions upload")).rejects.toThrow(
					"You cannot upload a new version of a Worker that does not yet exist. Please run the `deploy` command first."
				);
			}
		);
	});

	describe("non-interactive/CI behavior", () => {
		beforeEach(() => {
			setIsTTY(false);
			vi.stubEnv("CI", "true");
		});

		test("should continue without prompting in non-interactive mode when last deployed from dashboard", async ({
			expect,
		}) => {
			mockGetScript({
				default_environment: {
					environment: "production",
					script: {
						last_deployed_from: "dash",
						tag: "test-tag",
						tags: null,
					},
				},
			});
			// Remote config has a destructive diff to exercise the warning path
			mockRemoteWorkerConfig([
				{ name: "REMOTE_VAR", text: "remote-value", type: "plain_text" },
			]);
			mockUploadVersion(false);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await runWrangler("versions upload");

			// Should upload successfully without prompting (auto-continues in CI)
			expect(std.out).toContain("Uploaded test-name");
		});

		test("should continue without prompting in non-interactive mode when last deployed from API", async ({
			expect,
		}) => {
			mockGetScript({
				default_environment: {
					script: {
						last_deployed_from: "api",
						tag: "test-tag",
						tags: null,
					},
				},
			});
			mockUploadVersion(false);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await runWrangler("versions upload");

			// Should upload successfully without prompting
			expect(std.out).toContain("Uploaded test-name");
		});

		test("should error when worker not found in non-interactive mode", async ({
			expect,
		}) => {
			// Mock a 404 for the service lookup
			msw.use(
				http.get(
					`*/accounts/:accountId/workers/services/:scriptName`,
					() => {
						return HttpResponse.json(
							createFetchResult(null, false, [
								{
									code: 10090,
									message: "workers.api.error.service_not_found",
								},
							])
						);
					},
					{ once: true }
				)
			);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await expect(runWrangler("versions upload")).rejects.toThrow(
				"You cannot upload a new version of a Worker that does not yet exist. Please run the `deploy` command first."
			);
		});

		test("should abort in non-interactive strict mode when last deployed from API", async ({
			expect,
		}) => {
			mockGetScript({
				default_environment: {
					script: {
						last_deployed_from: "api",
						tag: "test-tag",
						tags: null,
					},
				},
			});

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await runWrangler("versions upload --strict");

			expect(std.warn).toContain(
				"You are about to upload a Worker that was last updated via the script API"
			);
			expect(std.err).toContain(
				"Aborting the upload operation because of conflicts"
			);
			expect(std.out).not.toContain("Uploaded");
			expect(process.exitCode).not.toBe(0);
		});

		test("should abort in non-interactive strict mode when dashboard config has destructive diff", async ({
			expect,
		}) => {
			mockGetScript({
				default_environment: {
					environment: "production",
					script: {
						last_deployed_from: "dash",
						tag: "test-tag",
						tags: null,
					},
				},
			});
			// Remote config has a binding that local config does not — destructive diff
			mockRemoteWorkerConfig([
				{ name: "REMOTE_VAR", text: "remote-value", type: "plain_text" },
			]);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await runWrangler("versions upload --strict");

			expect(std.warn).toContain(
				"Uploading the Worker will override the remote configuration with your local one."
			);
			expect(std.err).toContain(
				"Aborting the upload operation because of conflicts"
			);
			expect(std.out).not.toContain("Uploaded");
			expect(process.exitCode).not.toBe(0);
		});

		test("should not fetch routes when checking dashboard config in strict mode", async ({
			expect,
		}) => {
			let routeRequests = 0;
			let customDomainRequests = 0;
			mockGetScript({
				default_environment: {
					environment: "production",
					script: {
						last_deployed_from: "dash",
						tag: "test-tag",
						tags: null,
					},
				},
			});
			mockRemoteWorkerConfig([]);
			msw.use(
				http.get(
					"*/accounts/:accountId/workers/scripts/:serviceName/routes",
					() => {
						routeRequests++;
						return HttpResponse.json({}, { status: 403 });
					}
				),
				http.get("*/accounts/:accountId/workers/domains/records", () => {
					customDomainRequests++;
					return HttpResponse.json({}, { status: 403 });
				})
			);
			mockUploadVersion(false);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				compatibility_date: "2024-01-01",
				routes: ["example.com/*"],
			});
			writeWorkerSource();

			await runWrangler("versions upload --strict");

			expect(routeRequests).toBe(0);
			expect(customDomainRequests).toBe(0);
			expect(std.warn).not.toContain(
				"Uploading the Worker will override the remote configuration with your local one."
			);
			expect(std.err).not.toContain(
				"Aborting the upload operation because of conflicts"
			);
			expect(std.out).toContain("Uploaded test-name");
		});

		test("should abort in non-interactive strict mode when remote secrets would be overridden", async ({
			expect,
		}) => {
			mockGetScript();

			// Override default secrets mock to return a secret that conflicts with a local var
			msw.use(
				http.get(
					"*/accounts/:accountId/workers/scripts/:scriptName/secrets",
					() =>
						HttpResponse.json(
							createFetchResult([{ name: "MY_VAR", type: "secret_text" }])
						),
					{ once: true }
				)
			);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				vars: { MY_VAR: "not-a-secret" },
			});
			writeWorkerSource();

			await runWrangler("versions upload --strict");

			expect(std.warn).toContain("conflict");
			expect(std.err).toContain(
				"Aborting the upload operation because of conflicts"
			);
			expect(std.out).not.toContain("Uploaded");
			expect(process.exitCode).not.toBe(0);
		});
	});

	describe("--dry-run", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("should not require auth for dry-run", async ({ expect }) => {
			// Explicitly remove auth credentials to prove dry-run doesn't need them
			vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
			vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await runWrangler("versions upload --dry-run");

			expect(std.out).toContain("--dry-run: exiting now.");
		});

		test("should print bindings in dry-run", async ({ expect }) => {
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				vars: { MY_VAR: "my-value" },
				kv_namespaces: [{ binding: "MY_KV", id: "kv-id" }],
			});
			writeWorkerSource();

			await runWrangler("versions upload --dry-run");

			expect(std.out).toContain("MY_VAR");
			expect(std.out).toContain("MY_KV");
			expect(std.out).toContain("--dry-run: exiting now.");
		});

		test("categorises the positional path in command telemetry", async ({
			expect,
		}) => {
			logger.loggerLevel = "debug";
			writeWranglerConfig({ name: "test-name" });
			writeWorkerSource();

			try {
				await runWrangler("versions upload index.js --dry-run");
			} finally {
				logger.resetLoggerLevel();
			}

			expect(std.debug).toContain('"sanitizedCommand":"versions upload"');
			expect(std.debug).toContain('"path":"file"');
		});
	});

	// --no-bundle, --var/--define/--alias, annotations, non-versioned fields,
	// and compat date/flags override tests are in config-args-merging.test.ts

	describe("upload metadata", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("should include versioned config fields in metadata", async ({
			expect,
		}) => {
			mockGetScript();
			const requests = mockUploadVersion(false);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				compatibility_date: "2024-01-01",
				compatibility_flags: ["nodejs_compat"],
				placement: { mode: "smart" },
				limits: { cpu_ms: 100 },
				cache: { enabled: true, cross_version_cache: true },
				exports: {
					default: { type: "worker", cache: { enabled: false } },
					Admin: { type: "worker", cache: { enabled: true } },
				},
			});
			writeWorkerSource();

			// Verify --compatibility-date CLI flag overrides config value
			await runWrangler("versions upload --compatibility-date 2025-01-01");

			const metadata = await getMetadata(requests[requests.length - 1]);
			expect(metadata.compatibility_date).toEqual("2025-01-01");
			expect(metadata.compatibility_flags).toEqual(["nodejs_compat"]);
			expect(metadata.placement).toEqual({ mode: "smart" });
			expect(metadata.limits).toEqual({ cpu_ms: 100 });
			// cache is serialized as cache_options in the upload form metadata
			expect((metadata as Record<string, unknown>).cache_options).toEqual({
				enabled: true,
				cross_version_cache: true,
			});
			expect((metadata as Record<string, unknown>).exports).toEqual({
				default: { type: "worker", cache: { enabled: false } },
				Admin: { type: "worker", cache: { enabled: true } },
			});
		});

		test("should include worker export cache config without top-level cache", async ({
			expect,
		}) => {
			mockGetScript();
			const requests = mockUploadVersion(false);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				compatibility_date: "2024-01-01",
				exports: {
					Admin: { type: "worker", cache: { enabled: true } },
				},
			});
			writeWorkerSource();

			await runWrangler("versions upload");

			const metadata = await getMetadata(requests[requests.length - 1]);
			expect(
				(metadata as Record<string, unknown>).cache_options
			).toBeUndefined();
			expect((metadata as Record<string, unknown>).exports).toEqual({
				Admin: { type: "worker", cache: { enabled: true } },
			});
		});
	});

	describe("bindings", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("should include all binding types in upload metadata", async ({
			expect,
		}) => {
			mockGetScript();
			const requests = mockUploadVersion(false);

			msw.use(
				http.get("*/accounts/:accountId/queues", () => {
					return HttpResponse.json({
						success: true,
						errors: [],
						messages: [],
						result: [
							{
								queue_id: "q-id",
								queue_name: "my-queue",
								producers: [],
								consumers: [],
							},
						],
					});
				}),
				http.get("*/accounts/:accountId/r2/buckets/:bucketName", () => {
					return HttpResponse.json(createFetchResult({ name: "my-bucket" }));
				}),
				http.get("*/accounts/:accountId/workers/dispatch/namespaces", () =>
					HttpResponse.json(
						createFetchResult([
							{
								namespace_id: "namespace-id",
								namespace_name: "my-namespace",
							},
						])
					)
				)
			);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				vars: { STRING_VAR: "hello", JSON_VAR: { key: "value" } },
				kv_namespaces: [{ binding: "MY_KV", id: "kv-ns-id-1" }],
				r2_buckets: [{ binding: "MY_R2", bucket_name: "my-bucket" }],
				d1_databases: [
					{
						binding: "MY_DB",
						database_id: "d1-db-id-1",
						database_name: "my-db",
					},
				],
				services: [{ binding: "MY_SERVICE", service: "other-worker" }],
				durable_objects: {
					bindings: [{ name: "MY_DO", class_name: "MyDurableObject" }],
				},
				queues: {
					producers: [{ binding: "MY_QUEUE", queue: "my-queue" }],
				},
				analytics_engine_datasets: [
					{ binding: "MY_AE", dataset: "my-dataset" },
				],
				dispatch_namespaces: [
					{ binding: "MY_DISPATCH", namespace: "my-namespace" },
				],
				mtls_certificates: [
					{ binding: "MY_CERT", certificate_id: "cert-id-1" },
				],
				ai: { binding: "MY_AI" },
				hyperdrive: [{ binding: "MY_HD", id: "hd-config-id" }],
				vectorize: [{ binding: "MY_VEC", index_name: "my-index" }],
				version_metadata: { binding: "MY_VERSION" },
				send_email: [{ name: "MY_EMAIL" }],
			});
			writeWorkerSource({ durableObjects: ["MyDurableObject"] });

			await runWrangler("versions upload");

			const bindings = (await getMetadata(requests[requests.length - 1]))
				.bindings;
			expect(bindings).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						type: "plain_text",
						name: "STRING_VAR",
						text: "hello",
					}),
					expect.objectContaining({
						type: "json",
						name: "JSON_VAR",
						json: { key: "value" },
					}),
					expect.objectContaining({
						type: "kv_namespace",
						name: "MY_KV",
						namespace_id: "kv-ns-id-1",
					}),
					expect.objectContaining({
						type: "r2_bucket",
						name: "MY_R2",
						bucket_name: "my-bucket",
					}),
					expect.objectContaining({
						type: "d1",
						name: "MY_DB",
						database_id: "d1-db-id-1",
					}),
					expect.objectContaining({
						type: "service",
						name: "MY_SERVICE",
						service: "other-worker",
					}),
					expect.objectContaining({
						type: "durable_object_namespace",
						name: "MY_DO",
						class_name: "MyDurableObject",
					}),
					expect.objectContaining({
						type: "queue",
						name: "MY_QUEUE",
						queue_name: "my-queue",
					}),
					expect.objectContaining({
						type: "analytics_engine",
						name: "MY_AE",
						dataset: "my-dataset",
					}),
					expect.objectContaining({
						type: "dispatch_namespace",
						name: "MY_DISPATCH",
						namespace: "my-namespace",
					}),
					expect.objectContaining({
						type: "mtls_certificate",
						name: "MY_CERT",
						certificate_id: "cert-id-1",
					}),
					expect.objectContaining({ type: "ai", name: "MY_AI" }),
					expect.objectContaining({
						type: "hyperdrive",
						name: "MY_HD",
						id: "hd-config-id",
					}),
					expect.objectContaining({
						type: "vectorize",
						name: "MY_VEC",
						index_name: "my-index",
					}),
					expect.objectContaining({
						type: "version_metadata",
						name: "MY_VERSION",
					}),
					expect.objectContaining({ type: "send_email", name: "MY_EMAIL" }),
				])
			);
		});
	});

	describe("--outdir and --outfile", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("should write bundled output to --outdir", async ({ expect }) => {
			mockGetScript();
			mockUploadVersion(false);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await runWrangler("versions upload --outdir dist");

			expect(fs.existsSync("dist")).toBe(true);
			expect(fs.existsSync("dist/README.md")).toBe(true);
			expect(fs.readFileSync("dist/README.md", "utf-8")).toContain("test-name");
		});

		test("should write form data to --outfile", async ({ expect }) => {
			mockGetScript();
			mockUploadVersion(false);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await runWrangler("versions upload --outfile output/worker.bin");

			expect(fs.existsSync("output/worker.bin")).toBe(true);
			expect(fs.statSync("output/worker.bin").size).toBeGreaterThan(0);
		});
	});

	describe("--latest", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("should warn when using --latest", async ({ expect }) => {
			mockGetScript();
			mockUploadVersion(false);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				compatibility_date: undefined,
			});
			writeWorkerSource();

			await runWrangler("versions upload --latest");

			expect(std.warn).toContain(
				`Using the latest compatibility date supported by this version of Wrangler (${DEFAULT_COMPAT_DATE})`
			);
			expect(std.out).toContain("Uploaded test-name");
		});
	});

	describe("ES module format validation", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("should error when wasm_modules used with ES modules", async ({
			expect,
		}) => {
			mockGetScript();

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				wasm_modules: { MODULE: "module.wasm" },
			});
			writeWorkerSource();
			await fs.promises.writeFile("module.wasm", "fake-wasm");

			await expect(runWrangler("versions upload")).rejects.toThrow(
				/You cannot configure \[wasm_modules\] with an ES module worker/
			);
		});

		test("should error when text_blobs used with ES modules", async ({
			expect,
		}) => {
			mockGetScript();

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				text_blobs: { BLOB: "blob.txt" },
			});
			writeWorkerSource();
			await fs.promises.writeFile("blob.txt", "hello");

			await expect(runWrangler("versions upload")).rejects.toThrow(
				/You cannot configure \[text_blobs\] with an ES module worker/
			);
		});

		test("should error when data_blobs used with ES modules", async ({
			expect,
		}) => {
			mockGetScript();

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				data_blobs: { DATA: "data.bin" },
			});
			writeWorkerSource();
			await fs.promises.writeFile("data.bin", "binary");

			await expect(runWrangler("versions upload")).rejects.toThrow(
				/You cannot configure \[data_blobs\] with an ES module worker/
			);
		});
	});

	describe("assets", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("should upload assets and include stats in upload metrics", async ({
			expect,
		}) => {
			const sendMetricsEventSpy = vi
				.spyOn(metrics, "sendMetricsEvent")
				.mockImplementation(() => {});
			mockGetScript();
			const requests = mockUploadVersion(false, 0);

			// Mock asset upload session
			msw.use(
				http.post(
					`*/accounts/:accountId/workers/scripts/:scriptName/assets-upload-session`,
					async ({ request }) => {
						const { manifest } = (await request.json()) as {
							manifest: Record<string, { hash: string; size: number }>;
						};
						return HttpResponse.json(
							{
								success: true,
								errors: [],
								messages: [],
								result: {
									jwt: "test-assets-jwt",
									buckets: [Object.values(manifest).map(({ hash }) => hash)],
								},
							},
							{ status: 201 }
						);
					}
				),
				http.post(
					`*/accounts/:accountId/workers/assets/upload`,
					async ({ request }) => {
						expect(new URL(request.url).search).toBe("?base64=true");
						return HttpResponse.json(
							{
								success: true,
								errors: [],
								messages: [],
								result: { jwt: "test-assets-completion-jwt" },
							},
							{ status: 201 }
						);
					}
				)
			);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				assets: { directory: "./public" },
			});
			writeWorkerSource();
			fs.mkdirSync("public", { recursive: true });
			fs.writeFileSync("public/index.html", "<h1>Hello</h1>");

			await runWrangler("versions upload");

			const metadata = await getMetadata(requests[requests.length - 1]);
			expect(metadata.assets).toBeDefined();
			expect(metadata.assets?.jwt).toEqual("test-assets-completion-jwt");
			expect(sendMetricsEventSpy).toHaveBeenCalledWith(
				"upload worker version",
				expect.objectContaining({
					assetUploadDurationMs: expect.any(Number),
					assetUploadIsBulk: true,
					assetUploadFileCount: 1,
					assetUploadTotalBytes: 14,
				}),
				expect.any(Object)
			);
			sendMetricsEventSpy.mockRestore();
		});

		test("should upload assets via --assets CLI flag", async ({ expect }) => {
			mockGetScript();
			const requests = mockUploadVersion(false, 0);

			// Mock asset upload session
			msw.use(
				http.post(
					`*/accounts/:accountId/workers/scripts/:scriptName/assets-upload-session`,
					() => {
						return HttpResponse.json(
							{
								success: true,
								errors: [],
								messages: [],
								result: { jwt: "test-assets-jwt", buckets: [[]] },
							},
							{ status: 201 }
						);
					}
				)
			);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();
			fs.mkdirSync("public", { recursive: true });
			fs.writeFileSync("public/index.html", "<h1>Hello</h1>");

			await runWrangler("versions upload --assets public");

			const metadata = await getMetadata(requests[requests.length - 1]);
			expect(metadata.assets).toBeDefined();
			expect(metadata.assets?.jwt).toEqual("test-assets-jwt");
		});

		test("should upload assets when directory is passed as positional path", async ({
			expect,
		}) => {
			mockGetScript();
			const requests = mockUploadVersion(false, 0);

			// Mock asset upload session
			msw.use(
				http.post(
					`*/accounts/:accountId/workers/scripts/:scriptName/assets-upload-session`,
					() => {
						return HttpResponse.json(
							{
								success: true,
								errors: [],
								messages: [],
								result: { jwt: "test-assets-jwt", buckets: [[]] },
							},
							{ status: 201 }
						);
					}
				)
			);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();
			fs.mkdirSync("public", { recursive: true });
			fs.writeFileSync("public/index.html", "<h1>Hello</h1>");

			await runWrangler("versions upload public");

			const metadata = await getMetadata(requests[requests.length - 1]);
			expect(metadata.assets).toBeDefined();
			expect(metadata.assets?.jwt).toEqual("test-assets-jwt");
		});

		test("should not upload assets in dry-run", async ({ expect }) => {
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				assets: { directory: "./public" },
			});
			writeWorkerSource();
			fs.mkdirSync("public", { recursive: true });
			fs.writeFileSync("public/index.html", "<h1>Hello</h1>");

			await runWrangler("versions upload --dry-run");

			expect(std.out).toContain("--dry-run: exiting now.");
		});
	});

	describe("durable object migrations", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("fails before uploading a version with pending migrations", async ({
			expect,
		}) => {
			mockGetScript(
				{
					default_environment: {
						script: {
							last_deployed_from: "wrangler",
							migration_tag: "",
						},
					},
				},
				{ once: false }
			);

			const requests = mockUploadVersion(false, 0);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				durable_objects: {
					bindings: [{ name: "MY_DO", class_name: "MyDurableObject" }],
				},
				migrations: [
					{
						tag: "v1",
						new_classes: ["MyDurableObject"],
					},
				],
			});
			writeWorkerSource({ durableObjects: ["MyDurableObject"] });

			const rejection = runWrangler("versions upload");
			await expect(rejection).rejects.toThrow(
				/pending Durable Object migration/
			);
			await expect(rejection).rejects.toThrow(/Run `wrangler deploy`/);
			expect(requests).toHaveLength(0);
		});

		test.for([false, true])(
			"uploads managed images without updating an existing application (%s)",
			async (applicationExists, { expect }) => {
				const namespaceId = "14758f1afd44c09b7992073ccf00b43d";
				const image =
					"registry.cloudflare.com/some-account-id/tools@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
				mockGetScript(
					{
						default_environment: {
							script: {
								last_deployed_from: "wrangler",
								migration_tag: "v1",
							},
						},
					},
					{ once: false }
				);
				mockContainersAccount();
				const requests = mockUploadVersion(false, 0);
				const applicationRequests: unknown[] = [];
				msw.use(
					http.get(`*/applications/${namespaceId}`, () =>
						applicationExists
							? HttpResponse.json(
									createFetchResult({
										id: namespaceId,
										name: "test-name-mydurableobject",
										scheduling_policy: "durable_object",
										durable_objects: { namespace_id: namespaceId },
										configuration: { experimental_flags: ["old"] },
										observability: { logs: { enabled: true } },
									})
								)
							: HttpResponse.json(
									createFetchResult(null, false, [
										{ code: 1000, message: "Application not found" },
									]),
									{ status: 404 }
								)
					),
					http.post("*/image-preparations", async ({ request }) => {
						const body = (await request.json()) as { image: string };
						expect(body).toEqual({ image });
						return HttpResponse.json(
							createFetchResult({
								image,
								status: ContainerImagePreparationStatus.READY,
							})
						);
					}),
					http.get(
						"*/accounts/:accountId/workers/scripts/:scriptName/versions/:versionId",
						({ params }) => {
							expect(params.versionId).toBe(
								"51e4886e-2db7-4900-8d38-fbfecfeab993"
							);
							return HttpResponse.json(
								createFetchResult({
									id: params.versionId,
									metadata: {},
									number: 1,
									resources: {
										bindings: [
											{
												type: "durable_object_namespace",
												namespace_id: namespaceId,
												class_name: "MyDurableObject",
											},
										],
									},
								})
							);
						}
					),
					http.post("*/applications", async ({ request }) => {
						const body = await request.json();
						applicationRequests.push(body);
						return HttpResponse.json(createFetchResult(body));
					})
				);

				writeWranglerConfig({
					name: "test-name",
					main: "./index.js",
					durable_objects: {
						bindings: [{ name: "MY_DO", class_name: "MyDurableObject" }],
					},
					migrations: [
						{
							tag: "v1",
							new_sqlite_classes: ["MyDurableObject"],
						},
					],
					containers: [
						{
							class_name: "MyDurableObject",
							scheduling_policy: "durable_object",
							observability: { enabled: false },
							unsafe: { configuration: { experimental_flags: [] } },
							images: {
								tools: { image },
							},
						},
					],
				});
				writeWorkerSource({ durableObjects: ["MyDurableObject"] });

				await runWrangler("versions upload");

				const metadata = await getMetadata(requests[requests.length - 1]);
				expect(metadata.migrations).toBeUndefined();
				expect(metadata.exports).toBeUndefined();
				expect(metadata.containers).toEqual([
					{
						name: "test-name-mydurableobject",
						class_name: "MyDurableObject",
						images: { tools: image },
					},
				]);
				expect(metadata.bindings.filter(({ type }) => type === "json")).toEqual(
					[]
				);
				expect(applicationRequests).toEqual(
					applicationExists
						? []
						: [
								{
									name: "test-name-mydurableobject",
									scheduling_policy: "durable_object",
									durable_objects: { namespace_id: namespaceId },
									configuration: { experimental_flags: [] },
									observability: { logs: { enabled: false } },
								},
							]
				);
				expect(std.warn).not.toContain(
					"Container configuration changes (such as image, max_instances, etc.) will not be gradually rolled out with versions"
				);
			}
		);

		test("should skip migrations in dry-run", async ({ expect }) => {
			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				durable_objects: {
					bindings: [{ name: "MY_DO", class_name: "MyDurableObject" }],
				},
				migrations: [
					{
						tag: "v1",
						new_classes: ["MyDurableObject"],
					},
				],
			});
			writeWorkerSource({ durableObjects: ["MyDurableObject"] });

			// No scripts mock needed - dry-run skips migrations
			await runWrangler("versions upload --dry-run");

			expect(std.out).toContain("--dry-run: exiting now.");
		});
	});

	describe("durable object exports (declarative)", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("sends the `exports` payload (and omits `migrations`)", async ({
			expect,
		}) => {
			// The versions POST controller (EWC) accepts `exports` and
			// persists it on the new script_version row with
			// `SkipDeploy:true`; reconciliation runs at deploy time
			// (`wrangler deploy` or `wrangler versions deploy <id>`).
			mockGetScript();
			const requests = mockUploadVersion(false, 0);

			writeWranglerConfig(
				{
					name: "test-name",
					main: "./index.js",
					durable_objects: {
						bindings: [{ name: "MY_DO", class_name: "MyDurableObject" }],
					},
					exports: {
						MyDurableObject: { type: "durable-object", storage: "sqlite" },
						Admin: { type: "worker", cache: { enabled: true } },
					},
				},
				"./wrangler.json"
			);
			writeWorkerSource({ durableObjects: ["MyDurableObject"] });

			await runWrangler("versions upload --config ./wrangler.json");

			const metadata = await getMetadata(requests[requests.length - 1]);
			expect(metadata.exports).toEqual({
				MyDurableObject: { type: "durable-object", storage: "sqlite" },
				Admin: { type: "worker", cache: { enabled: true } },
			});
			expect(metadata.migrations).toBeUndefined();
		});

		test.for([
			{ imageMap: "populated", appState: "missing-namespace" },
			{ imageMap: "empty", appState: "missing-namespace" },
			{ imageMap: "empty", appState: "missing-app" },
			{ imageMap: "empty", appState: "exists" },
			{ imageMap: "empty", appState: "mismatch" },
			{ imageMap: "empty", appState: "forbidden" },
		] as const)(
			"uploads a name-only managed Container export with $imageMap images and $appState",
			async ({ imageMap, appState }, { expect }) => {
				const image =
					"registry.cloudflare.com/some-account-id/app@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
				const imageRefs: Record<string, string> =
					imageMap === "empty" ? {} : { app: image };
				mockGetScript();
				mockContainersAccount();
				const requests = mockUploadVersion(false, 0);
				const preparationRequests: unknown[] = [];
				let namespaceListRequests = 0;
				let applicationRequests = 0;
				msw.use(
					http.post("*/image-preparations", async ({ request }) => {
						preparationRequests.push(await request.json());
						return HttpResponse.json(
							createFetchResult({
								image,
								status: ContainerImagePreparationStatus.READY,
							})
						);
					}),
					http.get(
						"*/accounts/:accountId/workers/durable_objects/namespaces",
						() => {
							namespaceListRequests++;
							return HttpResponse.json(
								createFetchResult(
									appState === "missing-namespace"
										? []
										: [
												{
													id: "existing-namespace",
													class: "Sandbox",
													script: "test-name",
													use_sqlite: true,
												},
											]
								)
							);
						}
					),
					http.get("*/applications/existing-namespace", () => {
						if (appState === "missing-app" || appState === "forbidden") {
							return HttpResponse.json(
								createFetchResult(null, false, [
									{
										code: 1000,
										message:
											appState === "forbidden"
												? "Forbidden"
												: "Application not found",
									},
								]),
								{ status: appState === "forbidden" ? 403 : 404 }
							);
						}
						return HttpResponse.json(
							createFetchResult({
								id: "existing-namespace",
								name: appState === "mismatch" ? "other-app" : "managed-app",
								scheduling_policy: "durable_object",
								durable_objects: { namespace_id: "existing-namespace" },
							})
						);
					}),
					http.patch("*/applications/:id", () => {
						applicationRequests++;
						return HttpResponse.json(createFetchResult({}));
					}),
					http.post("*/applications", () => {
						applicationRequests++;
						return HttpResponse.json(createFetchResult({}));
					})
				);

				writeWranglerConfig(
					{
						name: "test-name",
						main: "./index.js",
						exports: {
							Sandbox: {
								type: "durable-object",
								storage: "sqlite",
								container: "managed-app",
							},
						},
						containers: [
							{
								name: "managed-app",
								scheduling_policy: "durable_object",
								observability: { logs: { enabled: true } },
								unsafe: {
									configuration: { experimental_flags: ["test-flag"] },
								},
								...(imageMap === "populated" && { images: { app: { image } } }),
							},
						],
					},
					"./wrangler.json"
				);
				writeWorkerSource({ durableObjects: ["Sandbox"] });

				if (imageMap === "empty" && appState !== "exists") {
					const message =
						appState === "mismatch"
							? "does not match Container"
							: appState === "forbidden"
								? "Forbidden"
								: "Run `wrangler deploy`";
					await expect(
						runWrangler("versions upload --config ./wrangler.json")
					).rejects.toThrow(message);
					expect(requests).toHaveLength(0);
					expect(applicationRequests).toBe(0);
					expect(preparationRequests).toHaveLength(0);
					return;
				}

				await runWrangler("versions upload --config ./wrangler.json");

				const metadata = await getMetadata(requests[requests.length - 1]);
				expect(metadata.exports).toEqual({
					Sandbox: {
						type: "durable-object",
						storage: "sqlite",
						container: "managed-app",
					},
				});
				expect(metadata.containers).toEqual([
					{
						name: "managed-app",
						class_name: "Sandbox",
						...(imageMap === "populated" && { images: imageRefs }),
					},
				]);
				expect(metadata.bindings).toEqual([]);
				expect(preparationRequests).toEqual(
					imageMap === "empty" ? [] : [{ image }]
				);
				expect(metadata.migrations).toBeUndefined();
				expect(namespaceListRequests).toBe(imageMap === "empty" ? 1 : 0);
				expect(applicationRequests).toBe(0);
			}
		);

		test.for(["namespace", "application"])(
			"rejects an image-less Container missing its %s before preparing other images",
			async (missing, { expect }) => {
				const image =
					"registry.cloudflare.com/some-account-id/tools@sha256:" +
					"b".repeat(64);
				mockGetScript();
				mockContainersAccount();
				const uploads = mockUploadVersion(false, 0);
				let preparations = 0;
				msw.use(
					http.post("*/image-preparations", () => {
						preparations++;
						return HttpResponse.json(
							createFetchResult({
								image,
								status: ContainerImagePreparationStatus.READY,
							})
						);
					}),
					http.get(
						"*/accounts/:accountId/workers/durable_objects/namespaces",
						() =>
							HttpResponse.json(
								createFetchResult(
									missing === "namespace"
										? []
										: [
												{
													id: "sandbox-namespace",
													class: "Sandbox",
													script: "test-name",
													use_sqlite: true,
												},
											]
								)
							)
					),
					http.get("*/applications/sandbox-namespace", () =>
						HttpResponse.json(
							createFetchResult(null, false, [
								{ code: 1000, message: "Application not found" },
							]),
							{ status: 404 }
						)
					)
				);
				writeWranglerConfig({
					name: "test-name",
					main: "./index.js",
					exports: {
						Images: {
							type: "durable-object",
							storage: "sqlite",
							container: "images-app",
						},
						Sandbox: {
							type: "durable-object",
							storage: "sqlite",
							container: "sandbox-app",
						},
					},
					containers: [
						{
							name: "images-app",
							scheduling_policy: "durable_object",
							images: { tools: { image } },
						},
						{ name: "sandbox-app", scheduling_policy: "durable_object" },
					],
				});
				writeWorkerSource({ durableObjects: ["Images", "Sandbox"] });

				await expect(runWrangler("versions upload")).rejects.toThrow(
					"Run `wrangler deploy`"
				);
				expect(uploads).toHaveLength(0);
				expect(preparations).toBe(0);
			}
		);

		test("surfaces a friendly error when EWC rejects a binding to a not-yet-provisioned `exports` class (code 100406)", async ({
			expect,
		}) => {
			// EWC returns 100406 (ErrActorBindingDependsOnExport) when a
			// `versions upload` payload binds to a DO class that is declared in
			// `exports` but not yet provisioned — reconciliation defers to
			// deploy, so the namespace can't exist at upload time. The message
			// is already actionable, so wrangler surfaces it verbatim.
			mockGetScript();

			const serverMessage =
				"Durable Object binding 'ANOTHER' references class 'AnotherClass', which is declared in `exports` but not yet provisioned. Declarative `exports` are reconciled when the version is deployed, so the namespace must exist before a binding can reference it. Deploy this version to provision the class, or remove the binding and access the Durable Object via `ctx.exports.AnotherClass` until then.";

			msw.use(
				http.post(
					`*/accounts/:accountId/workers/scripts/:scriptName/versions`,
					() =>
						HttpResponse.json(
							createFetchResult(null, false, [
								{
									code: ACTOR_BINDING_DEPENDS_ON_EXPORT_CODE,
									message: serverMessage,
								},
							]),
							{ status: 403 }
						),
					{ once: true }
				)
			);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				durable_objects: {
					bindings: [{ name: "ANOTHER", class_name: "AnotherClass" }],
				},
				exports: {
					AnotherClass: { type: "durable-object", storage: "sqlite" },
				},
			});
			writeWorkerSource({ durableObjects: ["AnotherClass"] });

			const rejection = runWrangler("versions upload");

			// The EWC message is surfaced verbatim (binding/class names + both
			// remediations), not the generic "request to the Cloudflare API
			// failed" envelope.
			await expect(rejection).rejects.toThrow(
				/declared in `exports` but not yet provisioned/
			);
			await expect(rejection).rejects.toThrow(/ctx\.exports\.AnotherClass/);
			await expect(rejection).rejects.not.toThrow(
				/A request to the Cloudflare API .* failed/
			);
		});

		test("does not remap unrelated EWC errors on `versions upload`", async ({
			expect,
		}) => {
			// A different EWC error code must pass through untransformed — the
			// 100406 branch falls through and the original APIError surfaces.
			mockGetScript();

			msw.use(
				http.post(
					`*/accounts/:accountId/workers/scripts/:scriptName/versions`,
					() =>
						HttpResponse.json(
							createFetchResult(null, false, [
								{ code: 10001, message: "some other API error" },
							]),
							// 400 so the upload isn't retried (retryOnAPIFailure
							// retries 5xx and 429, not other 4xx), keeping this
							// test fast.
							{ status: 400 }
						),
					{ once: true }
				)
			);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				durable_objects: {
					bindings: [{ name: "ANOTHER", class_name: "AnotherClass" }],
				},
				exports: {
					AnotherClass: { type: "durable-object", storage: "sqlite" },
				},
			});
			writeWorkerSource({ durableObjects: ["AnotherClass"] });

			const rejection = runWrangler("versions upload");
			await expect(rejection).rejects.toThrow(
				/A request to the Cloudflare API .* failed/
			);
			await expect(rejection).rejects.not.toThrow(
				/declared in `exports` but not yet provisioned/
			);
		});
	});

	describe("workflow exports", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("sends workflow exports with their settings without provisioning the Workflow", async ({
			expect,
		}) => {
			mockGetScript();
			const requests = mockUploadVersion(false, 0);
			let workflowPuts = 0;
			msw.use(
				http.get("*/accounts/:accountId/workflows/:workflowName", () =>
					HttpResponse.json(
						createFetchResult(null, false, [
							{ code: 10200, message: "Workflow not found" },
						]),
						{ status: 404 }
					)
				),
				http.put("*/accounts/:accountId/workflows/:workflowName", () => {
					workflowPuts++;
					return HttpResponse.json(createFetchResult({}));
				})
			);

			writeWranglerConfig(
				{
					name: "test-name",
					main: "./index.js",
					exports: {
						MyWorkflow: {
							type: "workflow",
							name: "my-workflow",
							limits: { steps: 10 },
						},
					},
				},
				"./wrangler.json"
			);
			writeWorkerSource();

			await runWrangler("versions upload --config ./wrangler.json");

			const request = requests[requests.length - 1];
			expect(request.headers.get("Cloudflare-Workers-Script-Api-Date")).toBe(
				"2026-11-09"
			);
			const metadata = await getMetadata(request);
			expect(metadata.exports).toEqual({
				MyWorkflow: {
					type: "workflow",
					name: "my-workflow",
					limits: { steps: 10 },
				},
			});
			expect(workflowPuts).toBe(0);
		});

		test("rejects a binding and an export that declare the same Workflow with different classes", async ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					name: "test-name",
					main: "./index.js",
					workflows: [
						{
							binding: "WORKFLOW",
							name: "my-workflow",
							class_name: "OldWorkflow",
						},
					],
					exports: {
						MyWorkflow: { type: "workflow", name: "my-workflow" },
					},
				},
				"./wrangler.json"
			);
			fs.writeFileSync(
				"index.js",
				dedent`
					import { WorkflowEntrypoint } from "cloudflare:workers";
					export default {};
					export class OldWorkflow extends WorkflowEntrypoint {}
					export class MyWorkflow extends WorkflowEntrypoint {}
				`
			);

			await expect(
				runWrangler("versions upload --config ./wrangler.json")
			).rejects.toThrow(
				'"workflows[0]" and "exports.MyWorkflow" both declare the Workflow "my-workflow", but with different classes ("OldWorkflow" and "MyWorkflow").'
			);
		});
	});

	describe("CI override", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("should override worker name with WRANGLER_CI_OVERRIDE_NAME", async ({
			expect,
		}) => {
			vi.stubEnv("WRANGLER_CI_OVERRIDE_NAME", "ci-worker-name");

			msw.use(
				http.get(
					`*/accounts/:accountId/workers/services/:scriptName`,
					({ params }) => {
						expect(params.scriptName).toEqual("ci-worker-name");
						return HttpResponse.json(
							createFetchResult({
								default_environment: {
									script: { last_deployed_from: "wrangler" },
								},
							})
						);
					},
					{ once: true }
				)
			);

			const capture = captureRequestsFrom(
				http.post(
					`*/accounts/:accountId/workers/scripts/:scriptName/versions`,
					async ({ params }) => {
						expect(params.scriptName).toEqual("ci-worker-name");
						return HttpResponse.json(
							createFetchResult({
								id: "version-id",
								startup_time_ms: 500,
								metadata: { has_preview: false },
							})
						);
					}
				)
			)();

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await runWrangler("versions upload");

			expect(capture.requests.length).toBe(1);
			expect(std.warn).toContain(
				'Failed to match Worker name. Your config file is using the Worker name "test-name", but the CI system expected "ci-worker-name"'
			);
			expect(std.out).toContain("Uploaded ci-worker-name");
		});
	});

	describe("retry on API failure", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("should retry on transient upload failure", async ({ expect }) => {
			mockGetScript();
			// mockUploadVersion with flakeCount=1 already tests this
			// (first request returns error, second succeeds)
			mockUploadVersion(false, 1);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			writeWorkerSource();

			await runWrangler("versions upload");

			expect(std.out).toContain("Uploaded test-name");
		});
	});

	describe("package_dependencies", () => {
		beforeEach(() => {
			setIsTTY(false);
		});

		test("should include package_dependencies in upload metadata", async ({
			expect,
		}) => {
			mockGetScript();
			const requests = mockUploadVersion(false, 0);

			// Create a resolvable public package in node_modules
			const pkgPath = path.join(process.cwd(), "node_modules", "test-dep");
			fs.mkdirSync(pkgPath, { recursive: true });
			fs.writeFileSync(path.join(pkgPath, "index.js"), "module.exports = {}");
			fs.writeFileSync(
				path.join(pkgPath, "package.json"),
				JSON.stringify({ name: "test-dep", version: "1.2.3" })
			);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
			});
			// Write package.json with the dependency
			fs.writeFileSync(
				"package.json",
				JSON.stringify({
					name: "test-project",
					dependencies: {
						"test-dep": "^1.0.0",
					},
				})
			);
			writeWorkerSource();

			await runWrangler("versions upload");

			const metadata = await getMetadata(requests[0]);
			expect(metadata.package_dependencies).toEqual([
				{
					name: "test-dep",
					packageJsonVersion: "^1.0.0",
					installedVersion: "1.2.3",
				},
			]);
		});

		test("should omit package_dependencies when dependencies_instrumentation.enabled is false", async ({
			expect,
		}) => {
			mockGetScript();
			const requests = mockUploadVersion(false, 0);

			// Create a resolvable public package in node_modules
			const pkgPath = path.join(process.cwd(), "node_modules", "test-dep");
			fs.mkdirSync(pkgPath, { recursive: true });
			fs.writeFileSync(path.join(pkgPath, "index.js"), "module.exports = {}");
			fs.writeFileSync(
				path.join(pkgPath, "package.json"),
				JSON.stringify({ name: "test-dep", version: "1.2.3" })
			);

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				dependencies_instrumentation: { enabled: false },
			});
			fs.writeFileSync(
				"package.json",
				JSON.stringify({
					name: "test-project",
					dependencies: {
						"test-dep": "^1.0.0",
					},
				})
			);
			writeWorkerSource();

			await runWrangler("versions upload");

			const metadata = await getMetadata(requests[0]);
			expect(metadata.package_dependencies).toBeUndefined();
		});

		test("should exclude packages matching exclude_packages patterns from upload metadata", async ({
			expect,
		}) => {
			mockGetScript();
			const requests = mockUploadVersion(false, 0);

			// Create two resolvable packages in node_modules
			for (const [name, version] of [
				["@internal/secret", "1.0.0"],
				["public-lib", "2.0.0"],
			] as const) {
				const pkgPath = path.join(process.cwd(), "node_modules", name);
				fs.mkdirSync(pkgPath, { recursive: true });
				fs.writeFileSync(path.join(pkgPath, "index.js"), "module.exports = {}");
				fs.writeFileSync(
					path.join(pkgPath, "package.json"),
					JSON.stringify({ name, version })
				);
			}

			writeWranglerConfig({
				name: "test-name",
				main: "./index.js",
				dependencies_instrumentation: {
					enabled: true,
					exclude_packages: ["@internal/*"],
				},
			});
			fs.writeFileSync(
				"package.json",
				JSON.stringify({
					name: "test-project",
					dependencies: {
						"@internal/secret": "^1.0.0",
						"public-lib": "^2.0.0",
					},
				})
			);
			writeWorkerSource();

			await runWrangler("versions upload");

			const metadata = await getMetadata(requests[0]);
			expect(metadata.package_dependencies).toEqual([
				{
					name: "public-lib",
					packageJsonVersion: "^2.0.0",
					installedVersion: "2.0.0",
				},
			]);
		});
	});
});

const mockExecSync = vi.fn();

// At the top level because `vi.mock` is hoisted to module scope regardless of
// where it is written, so nesting it in the `describe` misrepresented its
// scope: it mocks `child_process` for the whole file, not just these tests.
vi.mock("child_process", () => ({
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- vi.mock callback needs untyped rest args to forward to mock
	execSync: (...args: any[]) => mockExecSync(...args),
}));

describe("generatePreviewAlias", () => {
	mockConsoleMethods();

	beforeEach(() => {
		mockExecSync.mockReset();
	});

	it("returns undefined if not in a git directory", () => {
		mockExecSync.mockImplementationOnce(() => {
			throw new Error("not a git repo");
		});

		const result = generatePreviewAlias("worker");
		expect(result).toBeUndefined();
	});

	it("returns undefined if git branch name cannot be retrieved", () => {
		mockExecSync
			.mockImplementationOnce(() => {}) // is-inside-work-tree
			.mockImplementationOnce(() => {
				throw new Error("failed to get branch");
			});

		const result = generatePreviewAlias("worker");
		expect(result).toBeUndefined();
	});

	it("sanitizes branch names correctly", () => {
		const scriptName = "worker";
		mockExecSync
			.mockImplementationOnce(() => {}) // is-inside-work-tree
			.mockImplementationOnce(() => Buffer.from("feat/awesome-feature"));

		const result = generatePreviewAlias(scriptName);
		expect(result).toBe("feat-awesome-feature");
		expect(result).not.toBeUndefined();
		expect((scriptName + "-" + result).length).toBeLessThanOrEqual(63);
	});

	it("truncates and hashes long branch names that don't fit within DNS label constraints", () => {
		const scriptName = "very-long-worker-name";
		const longBranch = "a".repeat(62);
		mockExecSync
			.mockImplementationOnce(() => {}) // is-inside-work-tree
			.mockImplementationOnce(() => Buffer.from(longBranch));

		const result = generatePreviewAlias(scriptName);

		// Should be truncated to fit: max 63 - 21 - 1 = 41 chars
		// With 4-char hash + hyphen, we have 41 - 4 - 1 = 36 chars for the prefix
		assert(result);
		expect(result).toMatch(/^a{36}-[a-f0-9]{4}$/);
		expect(result.length).toBe(41);
		expect((scriptName + "-" + result).length).toBeLessThanOrEqual(63);
	});

	it("handles multiple, leading, and trailing dashes", () => {
		const scriptName = "testscript";
		mockExecSync
			.mockImplementationOnce(() => {}) // is-inside-work-tree
			.mockImplementationOnce(() => Buffer.from("--some--branch--name--"));

		const result = generatePreviewAlias(scriptName);
		expect(result).toBe("some-branch-name");
		expect(result).not.toBeUndefined();
		expect((scriptName + "-" + result).length).toBeLessThanOrEqual(63);
	});

	it("lowercases branch names", () => {
		const scriptName = "testscript";
		mockExecSync
			.mockImplementationOnce(() => {}) // is-inside-work-tree
			.mockImplementationOnce(() => Buffer.from("HEAD/feature/work"));

		const result = generatePreviewAlias(scriptName);
		expect(result).toBe("head-feature-work");
		expect(result).not.toBeUndefined();
		expect((scriptName + "-" + result).length).toBeLessThanOrEqual(63);
	});

	it("Generates from workers ci branch", () => {
		const scriptName = "testscript";
		vi.stubEnv("WORKERS_CI_BRANCH", "some/debug-branch");

		const result = generatePreviewAlias(scriptName);
		expect(result).toBe("some-debug-branch");
		expect(result).not.toBeUndefined();
		expect((scriptName + "-" + result).length).toBeLessThanOrEqual(63);
	});

	it("Truncates and hashes long workers ci branch names", () => {
		const scriptName = "testscript";
		vi.stubEnv(
			"WORKERS_CI_BRANCH",
			"some/really-really-really-really-really-long-branch-name"
		);

		const result = generatePreviewAlias(scriptName);
		assert(result);
		expect(result).toMatch(
			/^some-really-really-really-really-really-long-br-[a-f0-9]{4}$/
		);
		expect(result.length).toBe(52);
		expect((scriptName + "-" + result).length).toBeLessThanOrEqual(63);
	});

	it("Strips leading dashes from branch name", () => {
		const scriptName = "testscript";
		vi.stubEnv("WORKERS_CI_BRANCH", "-some-branch-name");

		const result = generatePreviewAlias(scriptName);
		expect(result).toBe("some-branch-name");
		expect(result).not.toBeUndefined();
		expect((scriptName + "-" + result).length).toBeLessThanOrEqual(63);
	});

	it("Removes concurrent dashes from branch name", () => {
		const scriptName = "testscript";
		vi.stubEnv("WORKERS_CI_BRANCH", "some----branch-----name");

		const result = generatePreviewAlias(scriptName);
		expect(result).toBe("some-branch-name");
		expect(result).not.toBeUndefined();
		expect((scriptName + "-" + result).length).toBeLessThanOrEqual(63);
	});

	it("Does not produce an alias with leading numbers", () => {
		vi.stubEnv("WORKERS_CI_BRANCH", "0AF0ED");

		const result = generatePreviewAlias("testscript");
		expect(result).toBeUndefined();
	});

	it("returns undefined when script name is too long to allow any alias", () => {
		const scriptName = "a".repeat(60);
		mockExecSync
			.mockImplementationOnce(() => {}) // is-inside-work-tree
			.mockImplementationOnce(() => Buffer.from("short-branch"));

		const result = generatePreviewAlias(scriptName);
		expect(result).toBeUndefined();
	});

	it("handles long branch names with truncation", () => {
		const scriptName = "longer-branch-name-worker";
		const longBranch = "a".repeat(100);
		mockExecSync
			.mockImplementationOnce(() => {}) // is-inside-work-tree
			.mockImplementationOnce(() => Buffer.from(longBranch));

		const result = generatePreviewAlias(scriptName);

		expect(result).toBeDefined();
		expect(result).not.toBeUndefined();
		expect((scriptName + "-" + result).length).toBeLessThanOrEqual(63);
	});
});
