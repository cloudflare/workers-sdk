import { rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { getSettings } from "@cloudflare/deploy-helpers";
import {
	readWranglerConfig,
	runInTempDir,
	writeRedirectedWranglerConfig,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, it } from "vitest";
import { mockServiceScriptData } from "./deploy/helpers";
import { mockAccountId, mockApiToken } from "./helpers/mock-account-id";
import { mockConsoleMethods } from "./helpers/mock-console";
import { clearDialogs, mockPrompt, mockSelect } from "./helpers/mock-dialogs";
import { useMockIsTTY } from "./helpers/mock-istty";
import {
	mockCreateKVNamespace,
	mockListKVNamespacesRequest,
} from "./helpers/mock-kv";
import { mockUploadWorkerRequest } from "./helpers/mock-upload-worker";
import { mockGetSettings } from "./helpers/mock-worker-settings";
import { mockSubDomainRequest } from "./helpers/mock-workers-subdomain";
import {
	createFetchResult,
	msw,
	mswSuccessDeploymentScriptMetadata,
} from "./helpers/msw";
import { mswListNewDeploymentsLatestFull } from "./helpers/msw/handlers/versions";
import { runWrangler } from "./helpers/run-wrangler";
import { writeWorkerSource } from "./helpers/write-worker-source";
import type { DatabaseInfo } from "../d1/types";
import type { ExpectStatic } from "vitest";

describe("resource provisioning", () => {
	const std = mockConsoleMethods();
	mockAccountId();
	mockApiToken();
	runInTempDir();
	const { setIsTTY } = useMockIsTTY();

	beforeEach(() => {
		setIsTTY(true);
		msw.use(
			...mswSuccessDeploymentScriptMetadata,
			...mswListNewDeploymentsLatestFull,
			http.get(
				"*/accounts/:accountId/workers/scripts/:scriptName/secrets",
				() => HttpResponse.json(createFetchResult([]))
			)
		);
		mockSubDomainRequest();
		writeWorkerSource();
		writeWranglerConfig({
			main: "index.js",
			kv_namespaces: [{ binding: "KV" }],
			r2_buckets: [{ binding: "R2" }],
			d1_databases: [{ binding: "D1" }],
		});
	});
	afterEach(() => {
		clearDialogs();
	});

	it("should inherit KV, R2 and D1 bindings if they could be found from the settings", async ({
		expect,
	}) => {
		mockGetSettings({
			result: {
				bindings: [
					{
						type: "kv_namespace",
						name: "KV",
						namespace_id: "kv-id",
					},
					{
						type: "r2_bucket",
						name: "R2",
						bucket_name: "test-bucket",
					},
					{
						type: "d1",
						name: "D1",
						id: "d1-id",
					},
				],
			},
		});
		mockUploadWorkerRequest({
			expectedBindings: [
				{
					name: "KV",
					type: "inherit",
				},
				{
					name: "R2",
					type: "inherit",
				},
				{
					name: "D1",
					type: "inherit",
				},
			],
		});

		await runWrangler("deploy --x-auto-create=false");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Total Upload: xx KiB / gzip: xx KiB
			Worker Startup Time: 100 ms
			Your Worker has access to the following bindings:
			Binding                 Resource
			env.KV (inherited)      KV Namespace
			env.D1 (inherited)      D1 Database
			env.R2 (inherited)      R2 Bucket

			Uploaded test-name (TIMINGS)
			Deployed test-name triggers (TIMINGS)
			  https://test-name.test-sub-domain.workers.dev
			Current Version ID: Galaxy-Class"
		`);
		expect(std.err).toMatchInlineSnapshot(`""`);
		expect(std.warn).toMatchInlineSnapshot(`""`);
	});

	describe("with --dispatch-namespace", () => {
		beforeEach(() => {
			writeWranglerConfig({
				main: "index.js",
				vars: { MY_VAR: "value" },
				kv_namespaces: [{ binding: "KV" }],
			});
		});

		it("should inherit bindings from the dispatch namespace Worker's settings", async ({
			expect,
		}) => {
			mockServiceScriptData({
				dispatchNamespace: "my-namespace",
				script: { id: "test-name" },
			});
			msw.use(
				http.get(
					"*/accounts/:accountId/workers/dispatch/namespaces/:namespace/scripts/:scriptName/secrets",
					() => HttpResponse.json(createFetchResult([]))
				),
				http.get(
					"*/accounts/:accountId/workers/dispatch/namespaces/:namespace/scripts/:scriptName/settings",
					() =>
						HttpResponse.json(
							createFetchResult({
								bindings: [
									{ type: "kv_namespace", name: "KV", namespace_id: "kv-id" },
								],
							})
						)
				)
			);
			mockUploadWorkerRequest({
				useOldUploadApi: true,
				expectedDispatchNamespace: "my-namespace",
				expectedBindings: [
					{ name: "MY_VAR", type: "plain_text", text: "value" },
					{ name: "KV", type: "inherit" },
				],
			});

			await runWrangler(
				"deploy --dispatch-namespace my-namespace --x-auto-create=false"
			);
			expect(std.out).toContain("env.KV (inherited)");
		});

		it("should not fetch secrets for a new Worker in a dispatch namespace", async ({
			expect,
		}) => {
			writeWranglerConfig({ main: "index.js", vars: { MY_VAR: "value" } });
			mockServiceScriptData({ dispatchNamespace: "my-namespace" });
			let secretsFetched = false;
			let settingsFetched = false;
			msw.use(
				http.get(
					"*/accounts/:accountId/workers/dispatch/namespaces/:namespace/scripts/:scriptName/secrets",
					() => {
						secretsFetched = true;
						return HttpResponse.json(createFetchResult([]));
					}
				),
				http.get(
					"*/accounts/:accountId/workers/dispatch/namespaces/:namespace/scripts/:scriptName/settings",
					() => {
						settingsFetched = true;
						return HttpResponse.json(
							createFetchResult(null, false, [
								{ code: 10007, message: "workers.api.error.script_not_found" },
							]),
							{ status: 404 }
						);
					}
				)
			);
			mockUploadWorkerRequest({
				useOldUploadApi: true,
				expectedDispatchNamespace: "my-namespace",
			});

			await runWrangler("deploy --dispatch-namespace my-namespace");
			expect(std.out).toContain("Uploaded test-name");
			expect(secretsFetched).toBe(false);
			expect(settingsFetched).toBe(true);
		});
	});

	it("auto-provisions Queue, Dispatch Namespace, and Flagship bindings", async ({
		expect,
	}) => {
		writeWranglerConfig({
			main: "index.js",
			queues: { producers: [{ binding: "QUEUE" }] },
			dispatch_namespaces: [{ binding: "DISPATCH" }],
			flagship: [{ binding: "FLAGS" }],
		});
		mockGetSettings();
		msw.use(
			http.get("*/accounts/:accountId/queues", () =>
				HttpResponse.json(createFetchResult([]))
			),
			http.post("*/accounts/:accountId/queues", async ({ request }) => {
				expect(await request.json()).toEqual({ queue_name: "test-name-queue" });
				return HttpResponse.json(
					createFetchResult({ queue_name: "test-name-queue" })
				);
			}),
			http.get("*/accounts/:accountId/workers/dispatch/namespaces", () =>
				HttpResponse.json(createFetchResult([]))
			),
			http.post(
				"*/accounts/:accountId/workers/dispatch/namespaces",
				async ({ request }) => {
					expect(await request.json()).toEqual({ name: "test-name-dispatch" });
					return HttpResponse.json(
						createFetchResult({
							namespace_id: "dispatch-id",
							namespace_name: "test-name-dispatch",
						})
					);
				}
			),
			http.get("*/accounts/:accountId/flagship/apps", () =>
				HttpResponse.json(createFetchResult([]))
			),
			http.post("*/accounts/:accountId/flagship/apps", async ({ request }) => {
				expect(await request.json()).toEqual({ name: "test-name-flags" });
				return HttpResponse.json(
					createFetchResult({ id: "flagship-id", name: "test-name-flags" })
				);
			})
		);
		mockUploadWorkerRequest({
			expectedBindings: [
				{ name: "QUEUE", type: "queue", queue_name: "test-name-queue" },
				{
					name: "DISPATCH",
					type: "dispatch_namespace",
					namespace: "test-name-dispatch",
				},
				{ name: "FLAGS", type: "flagship", app_id: "flagship-id" },
			],
		});

		await runWrangler("deploy");

		expect(std.err).toBe("");
	});

	it("skips provisioning a resource type when Wrangler cannot check whether it exists", async ({
		expect,
	}) => {
		writeWranglerConfig({
			main: "index.js",
			kv_namespaces: [{ binding: "KV" }],
			r2_buckets: [{ binding: "R2" }],
		});
		mockGetSettings();
		mockListKVNamespacesRequest(expect);
		mockCreateKVNamespace(expect, {
			resultId: "new-kv-id",
			assertTitle: "test-name-kv",
		});

		let r2BucketCreated = false;
		msw.use(
			http.get("*/accounts/:accountId/r2/buckets", () =>
				HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 10000, message: "Authentication error" },
					]),
					{ status: 403 }
				)
			),
			http.post("*/accounts/:accountId/r2/buckets", () => {
				r2BucketCreated = true;
				return HttpResponse.json(createFetchResult({}));
			})
		);
		mockUploadWorkerRequest({
			expectedBindings: [
				{ name: "KV", type: "kv_namespace", namespace_id: "new-kv-id" },
				{ name: "R2", type: "inherit" },
			],
		});

		await runWrangler("deploy");

		expect(r2BucketCreated).toBe(false);
		expect(std.out).toContain("Uploaded test-name");
		expect(std.warn).toContain(
			"Skipping automatic provisioning for the following bindings"
		);
		expect(std.warn).toContain("R2 - R2");
		expect(std.err).toBe("");
	});

	it("fails provisioning when a resource check fails with a non-permission error", async ({
		expect,
	}) => {
		writeWranglerConfig({
			main: "index.js",
			r2_buckets: [{ binding: "R2" }],
		});
		mockGetSettings();
		msw.use(
			http.get("*/accounts/:accountId/r2/buckets", () =>
				HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 10000, message: "Internal Server Error" },
					]),
					{ status: 500 }
				)
			)
		);

		await expect(runWrangler("deploy")).rejects.toThrow(
			"A request to the Cloudflare API"
		);
	});

	it.for(["deploy", "versions upload"])(
		"shows how to recover from an R2 bucket name conflict during %s",
		async (command, { expect }) => {
			writeWranglerConfig({
				main: "index.js",
				r2_buckets: [{ binding: "R2", jurisdiction: "eu" }],
			});
			mockGetSettings();
			msw.use(
				http.get("*/accounts/:accountId/r2/buckets", () =>
					HttpResponse.json(createFetchResult({ buckets: [] }))
				),
				http.post("*/accounts/:accountId/r2/buckets", () =>
					HttpResponse.json(
						createFetchResult(null, false, [
							{ code: 10004, message: "Bucket already exists." },
						]),
						{ status: 409 }
					)
				)
			);

			await expect(runWrangler(`${command} --x-provision --x-auto-create`))
				.rejects.toMatchInlineSnapshot(`
				[Error: Couldn't provision R2 Bucket binding "R2" for Worker "test-name".
				The R2 Bucket "test-name-r2" already exists. A previous deploy may have created it before the Worker upload failed.

				Look for it with \`wrangler r2 bucket info test-name-r2 --jurisdiction eu\`

				If this is the R2 Bucket you want, set 'bucket_name' to "test-name-r2" on the "R2" binding in your project config. Otherwise, set a valid, unused name. Then retry your command.]
			`);
		}
	);

	it("shows the full KV conflict error with a copyable namespace ID", async ({
		expect,
	}) => {
		writeWranglerConfig({
			main: "index.js",
			kv_namespaces: [{ binding: "STATE" }],
		});
		mockGetSettings();
		mockListKVNamespacesRequest(expect, {
			title: "test-name-state",
			id: "existing-kv-id",
		});
		msw.use(
			http.post("*/accounts/:accountId/storage/kv/namespaces", () =>
				HttpResponse.json(
					createFetchResult(null, false, [
						{
							code: 10014,
							message:
								"A namespace with this account ID and title already exists",
						},
					]),
					{ status: 400 }
				)
			)
		);

		await expect(runWrangler("deploy --x-provision --x-auto-create")).rejects
			.toMatchInlineSnapshot(`
			[Error: Couldn't provision KV Namespace binding "STATE" for Worker "test-name".
			The KV Namespace "test-name-state" already exists. A previous deploy may have created it before the Worker upload failed.
			Existing resource ID: \`existing-kv-id\`

			Look for it with \`wrangler kv namespace list\`

			If this is the resource you want, set 'id' on the "STATE" binding in your project config to the ID above. To use a new resource, create one with an unused name using \`wrangler kv namespace create <new-title>\` and set 'id' to the returned ID. Then retry your command.]
		`);
	});

	it("warns after a successful deploy when every provisionable binding skipped provisioning", async ({
		expect,
	}) => {
		writeWranglerConfig({
			main: "index.js",
			r2_buckets: [{ binding: "R2", bucket_name: "existing-bucket" }],
		});
		mockGetSettings();
		msw.use(
			http.get("*/accounts/:accountId/r2/buckets/existing-bucket", () =>
				HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 10000, message: "Authentication error" },
					]),
					{ status: 403 }
				)
			)
		);
		mockUploadWorkerRequest({
			expectedBindings: [
				{ name: "R2", type: "r2_bucket", bucket_name: "existing-bucket" },
			],
		});

		await runWrangler("deploy");

		expect(std.out).toContain("Uploaded test-name");
		expect(std.out).not.toContain(
			"The following bindings need to be provisioned"
		);
		expect(std.warn).toContain(
			"Skipping automatic provisioning for the following bindings"
		);
		expect(std.warn).toContain("R2 - R2");
	});

	it("does not inherit from an existing D1 binding when a permission error prevents checking the configured database name", async ({
		expect,
	}) => {
		writeWranglerConfig({
			main: "index.js",
			d1_databases: [{ binding: "D1", database_name: "new-d1-name" }],
		});
		mockGetSettings({
			result: {
				bindings: [{ type: "d1", name: "D1", id: "old-d1-id" }],
			},
		});
		msw.use(
			http.get(
				"*/accounts/:accountId/d1/database/:databaseId",
				({ params }) => {
					expect(params.databaseId).toBe("old-d1-id");
					return HttpResponse.json(
						createFetchResult(null, false, [
							{ code: 10000, message: "Authentication error" },
						]),
						{ status: 403 }
					);
				}
			)
		);

		await expect(runWrangler("deploy")).rejects.toThrow(
			'D1 bindings must have a "database_id" field'
		);
		expect(std.warn).toBe("");
	});

	it("preserves an explicitly configured resource name when the provisioning picker cannot load resources", async ({
		expect,
	}) => {
		writeWranglerConfig({
			main: "index.js",
			r2_buckets: [{ binding: "R2", bucket_name: "existing-bucket" }],
		});
		mockGetSettings();
		mockGetR2Bucket(expect, "existing-bucket", true);

		let r2BucketCreated = false;
		msw.use(
			http.get("*/accounts/:accountId/r2/buckets", () =>
				HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 10000, message: "Authentication error" },
					]),
					{ status: 403 }
				)
			),
			http.post("*/accounts/:accountId/r2/buckets", () => {
				r2BucketCreated = true;
				return HttpResponse.json(createFetchResult({}));
			})
		);
		mockUploadWorkerRequest({
			expectedBindings: [
				{ name: "R2", type: "r2_bucket", bucket_name: "existing-bucket" },
			],
		});

		await runWrangler("deploy");

		expect(r2BucketCreated).toBe(false);
		expect(std.warn).toContain(
			"Skipping automatic provisioning for the following bindings"
		);
		expect(std.warn).toContain("R2 - R2");
	});

	it("preserves skipped binding array positions when a later binding of the same type provisions successfully", async ({
		expect,
	}) => {
		writeWranglerConfig({
			main: "index.js",
			r2_buckets: [
				{ binding: "R2_ONE", bucket_name: "first-bucket" },
				{ binding: "R2_TWO" },
			],
		});
		mockGetSettings();

		let firstBucketCreated = false;
		msw.use(
			http.get("*/accounts/:accountId/r2/buckets/first-bucket", () =>
				HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 10000, message: "Authentication error" },
					]),
					{ status: 403 }
				)
			),
			http.get("*/accounts/:accountId/r2/buckets", () =>
				HttpResponse.json(createFetchResult({ buckets: [] }))
			),
			http.post("*/accounts/:accountId/r2/buckets", async ({ request }) => {
				const requestBody = await request.json();
				if (
					typeof requestBody === "object" &&
					requestBody !== null &&
					"name" in requestBody &&
					requestBody.name === "first-bucket"
				) {
					firstBucketCreated = true;
				}
				expect(requestBody).toMatchObject({ name: "test-name-r2-two" });
				return HttpResponse.json(createFetchResult({}));
			})
		);
		mockUploadWorkerRequest({
			expectedBindings: [
				{ name: "R2_ONE", type: "r2_bucket", bucket_name: "first-bucket" },
				{ name: "R2_TWO", type: "r2_bucket", bucket_name: "test-name-r2-two" },
			],
		});

		await runWrangler("deploy");

		expect(firstBucketCreated).toBe(false);
		expect(await readFile("wrangler.toml", "utf-8")).toMatchInlineSnapshot(`
			"compatibility_date = "2022-01-12"
			name = "test-name"
			main = "index.js"

			[[r2_buckets]]
			binding = "R2_ONE"
			bucket_name = "first-bucket"

			[[r2_buckets]]
			binding = "R2_TWO"
			bucket_name = "test-name-r2-two"
			"
		`);
		expect(std.warn).toContain(
			"Skipping automatic provisioning for the following bindings"
		);
		expect(std.warn).toContain("R2 - R2_ONE");
	});

	it("provisions a Queue used by both a producer and consumer", async ({
		expect,
	}) => {
		const queueName = "test-name-queue";
		let queueCreated = false;
		writeWranglerConfig({
			main: "index.js",
			queues: {
				producers: [{ binding: "QUEUE" }],
				consumers: [{ queue: queueName }],
			},
		});
		mockGetSettings();
		msw.use(
			http.get("*/accounts/:accountId/queues", () =>
				HttpResponse.json(
					createFetchResult(
						queueCreated
							? [
									{
										queue_id: "queue-id",
										queue_name: queueName,
										producers: [],
										consumers: [],
										producers_total_count: 0,
										consumers_total_count: 0,
										created_on: "",
										modified_on: "",
									},
								]
							: []
					)
				)
			),
			http.post("*/accounts/:accountId/queues", () => {
				queueCreated = true;
				return HttpResponse.json(
					createFetchResult({ queue_id: "queue-id", queue_name: queueName })
				);
			}),
			http.post("*/accounts/:accountId/queues/:queueId/consumers", () =>
				HttpResponse.json(createFetchResult({ consumer_id: "consumer-id" }))
			)
		);
		mockUploadWorkerRequest({
			expectedBindings: [
				{ name: "QUEUE", type: "queue", queue_name: queueName },
			],
		});

		await runWrangler("deploy");

		expect(queueCreated).toBe(true);
		expect(std.out).toContain("Producer for test-name-queue");
		expect(std.out).not.toContain("Producer for undefined");
		expect(std.err).toBe("");
	});

	it("can select Queue, Dispatch Namespace, and Flagship resources from later pages", async ({
		expect,
	}) => {
		writeWranglerConfig({
			main: "index.js",
			queues: { producers: [{ binding: "QUEUE" }] },
			dispatch_namespaces: [{ binding: "DISPATCH" }],
			flagship: [{ binding: "FLAGS" }],
		});
		mockGetSettings();
		msw.use(
			http.get("*/accounts/:accountId/queues", ({ request }) => {
				const page = new URL(request.url).searchParams.get("page");
				return HttpResponse.json(
					createFetchResult(
						[
							{
								queue_name: page === "2" ? "second-queue" : "first-queue",
							},
						],
						true,
						[],
						[],
						{ page: Number(page), per_page: 1, count: 1, total_count: 2 }
					)
				);
			}),
			http.get(
				"*/accounts/:accountId/workers/dispatch/namespaces",
				({ request }) => {
					const page = new URL(request.url).searchParams.get("page");
					const name = page === "2" ? "second-dispatch" : "first-dispatch";
					return HttpResponse.json(
						createFetchResult(
							[{ namespace_id: `${name}-id`, namespace_name: name }],
							true,
							[],
							[],
							{ page: Number(page), per_page: 1, count: 1, total_count: 2 }
						)
					);
				}
			),
			http.get("*/accounts/:accountId/flagship/apps", ({ request }) => {
				const cursor = new URL(request.url).searchParams.get("cursor");
				const app = cursor
					? { id: "second-app-id", name: "second-app" }
					: { id: "first-app-id", name: "first-app" };
				return HttpResponse.json(
					createFetchResult(
						[app],
						true,
						[],
						[],
						cursor ? { count: 1 } : { count: 1, cursor: "next" }
					)
				);
			})
		);
		mockSelect(
			{
				text: "Would you like to connect an existing Queue or create a new one?",
				result: "second-queue",
			},
			{
				text: "Would you like to connect an existing Dispatch Namespace or create a new one?",
				result: "second-dispatch",
			},
			{
				text: "Would you like to connect an existing Flagship App or create a new one?",
				result: "second-app-id",
			}
		);
		mockUploadWorkerRequest({
			expectedBindings: [
				{ name: "QUEUE", type: "queue", queue_name: "second-queue" },
				{
					name: "DISPATCH",
					type: "dispatch_namespace",
					namespace: "second-dispatch",
				},
				{ name: "FLAGS", type: "flagship", app_id: "second-app-id" },
			],
		});

		await runWrangler("deploy --x-auto-create=false");

		expect(std.err).toBe("");
	});

	it("inherits Queue, Dispatch Namespace, and Flagship bindings", async ({
		expect,
	}) => {
		writeWranglerConfig({
			main: "index.js",
			queues: { producers: [{ binding: "QUEUE" }] },
			dispatch_namespaces: [{ binding: "DISPATCH" }],
			flagship: [{ binding: "FLAGS" }],
		});
		mockGetSettings({
			result: {
				bindings: [
					{ type: "queue", name: "QUEUE", queue_name: "existing-queue" },
					{
						type: "dispatch_namespace",
						name: "DISPATCH",
						namespace: "existing-dispatch",
					},
					{ type: "flagship", name: "FLAGS", app_id: "existing-app" },
				],
			},
		});
		mockUploadWorkerRequest({
			expectedBindings: [
				{ name: "QUEUE", type: "inherit" },
				{ name: "DISPATCH", type: "inherit" },
				{ name: "FLAGS", type: "inherit" },
			],
		});

		await runWrangler("deploy");

		expect(std.out).not.toContain("Producer for undefined");
		expect(std.out).toContain("Producer for QUEUE");
		expect(std.err).toBe("");
	});

	it("preserves Queue and Dispatch Namespace options when reusing deployed resources", async ({
		expect,
	}) => {
		writeWranglerConfig({
			main: "index.js",
			queues: {
				producers: [{ binding: "QUEUE", delivery_delay: 5 }],
			},
			dispatch_namespaces: [
				{
					binding: "DISPATCH",
					outbound: { service: "outbound-worker", parameters: ["context"] },
				},
			],
		});
		mockGetSettings({
			result: {
				bindings: [
					{ type: "queue", name: "QUEUE", queue_name: "existing-queue" },
					{
						type: "dispatch_namespace",
						name: "DISPATCH",
						namespace: "existing-dispatch",
					},
				],
			},
		});
		msw.use(
			http.get("*/accounts/:accountId/queues", () =>
				HttpResponse.json(createFetchResult([{ queue_name: "existing-queue" }]))
			),
			http.get("*/accounts/:accountId/workers/dispatch/namespaces", () =>
				HttpResponse.json(
					createFetchResult([
						{
							namespace_id: "dispatch-id",
							namespace_name: "existing-dispatch",
						},
					])
				)
			)
		);
		mockUploadWorkerRequest({
			expectedBindings: [
				{
					name: "QUEUE",
					type: "queue",
					queue_name: "existing-queue",
					delivery_delay: 5,
				},
				{
					name: "DISPATCH",
					type: "dispatch_namespace",
					namespace: "existing-dispatch",
					outbound: {
						worker: {
							service: "outbound-worker",
						},
						params: [{ name: "context" }],
					},
				},
			],
		});

		await runWrangler("deploy");

		expect(std.err).toBe("");
	});

	describe("provisions KV, R2 and D1 bindings if not found in worker settings", () => {
		it("can provision KV, R2 and D1 bindings with existing resources", async ({
			expect,
		}) => {
			mockGetSettings();
			mockListKVNamespacesRequest(expect, {
				title: "test-kv",
				id: "existing-kv-id",
			});
			msw.use(
				http.get("*/accounts/:accountId/d1/database", async () => {
					return HttpResponse.json(
						createFetchResult([
							{
								name: "db-name",
								uuid: "existing-d1-id",
							},
						])
					);
				}),
				http.get("*/accounts/:accountId/r2/buckets", async () => {
					return HttpResponse.json(
						createFetchResult({
							buckets: [
								{
									name: "existing-bucket-name",
								},
							],
						})
					);
				})
			);

			mockSelect({
				text: "Would you like to connect an existing KV Namespace or create a new one?",
				result: "existing-kv-id",
			});
			mockSelect({
				text: "Would you like to connect an existing D1 Database or create a new one?",
				result: "existing-d1-id",
			});
			mockSelect({
				text: "Would you like to connect an existing R2 Bucket or create a new one?",
				result: "existing-bucket-name",
			});

			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "KV",
						type: "kv_namespace",
						namespace_id: "existing-kv-id",
					},
					{
						name: "R2",
						type: "r2_bucket",
						bucket_name: "existing-bucket-name",
					},
					{
						name: "D1",
						type: "d1",
						database_id: "existing-d1-id",
					},
				],
			});

			await runWrangler("deploy --x-auto-create=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB

				The following bindings need to be provisioned:
				Binding        Resource
				env.KV         KV Namespace
				env.D1         D1 Database
				env.R2         R2 Bucket


				Provisioning KV (KV Namespace)...
				✨ KV provisioned 🎉

				Provisioning D1 (D1 Database)...
				✨ D1 provisioned 🎉

				Provisioning R2 (R2 Bucket)...
				✨ R2 provisioned 🎉

				Your Worker was deployed with provisioned resources. We've written the IDs of these resources to your config file, which you can choose to save or discard. Either way future deploys will continue to work.
				🎉 Resources provisioned, continuing with deployment...

				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                            Resource
				env.KV (existing-kv-id)            KV Namespace
				env.D1 (existing-d1-id)            D1 Database
				env.R2 (existing-bucket-name)      R2 Bucket

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("can provision KV, R2 and D1 bindings with existing resources, and lets you search when there are too many to list", async ({
			expect,
		}) => {
			mockGetSettings();
			msw.use(
				http.get(
					"*/accounts/:accountId/storage/kv/namespaces",
					async () => {
						const result = [1, 2, 3, 4, 5].map((i) => ({
							title: `test-kv-${i}`,
							id: `existing-kv-id-${i}`,
						}));
						return HttpResponse.json(createFetchResult(result));
					},
					{ once: true }
				),
				http.get("*/accounts/:accountId/d1/database", async () => {
					const result = [1, 2, 3, 4, 5].map((i) => ({
						name: `test-d1-${i}`,
						uuid: `existing-d1-id-${i}`,
					}));
					return HttpResponse.json(createFetchResult(result));
				}),
				http.get("*/accounts/:accountId/r2/buckets", async () => {
					const result = [1, 2, 3, 4, 5].map((i) => ({
						name: `existing-bucket-${i}`,
					}));
					return HttpResponse.json(
						createFetchResult({
							buckets: result,
						})
					);
				})
			);

			mockSelect({
				text: "Would you like to connect an existing KV Namespace or create a new one?",
				result: "__WRANGLER_INTERNAL_SEARCH",
			});
			mockPrompt({
				text: "Enter the title or id for an existing KV Namespace",
				result: "existing-kv-id-1",
			});
			mockSelect({
				text: "Would you like to connect an existing D1 Database or create a new one?",
				result: "__WRANGLER_INTERNAL_SEARCH",
			});
			mockPrompt({
				text: "Enter the name or id for an existing D1 Database",
				result: "existing-d1-id-1",
			});
			mockSelect({
				text: "Would you like to connect an existing R2 Bucket or create a new one?",
				result: "__WRANGLER_INTERNAL_SEARCH",
			});
			mockPrompt({
				text: "Enter the name for an existing R2 Bucket",
				result: "existing-bucket-1",
			});

			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "KV",
						type: "kv_namespace",
						namespace_id: "existing-kv-id-1",
					},
					{
						name: "R2",
						type: "r2_bucket",
						bucket_name: "existing-bucket-1",
					},
					{
						name: "D1",
						type: "d1",
						database_id: "existing-d1-id-1",
					},
				],
			});

			await runWrangler("deploy --x-auto-create=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB

				The following bindings need to be provisioned:
				Binding        Resource
				env.KV         KV Namespace
				env.D1         D1 Database
				env.R2         R2 Bucket


				Provisioning KV (KV Namespace)...
				✨ KV provisioned 🎉

				Provisioning D1 (D1 Database)...
				✨ D1 provisioned 🎉

				Provisioning R2 (R2 Bucket)...
				✨ R2 provisioned 🎉

				Your Worker was deployed with provisioned resources. We've written the IDs of these resources to your config file, which you can choose to save or discard. Either way future deploys will continue to work.
				🎉 Resources provisioned, continuing with deployment...

				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                         Resource
				env.KV (existing-kv-id-1)       KV Namespace
				env.D1 (existing-d1-id-1)       D1 Database
				env.R2 (existing-bucket-1)      R2 Bucket

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("can provision KV, R2 and D1 bindings with new resources", async ({
			expect,
		}) => {
			mockGetSettings();
			mockListKVNamespacesRequest(expect, {
				title: "test-kv",
				id: "existing-kv-id",
			});
			msw.use(
				http.get("*/accounts/:accountId/d1/database", async () => {
					return HttpResponse.json(
						createFetchResult([
							{
								name: "db-name",
								uuid: "existing-d1-id",
							},
						])
					);
				}),
				http.get("*/accounts/:accountId/r2/buckets", async () => {
					return HttpResponse.json(
						createFetchResult({
							buckets: [
								{
									name: "existing-bucket-name",
								},
							],
						})
					);
				})
			);

			mockSelect({
				text: "Would you like to connect an existing KV Namespace or create a new one?",
				result: "__WRANGLER_INTERNAL_NEW",
			});
			mockPrompt({
				text: "Enter a name for your new KV Namespace",
				result: "new-kv",
			});
			mockCreateKVNamespace(expect, {
				assertTitle: "new-kv",
				resultId: "new-kv-id",
			});

			mockSelect({
				text: "Would you like to connect an existing D1 Database or create a new one?",
				result: "__WRANGLER_INTERNAL_NEW",
			});
			mockPrompt({
				text: "Enter a name for your new D1 Database",
				result: "new-d1",
			});
			mockCreateD1Database(expect, {
				assertName: "new-d1",
				resultId: "new-d1-id",
			});

			mockSelect({
				text: "Would you like to connect an existing R2 Bucket or create a new one?",
				result: "__WRANGLER_INTERNAL_NEW",
			});
			mockPrompt({
				text: "Enter a name for your new R2 Bucket",
				result: "new-r2",
			});
			mockCreateR2Bucket(expect, {
				assertBucketName: "new-r2",
			});

			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "KV",
						type: "kv_namespace",
						namespace_id: "new-kv-id",
					},
					{
						name: "R2",
						type: "r2_bucket",
						bucket_name: "new-r2",
					},
					{
						name: "D1",
						type: "d1",
						database_id: "new-d1-id",
					},
				],
			});

			await runWrangler("deploy --x-auto-create=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB

				The following bindings need to be provisioned:
				Binding        Resource
				env.KV         KV Namespace
				env.D1         D1 Database
				env.R2         R2 Bucket


				Provisioning KV (KV Namespace)...
				🌀 Creating new KV Namespace "new-kv"...
				✨ KV provisioned 🎉

				Provisioning D1 (D1 Database)...
				🌀 Creating new D1 Database "new-d1"...
				✨ D1 provisioned 🎉

				Provisioning R2 (R2 Bucket)...
				🌀 Creating new R2 Bucket "new-r2"...
				✨ R2 provisioned 🎉

				Your Worker was deployed with provisioned resources. We've written the IDs of these resources to your config file, which you can choose to save or discard. Either way future deploys will continue to work.
				🎉 Resources provisioned, continuing with deployment...

				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                 Resource
				env.KV (new-kv-id)      KV Namespace
				env.D1 (new-d1-id)      D1 Database
				env.R2 (new-r2)         R2 Bucket

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);

			// IDs should be written back to the config file
			expect(await readFile("wrangler.toml", "utf-8")).toMatchInlineSnapshot(`
				"compatibility_date = "2022-01-12"
				name = "test-name"
				main = "index.js"

				[[kv_namespaces]]
				binding = "KV"
				id = "new-kv-id"

				[[r2_buckets]]
				binding = "R2"
				bucket_name = "new-r2"

				[[d1_databases]]
				binding = "D1"
				database_id = "new-d1-id"
				"
			`);
		});

		it("can provision KV, R2 and D1 bindings with new resources w/ redirected config", async ({
			expect,
		}) => {
			writeRedirectedWranglerConfig({
				main: "../index.js",
				compatibility_flags: ["nodejs_compat"],
				kv_namespaces: [{ binding: "KV" }],
				r2_buckets: [{ binding: "R2" }],
				d1_databases: [{ binding: "D1" }],
			});
			mockGetSettings();
			mockListKVNamespacesRequest(expect, {
				title: "test-kv",
				id: "existing-kv-id",
			});
			msw.use(
				http.get("*/accounts/:accountId/d1/database", async () => {
					return HttpResponse.json(
						createFetchResult([
							{
								name: "db-name",
								uuid: "existing-d1-id",
							},
						])
					);
				}),
				http.get("*/accounts/:accountId/r2/buckets", async () => {
					return HttpResponse.json(
						createFetchResult({
							buckets: [
								{
									name: "existing-bucket-name",
								},
							],
						})
					);
				})
			);

			mockSelect({
				text: "Would you like to connect an existing KV Namespace or create a new one?",
				result: "__WRANGLER_INTERNAL_NEW",
			});
			mockPrompt({
				text: "Enter a name for your new KV Namespace",
				result: "new-kv",
			});
			mockCreateKVNamespace(expect, {
				assertTitle: "new-kv",
				resultId: "new-kv-id",
			});

			mockSelect({
				text: "Would you like to connect an existing D1 Database or create a new one?",
				result: "__WRANGLER_INTERNAL_NEW",
			});
			mockPrompt({
				text: "Enter a name for your new D1 Database",
				result: "new-d1",
			});
			mockCreateD1Database(expect, {
				assertName: "new-d1",
				resultId: "new-d1-id",
			});

			mockSelect({
				text: "Would you like to connect an existing R2 Bucket or create a new one?",
				result: "__WRANGLER_INTERNAL_NEW",
			});
			mockPrompt({
				text: "Enter a name for your new R2 Bucket",
				result: "new-r2",
			});
			mockCreateR2Bucket(expect, {
				assertBucketName: "new-r2",
			});

			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "KV",
						type: "kv_namespace",
						namespace_id: "new-kv-id",
					},
					{
						name: "R2",
						type: "r2_bucket",
						bucket_name: "new-r2",
					},
					{
						name: "D1",
						type: "d1",
						database_id: "new-d1-id",
					},
				],
			});

			await runWrangler("deploy --x-auto-create=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB

				The following bindings need to be provisioned:
				Binding        Resource
				env.KV         KV Namespace
				env.D1         D1 Database
				env.R2         R2 Bucket


				Provisioning KV (KV Namespace)...
				🌀 Creating new KV Namespace "new-kv"...
				✨ KV provisioned 🎉

				Provisioning D1 (D1 Database)...
				🌀 Creating new D1 Database "new-d1"...
				✨ D1 provisioned 🎉

				Provisioning R2 (R2 Bucket)...
				🌀 Creating new R2 Bucket "new-r2"...
				✨ R2 provisioned 🎉

				Your Worker was deployed with provisioned resources. We've written the IDs of these resources to your config file, which you can choose to save or discard. Either way future deploys will continue to work.
				🎉 Resources provisioned, continuing with deployment...

				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                 Resource
				env.KV (new-kv-id)      KV Namespace
				env.D1 (new-d1-id)      D1 Database
				env.R2 (new-r2)         R2 Bucket

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);

			// IDs should be written back to the user config file
			expect(await readFile("wrangler.toml", "utf-8")).toMatchInlineSnapshot(`
				"compatibility_date = "2022-01-12"
				name = "test-name"
				main = "index.js"

				[[kv_namespaces]]
				binding = "KV"
				id = "new-kv-id"

				[[r2_buckets]]
				binding = "R2"
				bucket_name = "new-r2"

				[[d1_databases]]
				binding = "D1"
				database_id = "new-d1-id"
				"
			`);

			rmSync(".wrangler/deploy/config.json");
		});

		it("preserves original D1 fields and order when writing a provisioned ID", async ({
			expect,
		}) => {
			writeWranglerConfig(
				{
					main: "index.js",
					d1_databases: [
						{
							binding: "EXISTING",
							database_id: "original-id",
							migrations_dir: "other-migrations",
						},
						{
							binding: "NEW",
							database_id: "original-stale-id",
							migrations_dir: "migrations",
						},
					],
				},
				"./wrangler.jsonc"
			);
			writeRedirectedWranglerConfig(
				{
					main: "../../index.js",
					d1_databases: [
						{ binding: "NEW", migrations_dir: "../../migrations" },
						{
							binding: "EXISTING",
							database_id: "generated-id",
							migrations_dir: "../../other-migrations",
						},
					],
				},
				"./dist/my-app/wrangler.json"
			);
			mockGetSettings();
			msw.use(
				http.get("*/accounts/:accountId/d1/database", () =>
					HttpResponse.json(createFetchResult([]))
				)
			);
			mockCreateD1Database(expect, {
				assertName: "test-name-new",
				resultId: "new-d1-id",
			});
			mockUploadWorkerRequest({
				expectedBindings: [
					{ name: "NEW", type: "d1", database_id: "new-d1-id" },
					{ name: "EXISTING", type: "d1", database_id: "generated-id" },
				],
			});

			await runWrangler("deploy");

			expect(
				readWranglerConfig("./dist/my-app/wrangler.json").d1_databases
			).toEqual([
				{
					binding: "NEW",
					database_id: "new-d1-id",
					migrations_dir: "../../migrations",
				},
				{
					binding: "EXISTING",
					database_id: "generated-id",
					migrations_dir: "../../other-migrations",
				},
			]);
			expect(readWranglerConfig("./wrangler.jsonc")).toEqual({
				compatibility_date: "2022-01-12",
				name: "test-name",
				main: "index.js",
				d1_databases: [
					{
						binding: "EXISTING",
						database_id: "original-id",
						migrations_dir: "other-migrations",
					},
					{
						binding: "NEW",
						database_id: "new-d1-id",
						migrations_dir: "migrations",
					},
				],
			});

			rmSync(".wrangler/deploy/config.json");
		});

		it("writes provisioned IDs to the original named environment", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				d1_databases: [
					{
						binding: "DEFAULT_D1",
						migrations_dir: "default-migrations",
					},
				],
				env: {
					production: {
						d1_databases: [
							{
								binding: "D1",
								migrations_dir: "migrations",
							},
						],
					},
				},
			});
			writeRedirectedWranglerConfig({
				name: "test-name-production",
				main: "../index.js",
				userConfigPath: "./wrangler.toml",
				topLevelName: "test-name",
				targetEnvironment: "production",
				definedEnvironments: ["production"],
				d1_databases: [
					{
						binding: "D1",
						migrations_dir: "../../migrations",
					},
				],
			});
			mockGetSettings();
			msw.use(
				http.get("*/accounts/:accountId/d1/database", () =>
					HttpResponse.json(createFetchResult([]))
				)
			);
			mockCreateD1Database(expect, {
				assertName: "test-name-production-d1",
				resultId: "new-d1-id",
			});
			mockUploadWorkerRequest({
				expectedScriptName: "test-name-production",
				expectedBindings: [
					{
						name: "D1",
						type: "d1",
						database_id: "new-d1-id",
					},
				],
			});

			await runWrangler("deploy");

			expect(readWranglerConfig()).toEqual({
				compatibility_date: "2022-01-12",
				name: "test-name",
				main: "index.js",
				d1_databases: [
					{
						binding: "DEFAULT_D1",
						migrations_dir: "default-migrations",
					},
				],
				env: {
					production: {
						d1_databases: [
							{
								binding: "D1",
								database_id: "new-d1-id",
								migrations_dir: "migrations",
							},
						],
					},
				},
			});

			rmSync(".wrangler/deploy/config.json");
		});

		it("writes provisioned IDs to the root config when no environment section exists", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				d1_databases: [{ binding: "D1", migrations_dir: "migrations" }],
			});
			writeRedirectedWranglerConfig({
				name: "test-name-legacy",
				main: "../index.js",
				userConfigPath: "./wrangler.toml",
				topLevelName: "test-name",
				targetEnvironment: "legacy",
				definedEnvironments: [],
				d1_databases: [{ binding: "D1", migrations_dir: "../../migrations" }],
			});
			mockGetSettings();
			mockSubDomainRequest("test-sub-domain", true, false);
			mockServiceScriptData({});
			msw.use(
				http.get("*/accounts/:accountId/d1/database", () =>
					HttpResponse.json(createFetchResult([]))
				)
			);
			mockCreateD1Database(expect, {
				assertName: "test-name-legacy-d1",
				resultId: "new-d1-id",
			});
			mockUploadWorkerRequest({
				expectedScriptName: "test-name-legacy",
				useOldUploadApi: true,
			});

			await runWrangler("deploy");

			expect(readWranglerConfig().d1_databases).toEqual([
				{
					binding: "D1",
					database_id: "new-d1-id",
					migrations_dir: "migrations",
				},
			]);

			rmSync(".wrangler/deploy/config.json");
		});

		it.for([undefined, ""])(
			"writes a D1 ID resolved by name when another binding is provisioned (database_id: %s)",
			async (databaseId, { expect }) => {
				writeWranglerConfig({
					main: "index.js",
					kv_namespaces: [{ binding: "KV" }],
					d1_databases: [
						{
							binding: "D1",
							database_name: "existing-db-name",
							database_id: "stale-d1-id",
							migrations_dir: "migrations",
						},
					],
				});
				writeRedirectedWranglerConfig({
					main: "../index.js",
					kv_namespaces: [{ binding: "KV" }],
					d1_databases: [
						{
							binding: "D1",
							database_name: "existing-db-name",
							database_id: databaseId,
							migrations_dir: "../migrations",
						},
					],
				});
				mockGetSettings();
				mockGetD1Database(expect, "existing-db-name", {
					name: "existing-db-name",
					uuid: "existing-d1-id",
				});
				mockListKVNamespacesRequest(expect);
				mockCreateKVNamespace(expect, { resultId: "new-kv-id" });
				mockUploadWorkerRequest({
					expectedBindings: [
						{ name: "KV", type: "kv_namespace", namespace_id: "new-kv-id" },
						{ name: "D1", type: "d1", database_id: "existing-d1-id" },
					],
				});

				await runWrangler("deploy");

				expect(readWranglerConfig().d1_databases).toEqual([
					{
						binding: "D1",
						database_name: "existing-db-name",
						database_id: "existing-d1-id",
						migrations_dir: "migrations",
					},
				]);
				expect(readWranglerConfig().kv_namespaces).toEqual([
					{ binding: "KV", id: "new-kv-id" },
				]);
				expect(readWranglerConfig("./dist/wrangler.json").d1_databases).toEqual(
					[
						{
							binding: "D1",
							database_name: "existing-db-name",
							database_id: "existing-d1-id",
							migrations_dir: "../migrations",
						},
					]
				);
			}
		);

		it("can inject additional bindings in redirected config that aren't written back to disk", async ({
			expect,
		}) => {
			writeRedirectedWranglerConfig({
				main: "../index.js",
				compatibility_flags: ["nodejs_compat"],
				kv_namespaces: [{ binding: "KV" }, { binding: "PLATFORM_KV" }],
				r2_buckets: [{ binding: "R2" }],
				d1_databases: [{ binding: "D1" }],
			});
			mockGetSettings();
			mockListKVNamespacesRequest(expect, {
				title: "test-kv",
				id: "existing-kv-id",
			});
			msw.use(
				http.get("*/accounts/:accountId/d1/database", async () => {
					return HttpResponse.json(
						createFetchResult([
							{
								name: "db-name",
								uuid: "existing-d1-id",
							},
						])
					);
				}),
				http.get("*/accounts/:accountId/r2/buckets", async () => {
					return HttpResponse.json(
						createFetchResult({
							buckets: [
								{
									name: "existing-bucket-name",
								},
							],
						})
					);
				})
			);
			mockCreateKVNamespace(expect, {
				assertTitle: "test-name-platform-kv",
				resultId: "test-name-platform-kv-id",
			});

			mockCreateKVNamespace(expect, {
				assertTitle: "test-name-kv",
				resultId: "test-name-kv-id",
			});

			mockCreateD1Database(expect, {
				assertName: "test-name-d1",
				resultId: "test-name-d1-id",
			});

			mockCreateR2Bucket(expect, {
				assertBucketName: "test-name-r2",
			});

			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "KV",
						type: "kv_namespace",
						namespace_id: "test-name-kv-id",
					},
					{
						name: "PLATFORM_KV",
						type: "kv_namespace",
						namespace_id: "test-name-platform-kv-id",
					},
					{
						name: "R2",
						type: "r2_bucket",
						bucket_name: "test-name-r2",
					},
					{
						name: "D1",
						type: "d1",
						database_id: "test-name-d1-id",
					},
				],
			});

			await runWrangler("deploy");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB

				The following bindings need to be provisioned:
				Binding                 Resource
				env.KV                  KV Namespace
				env.PLATFORM_KV         KV Namespace
				env.D1                  D1 Database
				env.R2                  R2 Bucket


				Provisioning KV (KV Namespace)...
				🌀 Creating new KV Namespace "test-name-kv"...
				✨ KV provisioned 🎉

				Provisioning PLATFORM_KV (KV Namespace)...
				🌀 Creating new KV Namespace "test-name-platform-kv"...
				✨ PLATFORM_KV provisioned 🎉

				Provisioning D1 (D1 Database)...
				🌀 Creating new D1 Database "test-name-d1"...
				✨ D1 provisioned 🎉

				Provisioning R2 (R2 Bucket)...
				🌀 Creating new R2 Bucket "test-name-r2"...
				✨ R2 provisioned 🎉

				Your Worker was deployed with provisioned resources. We've written the IDs of these resources to your config file, which you can choose to save or discard. Either way future deploys will continue to work.
				🎉 Resources provisioned, continuing with deployment...

				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                                         Resource
				env.KV (test-name-kv-id)                        KV Namespace
				env.PLATFORM_KV (test-name-platform-kv-id)      KV Namespace
				env.D1 (test-name-d1-id)                        D1 Database
				env.R2 (test-name-r2)                           R2 Bucket

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);

			// IDs should be written back to the user config file, except the injected PLATFORM_KV one
			expect(await readFile("wrangler.toml", "utf-8")).toMatchInlineSnapshot(`
				"compatibility_date = "2022-01-12"
				name = "test-name"
				main = "index.js"

				[[kv_namespaces]]
				binding = "KV"
				id = "test-name-kv-id"

				[[r2_buckets]]
				binding = "R2"
				bucket_name = "test-name-r2"

				[[d1_databases]]
				binding = "D1"
				database_id = "test-name-d1-id"
				"
			`);

			rmSync(".wrangler/deploy/config.json");
		});

		it("does not write an injected binding with a cross-type name collision back to redirected config", async ({
			expect,
		}) => {
			writeRedirectedWranglerConfig({
				main: "../index.js",
				kv_namespaces: [],
				r2_buckets: [{ binding: "R2" }],
				d1_databases: [{ binding: "D1" }],
				queues: { producers: [{ binding: "KV" }] },
			});
			mockGetSettings({
				result: {
					bindings: [
						{ type: "r2_bucket", name: "R2", bucket_name: "r2-name" },
						{ type: "d1", name: "D1", id: "d1-id" },
					],
				},
			});
			msw.use(
				http.get("*/accounts/:accountId/queues", () =>
					HttpResponse.json(createFetchResult([]))
				),
				http.post("*/accounts/:accountId/queues", () =>
					HttpResponse.json(
						createFetchResult({
							queue_id: "queue-id",
							queue_name: "test-name-kv",
						})
					)
				)
			);
			mockUploadWorkerRequest({
				expectedBindings: [
					{ name: "KV", type: "queue", queue_name: "test-name-kv" },
					{ name: "R2", type: "inherit" },
					{ name: "D1", type: "inherit" },
				],
			});

			await runWrangler("deploy");

			const userConfig = await readFile("wrangler.toml", "utf-8");
			expect(userConfig).not.toContain("[queues]");
			expect(userConfig).not.toContain('binding = "KV"\nqueue');
			rmSync(".wrangler/deploy/config.json");
		});

		it("can prefill d1 database name from config file if provided", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				d1_databases: [{ binding: "D1", database_name: "prefilled-d1-name" }],
			});
			mockGetSettings();
			msw.use(
				http.get("*/accounts/:accountId/d1/database", async () => {
					return HttpResponse.json(
						createFetchResult([
							{
								name: "db-name",
								uuid: "existing-d1-id",
							},
						])
					);
				})
			);
			mockGetD1Database(expect, "prefilled-d1-name", {}, true);

			// no name prompt
			mockCreateD1Database(expect, {
				assertName: "prefilled-d1-name",
				resultId: "new-d1-id",
			});

			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "D1",
						type: "d1",
						database_id: "new-d1-id",
					},
				],
			});

			await runWrangler("deploy --x-auto-create=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB

				The following bindings need to be provisioned:
				Binding        Resource
				env.D1         D1 Database


				Provisioning D1 (D1 Database)...
				Resource name found in config: prefilled-d1-name
				🌀 Creating new D1 Database "prefilled-d1-name"...
				✨ D1 provisioned 🎉

				Your Worker was deployed with provisioned resources. We've written the IDs of these resources to your config file, which you can choose to save or discard. Either way future deploys will continue to work.
				🎉 Resources provisioned, continuing with deployment...

				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                         Resource
				env.D1 (prefilled-d1-name)      D1 Database

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("creates an auto-provisioned D1 database in the configured jurisdiction", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				d1_databases: [{ binding: "D1", jurisdiction: "eu" }],
			});
			mockGetSettings();
			msw.use(
				http.get("*/accounts/:accountId/d1/database", () =>
					HttpResponse.json(createFetchResult([]))
				)
			);
			mockCreateD1Database(expect, {
				assertName: "test-name-d1",
				assertJurisdiction: "eu",
				resultId: "new-d1-id",
			});
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "D1",
						type: "d1",
						database_id: "new-d1-id",
					},
				],
			});

			await runWrangler("deploy");

			expect(std.out).toContain('Creating new D1 Database "test-name-d1"');
			expect(std.err).toBe("");
		});

		it("can inherit a D1 binding when the jurisdiction matches", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				d1_databases: [{ binding: "D1", jurisdiction: "eu" }],
			});
			mockGetSettings({
				result: {
					bindings: [
						{
							type: "d1",
							name: "D1",
							id: "d1-id",
						},
					],
				},
			});
			mockGetD1Database(expect, "d1-id", { jurisdiction: "eu" });
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "D1",
						type: "inherit",
					},
				],
			});

			await runWrangler("deploy --x-auto-create=false");

			expect(std.out).toContain("env.D1 (inherited)");
			expect(std.err).toBe("");
		});

		it("throws when an inherited D1 database has a different jurisdiction", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				d1_databases: [{ binding: "D1", jurisdiction: "eu" }],
			});
			mockGetSettings({
				result: {
					bindings: [
						{
							type: "d1",
							name: "D1",
							id: "old-d1-id",
						},
					],
				},
			});
			mockGetD1Database(expect, "old-d1-id", {
				name: "test-name-d1",
				uuid: "old-d1-id",
				jurisdiction: "us",
			});

			await expect(runWrangler("deploy")).rejects.toThrow(
				'D1 database "test-name-d1" (old-d1-id) is in jurisdiction "us", but the "D1" binding specifies jurisdiction "eu".'
			);
		});

		it("can inherit d1 binding when the database name is provided", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				d1_databases: [{ binding: "D1", database_name: "prefilled-d1-name" }],
			});
			mockGetSettings({
				result: {
					bindings: [
						{
							type: "d1",
							name: "D1",
							id: "d1-id",
						},
					],
				},
			});
			mockGetD1Database(expect, "d1-id", { name: "prefilled-d1-name" });
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "D1",
						type: "inherit",
					},
				],
			});

			await runWrangler("deploy --x-auto-create=false");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                 Resource
				env.D1 (inherited)      D1 Database

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
		});

		it("will not inherit d1 binding when the database name is provided but has changed", async ({
			expect,
		}) => {
			// first deploy used old-d1-name/old-d1-id
			// now we provide a different database_name that doesn't match
			writeWranglerConfig({
				main: "index.js",
				d1_databases: [{ binding: "D1", database_name: "new-d1-name" }],
			});
			mockGetSettings({
				result: {
					bindings: [
						{
							type: "d1",
							name: "D1",
							id: "old-d1-id",
						},
					],
				},
			});
			msw.use(
				http.get("*/accounts/:accountId/d1/database", async () => {
					return HttpResponse.json(
						createFetchResult([
							{
								name: "old-d1-name",
								uuid: "old-d1-id",
							},
						])
					);
				})
			);
			mockGetD1Database(expect, "new-d1-name", {}, true);

			mockGetD1Database(expect, "old-d1-id", { name: "old-d1-name" });

			// no name prompt
			mockCreateD1Database(expect, {
				assertName: "new-d1-name",
				resultId: "new-d1-id",
			});

			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "D1",
						type: "d1",
						database_id: "new-d1-id",
					},
				],
			});

			await runWrangler("deploy --x-auto-create=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB

				The following bindings need to be provisioned:
				Binding        Resource
				env.D1         D1 Database


				Provisioning D1 (D1 Database)...
				Resource name found in config: new-d1-name
				🌀 Creating new D1 Database "new-d1-name"...
				✨ D1 provisioned 🎉

				Your Worker was deployed with provisioned resources. We've written the IDs of these resources to your config file, which you can choose to save or discard. Either way future deploys will continue to work.
				🎉 Resources provisioned, continuing with deployment...

				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                   Resource
				env.D1 (new-d1-name)      D1 Database

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("can prefill r2 bucket name from config file if provided", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				r2_buckets: [
					{
						binding: "BUCKET",
						bucket_name: "prefilled-r2-name",
						// note it will also respect jurisdiction if provided, but wont prompt for it
						jurisdiction: "eu",
					},
				],
			});
			mockGetSettings();
			msw.use(
				http.get("*/accounts/:accountId/r2/buckets", async () => {
					return HttpResponse.json(
						createFetchResult({
							buckets: [
								{
									name: "existing-bucket-name",
								},
							],
						})
					);
				})
			);
			mockGetR2Bucket(expect, "prefilled-r2-name", true);
			// no name prompt
			mockCreateR2Bucket(expect, {
				assertBucketName: "prefilled-r2-name",
				assertJurisdiction: "eu",
			});

			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "BUCKET",
						type: "r2_bucket",
						bucket_name: "prefilled-r2-name",
						jurisdiction: "eu",
					},
				],
			});

			await runWrangler("deploy --x-auto-create=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB

				The following bindings need to be provisioned:
				Binding            Resource
				env.BUCKET         R2 Bucket


				Provisioning BUCKET (R2 Bucket)...
				Resource name found in config: prefilled-r2-name
				🌀 Creating new R2 Bucket "prefilled-r2-name"...
				✨ BUCKET provisioned 🎉

				Your Worker was deployed with provisioned resources. We've written the IDs of these resources to your config file, which you can choose to save or discard. Either way future deploys will continue to work.
				🎉 Resources provisioned, continuing with deployment...

				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                                  Resource
				env.BUCKET (prefilled-r2-name (eu))      R2 Bucket

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("won't prompt to provision if an r2 bucket name belongs to an existing bucket", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				r2_buckets: [
					{
						binding: "BUCKET",
						bucket_name: "existing-bucket-name",
						jurisdiction: "eu",
					},
				],
			});
			mockGetSettings();
			msw.use(
				http.get("*/accounts/:accountId/r2/buckets", async () => {
					return HttpResponse.json(
						createFetchResult({
							buckets: [
								{
									name: "existing-bucket-name",
								},
							],
						})
					);
				})
			);
			mockGetR2Bucket(expect, "existing-bucket-name", false);
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "BUCKET",
						type: "r2_bucket",
						bucket_name: "existing-bucket-name",
						jurisdiction: "eu",
					},
				],
			});

			await runWrangler("deploy --x-auto-create=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                                     Resource
				env.BUCKET (existing-bucket-name (eu))      R2 Bucket

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("won't prompt to provision if a D1 database name belongs to an existing database", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				d1_databases: [
					{
						binding: "DB_NAME",
						database_name: "existing-db-name",
					},
				],
			});
			mockGetSettings();

			mockGetD1Database(expect, "existing-db-name", {
				name: "existing-db-name",
				uuid: "existing-d1-id",
			});

			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "DB_NAME",
						type: "d1",
						database_id: "existing-d1-id",
					},
				],
			});

			await runWrangler("deploy");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB
				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                             Resource
				env.DB_NAME (existing-db-name)      D1 Database

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("throws when a named D1 database has a different jurisdiction", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				d1_databases: [
					{
						binding: "DB_NAME",
						database_name: "existing-db-name",
						jurisdiction: "eu",
					},
				],
			});
			mockGetSettings();
			mockGetD1Database(expect, "existing-db-name", {
				name: "existing-db-name",
				uuid: "existing-d1-id",
				jurisdiction: "us",
			});

			await expect(runWrangler("deploy")).rejects.toThrow(
				'D1 database "existing-db-name" (existing-d1-id) is in jurisdiction "us", but the "DB_NAME" binding specifies jurisdiction "eu".'
			);
		});

		// because buckets with the same name can exist in different jurisdictions
		it("will provision if the jurisdiction changes", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				r2_buckets: [
					{
						binding: "BUCKET",
						bucket_name: "existing-bucket-name",
						jurisdiction: "eu",
					},
				],
			});
			mockGetSettings({
				result: {
					bindings: [
						{
							type: "r2_bucket",
							name: "BUCKET",
							bucket_name: "existing-bucket-name",
							jurisdiction: "fedramp",
						},
					],
				},
			});
			// list r2 buckets
			msw.use(
				http.get("*/accounts/:accountId/r2/buckets", async () => {
					return HttpResponse.json(
						createFetchResult({
							buckets: [
								{
									name: "existing-bucket-name",
								},
							],
						})
					);
				})
			);
			// since the jurisdiction doesn't match, it should return not found
			mockGetR2Bucket(expect, "existing-bucket-name", true);
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "BUCKET",
						type: "r2_bucket",
						bucket_name: "existing-bucket-name",
						jurisdiction: "eu",
					},
				],
			});
			mockCreateR2Bucket(expect, {
				assertJurisdiction: "eu",
				assertBucketName: "existing-bucket-name",
			});

			await runWrangler("deploy");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Total Upload: xx KiB / gzip: xx KiB

				The following bindings need to be provisioned:
				Binding            Resource
				env.BUCKET         R2 Bucket


				Provisioning BUCKET (R2 Bucket)...
				Resource name found in config: existing-bucket-name
				🌀 Creating new R2 Bucket "existing-bucket-name"...
				✨ BUCKET provisioned 🎉

				Your Worker was deployed with provisioned resources. We've written the IDs of these resources to your config file, which you can choose to save or discard. Either way future deploys will continue to work.
				🎉 Resources provisioned, continuing with deployment...

				Worker Startup Time: 100 ms
				Your Worker has access to the following bindings:
				Binding                                     Resource
				env.BUCKET (existing-bucket-name (eu))      R2 Bucket

				Uploaded test-name (TIMINGS)
				Deployed test-name triggers (TIMINGS)
				  https://test-name.test-sub-domain.workers.dev
				Current Version ID: Galaxy-Class"
			`);
			expect(std.err).toMatchInlineSnapshot(`""`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});
	});

	describe("provisions ai_search_namespace bindings", () => {
		it("should create an AI Search namespace if it does not exist", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				ai_search_namespaces: [
					{ binding: "AI_SEARCH", namespace: "my-ai-search-namespace" },
				],
			});
			mockGetSettings();
			mockGetAISearchNamespace(expect, "my-ai-search-namespace", true);
			mockCreateAISearchNamespace(expect, "my-ai-search-namespace");
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "AI_SEARCH",
						type: "ai_search_namespace",
						namespace: "my-ai-search-namespace",
					},
				],
			});

			await runWrangler("deploy");

			expect(std.out).toContain("env.AI_SEARCH");
			expect(std.err).toBe("");
		});
	});

	describe("provisions agent_memory bindings", () => {
		beforeEach(() => {
			writeWranglerConfig({
				main: "index.js",
				agent_memory: [{ binding: "MEMORY", namespace: "my-agent-namespace" }],
			});
		});

		it("should inherit agent_memory binding if found in the deployed settings", async ({
			expect,
		}) => {
			mockGetSettings({
				result: {
					bindings: [
						{
							type: "agent_memory",
							name: "MEMORY",
							namespace: "my-agent-namespace",
						},
					],
				},
			});
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "MEMORY",
						type: "inherit",
					},
				],
			});

			await runWrangler("deploy");
			expect(std.out).toContain("env.MEMORY (inherited)");
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should connect to existing agent_memory namespace if it already exists", async ({
			expect,
		}) => {
			mockGetSettings();
			mockGetAgentMemoryNamespace(expect, "my-agent-namespace", false);
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "MEMORY",
						type: "agent_memory",
						namespace: "my-agent-namespace",
					},
				],
			});

			await runWrangler("deploy");
			expect(std.out).toContain("env.MEMORY");
			expect(std.err).toMatchInlineSnapshot(`""`);
		});

		it("should create agent_memory namespace if it does not exist", async ({
			expect,
		}) => {
			mockGetSettings();
			mockGetAgentMemoryNamespace(expect, "my-agent-namespace", true);
			mockCreateAgentMemoryNamespace(expect, {
				assertName: "my-agent-namespace",
			});
			mockUploadWorkerRequest({
				expectedBindings: [
					{
						name: "MEMORY",
						type: "agent_memory",
						namespace: "my-agent-namespace",
					},
				],
			});

			await runWrangler("deploy");
			expect(std.out).toContain("env.MEMORY");
			expect(std.err).toMatchInlineSnapshot(`""`);
		});
	});
});

function mockCreateD1Database(
	expect: ExpectStatic,
	options: {
		resultId?: string;
		assertName?: string;
		assertJurisdiction?: string;
	} = {}
) {
	msw.use(
		http.post(
			"*/accounts/:accountId/d1/database",
			async ({ request }) => {
				if (options.assertName || options.assertJurisdiction) {
					const requestBody = await request.json();
					expect(requestBody).toEqual({
						name: options.assertName,
						...(options.assertJurisdiction && {
							jurisdiction: options.assertJurisdiction,
						}),
					});
				}

				return HttpResponse.json(
					createFetchResult({ uuid: options.resultId ?? "some-d1-id" })
				);
			},
			{ once: true }
		)
	);
}

function mockCreateR2Bucket(
	expect: ExpectStatic,
	options: {
		assertBucketName?: string;
		assertJurisdiction?: string;
	} = {}
) {
	msw.use(
		http.post(
			"*/accounts/:accountId/r2/buckets",
			async ({ request }) => {
				if (options.assertBucketName) {
					const requestBody = await request.json();
					expect(requestBody).toMatchObject({ name: options.assertBucketName });
				}
				if (options.assertJurisdiction) {
					expect(request.headers.get("cf-r2-jurisdiction")).toEqual(
						options.assertJurisdiction
					);
				}
				return HttpResponse.json(createFetchResult({}));
			},
			{ once: true }
		)
	);
}

function mockGetR2Bucket(
	expect: ExpectStatic,
	bucketName: string,
	missing: boolean = false
) {
	msw.use(
		http.get(
			"*/accounts/:accountId/r2/buckets/:bucketName",
			async ({ params }) => {
				const { bucketName: bucketParam } = params;
				expect(bucketParam).toEqual(bucketName);
				if (missing) {
					return HttpResponse.json(
						createFetchResult(null, false, [
							{ code: 10006, message: "bucket not found" },
						])
					);
				}
				return HttpResponse.json(createFetchResult({}));
			},
			{ once: true }
		)
	);
}

function mockGetD1Database(
	expect: ExpectStatic,
	databaseIdOrName: string,
	databaseInfo: Partial<DatabaseInfo>,
	missing: boolean = false
) {
	msw.use(
		http.get(
			`*/accounts/:accountId/d1/database/:database_id`,
			({ params }) => {
				expect(params.database_id).toEqual(databaseIdOrName);
				if (missing) {
					return HttpResponse.json(
						createFetchResult(null, false, [
							{ code: 7404, message: "database not found" },
						])
					);
				}
				return HttpResponse.json(createFetchResult(databaseInfo));
			},
			{ once: true }
		)
	);
}

function mockGetAgentMemoryNamespace(
	expect: ExpectStatic,
	namespaceName: string,
	missing: boolean = false
) {
	msw.use(
		http.get(
			"*/accounts/:accountId/agent-memory/namespaces/:namespaceName",
			async ({ params }) => {
				expect(params.namespaceName).toEqual(namespaceName);
				if (missing) {
					return HttpResponse.json(
						createFetchResult(null, false, [
							{ code: 10006, message: "namespace not found" },
						]),
						{ status: 404 }
					);
				}
				return HttpResponse.json(
					createFetchResult({
						id: "agent-memory-namespace-id",
						name: namespaceName,
					})
				);
			},
			{ once: true }
		)
	);
}

function mockGetAISearchNamespace(
	expect: ExpectStatic,
	namespaceName: string,
	missing: boolean = false
) {
	msw.use(
		http.get(
			"*/accounts/:accountId/ai-search/namespaces/:namespaceName",
			({ params }) => {
				expect(params.namespaceName).toEqual(namespaceName);
				if (missing) {
					return HttpResponse.json(
						createFetchResult(null, false, [
							{ code: 10006, message: "namespace not found" },
						]),
						{ status: 404 }
					);
				}
				return HttpResponse.json(createFetchResult({ name: namespaceName }));
			},
			{ once: true }
		)
	);
}

function mockCreateAISearchNamespace(
	expect: ExpectStatic,
	namespaceName: string
) {
	msw.use(
		http.post(
			"*/accounts/:accountId/ai-search/namespaces",
			async ({ request }) => {
				expect(await request.json()).toEqual({ name: namespaceName });
				return HttpResponse.json(createFetchResult({ name: namespaceName }));
			},
			{ once: true }
		)
	);
}

function mockCreateAgentMemoryNamespace(
	expect: ExpectStatic,
	options: { assertName?: string } = {}
) {
	msw.use(
		http.post(
			"*/accounts/:accountId/agent-memory/namespaces",
			async ({ request }) => {
				if (options.assertName) {
					const requestBody = await request.json();
					expect(requestBody).toEqual({ name: options.assertName });
				}
				return HttpResponse.json(
					createFetchResult({
						id: "new-agent-memory-namespace-id",
						name: options.assertName ?? "test-namespace",
					})
				);
			},
			{ once: true }
		)
	);
}

describe("getSettings", () => {
	mockAccountId();
	mockApiToken();

	it("should fetch settings from the dispatch namespace when one is given", async ({
		expect,
	}) => {
		msw.use(
			http.get(
				"*/accounts/:accountId/workers/dispatch/namespaces/:namespace/scripts/:scriptName/settings",
				({ params }) => {
					expect(params.namespace).toBe("my-namespace");
					expect(params.scriptName).toBe("test-name");
					return HttpResponse.json(
						createFetchResult({
							bindings: [
								{ type: "kv_namespace", name: "KV", namespace_id: "kv-id" },
							],
						})
					);
				}
			)
		);

		const settings = await getSettings(
			{},
			"some-account-id",
			"test-name",
			"my-namespace"
		);
		expect(settings.bindings).toEqual([
			{ type: "kv_namespace", name: "KV", namespace_id: "kv-id" },
		]);
	});
});
