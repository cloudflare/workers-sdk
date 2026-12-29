import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import dedent from "ts-dedent";
import { fetch } from "undici";
import { afterAll, assert, beforeAll, describe, it, vi } from "vitest";
import { CLOUDFLARE_ACCOUNT_ID } from "../helpers/account-id";
import {
	importMiniflare,
	importWrangler,
	WranglerE2ETestHelper,
} from "../helpers/e2e-wrangler-test";
import { generateResourceName } from "../helpers/generate-resource-name";
import type { RemoteProxySession, StartDevWorkerInput } from "../../src/api";
import type { RawConfig } from "@cloudflare/workers-utils/config";
import type {
	Awaitable,
	MiniflareOptions,
	Miniflare as MiniflareType,
	RemoteProxyConnectionString,
} from "miniflare";
import type { ExpectStatic } from "vitest";

const { startRemoteProxySession } = await importWrangler();
const { Miniflare } = await importMiniflare();

/**
 * Defines the configuration and expectations for a remote binding test case.
 */
interface TestCase {
	/** The name to display in test results */
	name: string;
	/** Whether to skip the test */
	skip?: boolean;
	/**
	 * The path to the Worker script that exercises the remote binding.
	 *
	 * This path is relative to the `workers` directory alongside this test file.
	 */
	scriptPath: string;
	/**
	 * Whether the resource can work without remote bindings opt-in
	 *
	 * When this is true this test case is also run without remote bindings configured.
	 */
	worksWithoutRemoteBindings?: boolean;
	/**
	 * We do a fetch against the Worker defined by `scriptPath` and then check the response matches all these expectations.
	 */
	getExpectFetchToMatch: (expect: ExpectStatic) => ExpectStatic[];
	/**
	 * Setup the test case by creating any necessary resources and returning the configuration
	 * for both the remote proxy session and Miniflare.
	 *
	 * @param helper - the e2e test helper that can be used to create resources, etc.
	 * @returns the test configuration for this test case
	 */
	setup: (helper: WranglerE2ETestHelper) => Awaitable<TestConfig>;
}

/**
 * The configuration for creating a remote proxy sessions and for creating a Miniflare instance for this test case.
 */
interface TestConfig {
	/**
	 * The bindings to install on the shared remote proxy session via
	 * `updateBindings` when this test case runs.
	 */
	remoteProxySessionConfig: {
		bindings: StartDevWorkerInput["bindings"];
	};
	/**
	 * The Miniflare config (mostly bindings) for this test case. This will be merged with all other test cases to create a single Miniflare instance for all tests.
	 * @param connection The URL to the remote proxy session
	 */
	miniflareConfig(
		connection: RemoteProxyConnectionString | undefined
	): MiniflareEnv;
}

type MiniflareWorkerConfig = MiniflareOptions["workers"][number]["config"];
type MiniflareManifest = NonNullable<MiniflareWorkerConfig["manifest"]>;
type MiniflareEnv = NonNullable<MiniflareWorkerConfig["env"]>;

function remote(connection: RemoteProxyConnectionString | undefined) {
	return connection !== undefined;
}

function createManifest(
	rootPath: string,
	modulePaths: string[]
): MiniflareManifest {
	const modules: MiniflareManifest["modules"] = {};
	for (const modulePath of modulePaths) {
		modules[modulePath] = {
			type: "esm",
			contents: readFileSync(path.resolve(rootPath, modulePath), "utf8"),
		};
	}
	return { mainModule: modulePaths[0], modules };
}

const testCases: TestCase[] = [
	{
		name: "AI",
		scriptPath: "ai.js",
		setup: () => ({
			remoteProxySessionConfig: {
				bindings: {
					AI: {
						type: "ai",
					},
				},
			},
			miniflareConfig: (connection) => ({
				AI: { type: "ai", dev: { remote: remote(connection) } },
			}),
		}),
		getExpectFetchToMatch: (expect) => [
			expect.stringMatching(/This is a response from Workers AI/),
		],
	},
	{
		name: "Browser",
		scriptPath: "browser.js",
		setup: () => ({
			remoteProxySessionConfig: {
				bindings: {
					BROWSER: {
						type: "browser",
					},
				},
			},
			miniflareConfig: (connection) => ({
				BROWSER: {
					type: "browser",
					dev: { remote: remote(connection) },
				},
			}),
		}),
		getExpectFetchToMatch: (expect) => [expect.stringMatching(/sessionId/)],
		worksWithoutRemoteBindings: true,
	},
	{
		name: "Service Binding",
		scriptPath: "service-binding.js",
		setup: async (helper) => {
			const targetWorkerName = generateResourceName();
			await helper.seed({
				"target-worker.js": dedent /* javascript */ `
					import { WorkerEntrypoint } from "cloudflare:workers"
					export default {
						fetch(request) {
							return new Response("Hello from target worker")
						}
					}
					export class CustomEntrypoint extends WorkerEntrypoint {
						fetch(request) {
							return new Response("Hello from target worker entrypoint")
						}
						add(a, b) {
							return a + b;
						}
					}
				`,
			});
			await helper.worker({
				entryPoint: "target-worker.js",
				workerName: targetWorkerName,
			});

			return {
				remoteProxySessionConfig: {
					bindings: {
						SERVICE: {
							type: "service",
							service: targetWorkerName,
						},
						SERVICE_WITH_ENTRYPOINT: {
							type: "service",
							entrypoint: "CustomEntrypoint",
							service: targetWorkerName,
						},
					},
				},

				miniflareConfig: (connection) => ({
					SERVICE: {
						type: "worker",
						worker: targetWorkerName,
						dev: { remote: remote(connection) },
					},
					SERVICE_WITH_ENTRYPOINT: {
						type: "worker",
						worker: targetWorkerName,
						exportName: "CustomEntrypoint",
						dev: { remote: remote(connection) },
					},
				}),
			};
		},
		getExpectFetchToMatch: (expect) => [
			expect.stringMatching(
				JSON.stringify({
					default: "Hello from target worker",
					entrypoint: "Hello from target worker entrypoint",
					rpc: 3,
				})
			),
		],
	},
	{
		name: "KV",
		scriptPath: "kv.js",
		setup: async (helper) => {
			const ns = await helper.kv(false);
			const seedCommand = `wrangler kv key put --remote --namespace-id=${ns} test-remote-bindings-key existing-value`;
			const retryDeadline = Date.now() + 60_000;
			let seedResult = await helper.run(seedCommand);
			for (const delay of [500, 1_000, 2_000, 4_000, 8_000, 16_000, 16_000]) {
				if (
					seedResult.status === 0 ||
					!seedResult.stderr.includes("[code: 10013]") ||
					Date.now() + delay >= retryDeadline
				) {
					break;
				}
				await setTimeout(delay);
				if (Date.now() >= retryDeadline) {
					break;
				}
				seedResult = await helper.run(seedCommand);
			}
			assert(
				seedResult.status === 0,
				`Failed to seed remote KV namespace ${ns} (exit status ${seedResult.status}):\n${seedResult.stderr}`
			);
			return {
				remoteProxySessionConfig: {
					bindings: {
						KV_BINDING: {
							type: "kv_namespace",
							id: ns,
						},
					},
				},
				miniflareConfig: (connection) => ({
					KV_BINDING: {
						type: "kv",
						id: ns,
						dev: { remote: remote(connection) },
					},
				}),
			};
		},
		getExpectFetchToMatch: (expect) => [
			expect.stringMatching("The pre-existing value is: existing-value"),
		],
	},
	{
		name: "R2",
		scriptPath: "r2.js",
		setup: async (helper) => {
			await helper.seed({ "test.txt": "existing-value" });
			const name = await helper.r2(false);
			helper.onTeardown(async () => {
				await helper.run(
					`wrangler r2 object delete --remote ${name}/test-remote-bindings-key`
				);
			});
			const { status, stderr } = await helper.run(
				`wrangler r2 object put --remote ${name}/test-remote-bindings-key --file test.txt`
			);
			assert(
				status === 0,
				`Failed to seed remote R2 bucket ${name} (exit status ${status}):\n${stderr}`
			);
			return {
				remoteProxySessionConfig: {
					bindings: {
						R2_BINDING: {
							type: "r2_bucket",
							bucket_name: name,
						},
					},
				},
				miniflareConfig: (connection) => ({
					R2_BINDING: {
						type: "r2",
						name,
						dev: { remote: remote(connection) },
					},
				}),
			};
		},
		getExpectFetchToMatch: (expect) => [
			expect.stringMatching("The pre-existing value is: existing-value"),
		],
	},
	{
		name: "D1",
		scriptPath: "d1.js",
		setup: async (helper) => {
			await helper.seed({
				"schema.sql": dedent`
					CREATE TABLE entries (key TEXT PRIMARY KEY, value TEXT);
					INSERT INTO entries (key, value) VALUES ('test-remote-bindings-key', 'existing-value');
				`,
			});
			const { id, name } = await helper.d1(false);
			const { status, stderr } = await helper.run(
				`wrangler d1 execute --remote ${name} --file schema.sql`
			);
			assert(
				status === 0,
				`Failed to seed remote D1 database ${name} (exit status ${status}):\n${stderr}`
			);
			return {
				remoteProxySessionConfig: {
					bindings: {
						DB: {
							type: "d1",
							database_id: id,
						},
					},
				},
				miniflareConfig: (connection) => ({
					DB: {
						type: "d1",
						id,
						dev: { remote: remote(connection) },
					},
				}),
			};
		},
		getExpectFetchToMatch: (expect) => [
			expect.stringMatching("existing-value"),
		],
	},
	{
		name: "Vectorize",
		scriptPath: "vectorize.js",
		setup: async (helper) => {
			const name = await helper.vectorize(
				32,
				"euclidean",
				"well-known-vectorize"
			);
			return {
				remoteProxySessionConfig: {
					bindings: {
						VECTORIZE_BINDING: {
							type: "vectorize",
							index_name: name,
						},
					},
				},
				miniflareConfig: (connection) => ({
					VECTORIZE_BINDING: {
						type: "vectorize",
						name,
						dev: { remote: remote(connection) },
					},
				}),
			};
		},
		getExpectFetchToMatch: (expect) => [
			expect.stringContaining(
				`[{"id":"a44706aa-a366-48bc-8cc1-3feffd87d548","namespace":null,"metadata":{"text":"Peter Piper picked a peck of pickled peppers"},"values":[0.2321,0.8121,0.6315,0.6151,0.4121,0.1512,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]}]`
			),
		],
	},
	{
		name: "Images",
		scriptPath: "images.js",
		setup: () => ({
			remoteProxySessionConfig: {
				bindings: {
					IMAGES: {
						type: "images",
					},
				},
			},
			miniflareConfig: (connection) => ({
				IMAGES: { type: "images", dev: { remote: remote(connection) } },
			}),
		}),
		getExpectFetchToMatch: (expect) => [expect.stringContaining(`image/avif`)],
	},
	{
		name: "Media",
		scriptPath: "media.js",
		setup: () => ({
			remoteProxySessionConfig: {
				bindings: {
					MEDIA: {
						type: "media",
					},
				},
			},
			miniflareConfig: (connection) => ({
				MEDIA: { type: "media", dev: { remote: remote(connection) } },
			}),
		}),
		getExpectFetchToMatch: (expect) => [expect.stringContaining(`image/jpeg`)],
	},
	{
		name: "Dispatch Namespace",
		scriptPath: "dispatch-namespace.js",
		setup: async (helper) => {
			const namespace = await helper.dispatchNamespace(false);

			const customerWorkerName = "remote-bindings-test-customer-worker";
			await helper.seed({
				"customer-worker.js": dedent /* javascript */ `
					import {WorkerEntrypoint} from "cloudflare:workers"
					export default class W extends WorkerEntrypoint {
						fetch(request) {
							return new Response("Hello from customer worker")
						}
						add(a, b) {
							return a + b;
						}
					}
				`,
			});
			// Deploy a customer's worker to the dispatch namespace
			// This doesn't need to be cleaned up, since it will be removed when the dispatch namespace is cleaned up.
			await helper.run(
				`wrangler deploy customer-worker.js --name ${customerWorkerName} --compatibility-date 2025-01-01 --dispatch-namespace ${namespace}`
			);
			return {
				remoteProxySessionConfig: {
					bindings: {
						DISPATCH: {
							type: "dispatch_namespace",
							namespace: namespace,
						},
					},
				},
				miniflareConfig: (connection) => ({
					DISPATCH: {
						type: "dispatch-namespace",
						namespace,
						dev: { remote: remote(connection) },
					},
				}),
			};
		},
		getExpectFetchToMatch: (expect) => [
			expect.stringMatching(
				JSON.stringify({
					worker: "Hello from customer worker",
					rpc: 3,
				})
			),
		],
	},
	{
		name: "AI Search Namespace",
		scriptPath: "ai-search-namespace.js",
		setup: async (helper) => {
			const bucketName = await helper.r2(false);
			return {
				remoteProxySessionConfig: {
					bindings: {
						AI_SEARCH_NS: {
							type: "ai_search_namespace",
							namespace: "default",
						},
						R2_BUCKET_NAME: {
							type: "plain_text",
							value: bucketName,
						},
					},
				},
				miniflareConfig: (connection) => ({
					AI_SEARCH_NS: {
						type: "ai-search-namespace",
						namespace: "default",
						dev: { remote: remote(connection) },
					},
					R2_BUCKET_NAME: { type: "text", value: bucketName },
				}),
			};
		},
		getExpectFetchToMatch: (expect) => [
			expect.stringContaining(`"created":true`),
			expect.stringContaining(`"deleted":true`),
		],
	},
	{
		name: "AI Search Instance",
		scriptPath: "ai-search-instance.js",
		setup: async (helper) => {
			const { instanceId, bucketName: _bucketName } =
				await helper.aiSearchInstance();
			return {
				remoteProxySessionConfig: {
					bindings: {
						AI_SEARCH_INST: {
							type: "ai_search",
							instance_name: instanceId,
						},
					},
				},
				miniflareConfig: (connection) => ({
					AI_SEARCH_INST: {
						type: "ai-search",
						name: instanceId,
						dev: { remote: remote(connection) },
					},
				}),
			};
		},
		getExpectFetchToMatch: (expect) => [expect.stringContaining(`"id"`)],
	},
	{
		name: "Agent Memory",
		scriptPath: "agent-memory.js",
		setup: async (helper) => {
			const namespace = generateResourceName("agent-memory", 8);
			await helper.run(`wrangler agent-memory namespace create ${namespace}`);

			return {
				remoteProxySessionConfig: {
					bindings: {
						MEMORY: {
							type: "agent_memory",
							namespace,
						},
					},
				},
				miniflareConfig: (connection) => ({
					MEMORY: {
						type: "agent-memory",
						namespace,
						dev: { remote: remote(connection) },
					},
				}),
			};
		},
		getExpectFetchToMatch: (expect) => [expect.stringContaining("profile")],
	},
	{
		name: "Pipelines",
		scriptPath: "pipelines.js",
		setup: () => ({
			remoteProxySessionConfig: {
				bindings: {
					PIPELINE: {
						type: "pipeline",
						pipeline: "preserve-e2e-pipelines",
					},
				},
			},
			miniflareConfig: (connection) => ({
				PIPELINE: {
					type: "pipeline",
					streamId: "preserve-e2e-pipelines",
					dev: { remote: remote(connection) },
				},
			}),
		}),
		getExpectFetchToMatch: (expect) => [
			expect.stringContaining(`Data sent to env.PIPELINE`),
		],
		worksWithoutRemoteBindings: true,
	},
	{
		name: "OTLP",
		scriptPath: "otlp.js",
		setup: () => ({
			remoteProxySessionConfig: {
				bindings: {
					OTLP: { type: "otlp" },
				},
			},
			miniflareConfig: (connection) => ({
				OTLP: { type: "otlp", dev: { remote: remote(connection) } },
			}),
		}),
		getExpectFetchToMatch: (expect) => [
			expect.stringMatching(/^OTLP ingest status: 2\d{2}$/),
		],
	},
	{
		name: "Email",
		scriptPath: "email.js",
		setup: () => ({
			remoteProxySessionConfig: {
				bindings: {
					EMAIL: {
						type: "send_email",
					},
				},
			},
			miniflareConfig: (connection) => ({
				EMAIL: { type: "send-email", dev: { remote: remote(connection) } },
			}),
		}),
		getExpectFetchToMatch: (expect) => [
			// This error message comes from the production binding, and so indicates that the binding has been called
			// successfully, which is all we care about. Full E2E testing of email sending would be _incredibly_ flaky
			expect.stringContaining(
				`email from example.com not allowed because domain is not owned by the same account`
			),
		],
	},
	{
		name: "VPC Network",
		scriptPath: "vpc-network.js",
		// Currently these tests start failing whenever the VPC worker is doing a deployment
		// Re-enable when EW-10563 is resolved
		skip: true,
		setup: async (helper) => {
			// Create a real Cloudflare tunnel for testing
			const tunnelId = await helper.tunnel();

			return {
				remoteProxySessionConfig: {
					bindings: {
						VPC_NETWORK_TUNNEL: {
							type: "vpc_network",
							tunnel_id: tunnelId,
						},
						VPC_NETWORK_MESH: {
							type: "vpc_network",
							network_id: "cf1:network",
						},
					} as unknown as StartDevWorkerInput["bindings"],
				},
				miniflareConfig: (connection) => ({
					VPC_NETWORK_TUNNEL: {
						type: "vpc-network",
						tunnelId,
						dev: { remote: remote(connection) },
					},
					VPC_NETWORK_MESH: {
						type: "vpc-network",
						networkId: "cf1:network",
						dev: { remote: remote(connection) },
					},
				}),
			};
		},
		getExpectFetchToMatch: (expect) => [
			// Both bindings are handled by an internal service which returns a ProxyError
			// when the connection fails. The response contains two errors (one per binding:
			// tunnel_id and network_id) proving both VPC network bindings were wired correctly.
			expect.stringMatching(/ProxyError.*ProxyError/),
		],
	},
	{
		name: "VPC Service",
		scriptPath: "vpc-service.js",
		// Currently this test starts failing whenever the VPC worker is doing a deployment
		// Re-enable when EW-10563 is resolved
		skip: true,
		setup: async (helper) => {
			const serviceName = generateResourceName();

			// Create a real Cloudflare tunnel for testing
			const tunnelId = await helper.tunnel();

			const output = await helper.run(
				`wrangler vpc service create ${serviceName} --type http --ipv4 10.0.0.1 --http-port 8080 --tunnel-id ${tunnelId}`
			);

			// Extract service_id from output
			const match = output.stdout.match(
				/Created VPC service:\s+(?<serviceId>[\w-]+)/
			);
			const serviceId = match?.groups?.serviceId;
			assert(
				serviceId,
				"Failed to extract service ID from VPC service creation output"
			);

			helper.onTeardown(async () => {
				await helper.run(`wrangler vpc service delete ${serviceId}`);
			});

			return {
				remoteProxySessionConfig: {
					bindings: {
						VPC_SERVICE: {
							type: "vpc_service",
							service_id: serviceId,
						},
					},
				},
				miniflareConfig: (connection) => ({
					VPC_SERVICE: {
						type: "vpc-service",
						id: serviceId,
						dev: { remote: remote(connection) },
					},
				}),
			};
		},
		getExpectFetchToMatch: (expect) => [
			// The tunnel has no running cloudflared connector, so the internal service
			// returns a ProxyError — proving the VPC service binding was wired correctly
			expect.stringContaining("ProxyError"),
		],
	},
];

if (!CLOUDFLARE_ACCOUNT_ID) {
	describe.skip(
		"Skipping remote bindings E2E tests because CLOUDFLARE_ACCOUNT_ID is not set"
	);
} else {
	describe("Remote bindings (remote proxy session enabled)", () => {
		let helper: WranglerE2ETestHelper;
		let mf: MiniflareType;
		let remoteProxySession: RemoteProxySession;
		const testConfigByTestCase = new Map<TestCase, TestConfig>();
		const onTeardown = useTeardown({ timeout: testCases.length * 15_000 });
		const activeTestCases = testCases.filter((testCase) => !testCase.skip);

		beforeAll(async () => {
			helper = new WranglerE2ETestHelper(onTeardown);
			await helper.seed(path.resolve(__dirname, "./workers"));
			for (const testCase of activeTestCases) {
				testConfigByTestCase.set(testCase, await testCase.setup(helper));
			}
			const testConfigs = [...testConfigByTestCase.values()];

			// Boot the proxy session with only the first test case's bindings.
			// Each `it` will then call `updateBindings` to swap in its own bindings.
			// This makes the boot smaller (and faster) and pinpoints any per-binding
			// issue to the test that owns that binding rather than the beforeAll hook.
			remoteProxySession = await startRemoteProxySession(
				testConfigs[0].remoteProxySessionConfig.bindings
			);

			// The proxy connection string is stable across `updateBindings` calls,
			// so we can build the Miniflare instance once with all bindings merged.
			// Each test script only touches its own binding (selected via the
			// `x-test-module` header), so unused entries are dormant.
			const env = Object.assign(
				{},
				...testConfigs.map((config) =>
					config.miniflareConfig(remoteProxySession.remoteProxyConnectionString)
				)
			);
			const miniflareConfig: MiniflareOptions = {
				workers: [
					{
						config: {
							name: "",
							compatibilityDate: "2025-09-06",
							manifest: createManifest(helper.tmpPath, [
								"index.js",
								...activeTestCases.map((testCase) => testCase.scriptPath),
							]),
							env,
						},
						dev: {
							remoteProxyConnectionString:
								remoteProxySession.remoteProxyConnectionString,
						},
					},
				],
			};
			mf = new Miniflare(miniflareConfig);
		}, activeTestCases.length * 15_000);

		for (const testCase of activeTestCases) {
			it(
				"should work for " + testCase.name,
				async ({ expect }) => {
					const testConfig = testConfigByTestCase.get(testCase);
					assert(testConfig, `Missing test config for ${testCase.name}`);
					await remoteProxySession.updateBindings(
						testConfig.remoteProxySessionConfig.bindings
					);
					const resp = await mf.dispatchFetch("http://example.com/", {
						headers: { "x-test-module": testCase.scriptPath },
					});
					const respText = await resp.text();
					testCase.getExpectFetchToMatch(expect).forEach((match) => {
						expect(respText).toEqual(match);
					});
				},
				45_000
			);
		}

		it("queries remote Hyperdrive before and after a Miniflare reload", async ({
			expect,
		}) => {
			const { id } = await helper.hyperdrive(false, "mysql");
			const session = await startRemoteProxySession({
				HYPERDRIVE_BINDING: { type: "hyperdrive", id },
			});
			try {
				await helper.seed({
					"hyperdrive-query.jsonc": JSON.stringify({
						name: "hyperdrive-query",
						compatibility_date: "2026-09-01",
						compatibility_flags: ["nodejs_compat"],
						alias: { "mysql2/promise": require.resolve("mysql2/promise") },
					}),
				});
				await helper.run(
					"wrangler deploy hyperdrive-query.js --config hyperdrive-query.jsonc --dry-run --outdir hyperdrive-query-output"
				);
				const queryOptions: MiniflareOptions = {
					workers: [
						{
							config: {
								name: "hyperdrive-query",
								compatibilityDate: "2026-09-01",
								compatibilityFlags: ["nodejs_compat"],
								manifest: createManifest(helper.tmpPath, [
									"hyperdrive-query-output/hyperdrive-query.js",
								]),
								env: {
									HYPERDRIVE_BINDING: {
										type: "hyperdrive",
										id,
										dev: { remote: true },
									},
								},
							},
							dev: {
								remoteProxyConnectionString:
									session.remoteProxyConnectionString,
							},
						},
					],
				};
				const queryMf = new Miniflare(queryOptions);
				try {
					for (const reload of [false, true]) {
						if (reload) {
							await queryMf.setOptions(queryOptions);
						}
						const response = await queryMf.dispatchFetch("http://localhost/");
						expect(response.status).toBe(200);
						expect(await response.json()).toEqual([
							{ remote_hyperdrive_probe: 1 },
						]);
					}
				} finally {
					await queryMf.dispose();
				}
			} finally {
				await session.dispose();
			}
		});
	});

	// Separate describe block for Analytics Engine because `writeDataPoint()`
	// returns nothing, so the only way to check the write reached the real
	// dataset is to query it back through the SQL API.
	describe("Remote bindings (Analytics Engine)", () => {
		it("writes data points to the remote dataset", async ({ expect }) => {
			const apiToken = process.env.CLOUDFLARE_API_TOKEN;
			assert(apiToken, "CLOUDFLARE_API_TOKEN environment variable is required");

			const helper = new WranglerE2ETestHelper();
			await helper.seed(path.resolve(__dirname, "./workers"));

			// Datasets are created on first write and can't be deleted, so reuse one
			// and tell runs apart with a unique marker.
			const dataset = "wrangler_e2e_remote_bindings";
			const marker = randomUUID();

			const remoteProxySession = await startRemoteProxySession({
				ANALYTICS_ENGINE: { type: "analytics_engine", dataset },
			});
			const mf = new Miniflare({
				workers: [
					{
						config: {
							name: "",
							compatibilityDate: "2025-09-06",
							manifest: createManifest(helper.tmpPath, ["analytics-engine.js"]),
							env: {
								ANALYTICS_ENGINE: {
									type: "analytics-engine-dataset",
									name: dataset,
									dev: { remote: true },
								},
							},
						},
						dev: {
							remoteProxyConnectionString:
								remoteProxySession.remoteProxyConnectionString,
						},
					},
				],
			});

			try {
				const resp = await mf.dispatchFetch(
					`http://example.com/?marker=${marker}`
				);
				expect(await resp.text()).toBe(
					"Data point written to env.ANALYTICS_ENGINE"
				);

				// Data points take a little while to become queryable. The SQL API
				// returns raw query results rather than the usual v4 API envelope,
				// so this can't use Wrangler's `fetchResult()`.
				await vi.waitFor(
					async () => {
						const response = await fetch(
							`https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/analytics_engine/sql`,
							{
								method: "POST",
								headers: { Authorization: `Bearer ${apiToken}` },
								body: `SELECT count() AS count FROM ${dataset} WHERE timestamp > NOW() - INTERVAL '1' HOUR AND blob1 = '${marker}' FORMAT JSON`,
							}
						);
						const body = await response.text();
						expect(response.status, body).toBe(200);

						const result = JSON.parse(body) as {
							data: { count: string | number }[];
						};
						expect(Number(result.data[0]?.count)).toBe(1);
					},
					{ interval: 5_000, timeout: 120_000 }
				);
			} finally {
				await mf.dispose();
				await remoteProxySession.dispose();
			}
		}, 180_000);
	});

	// Separate describe block for mTLS because it needs a custom remote-binding
	// proxy worker pre-deployed with `mtls_certificates` configured. That can't
	// be done via runtime `bindings:` alone, so it can't share the standard
	// proxy worker the other test cases use.
	describe("Remote bindings (mtls)", () => {
		it("should work for mTLS bindings", async ({ expect }) => {
			const helper = new WranglerE2ETestHelper();
			await helper.seed(path.resolve(__dirname, "./workers"));

			const certificateId = await helper.cert();
			// Override the standard Wrangler remote proxy worker with one that has
			// the mTLS certificate configured at the wrangler-config level.
			const workerName = generateResourceName();
			const wranglerConfig: RawConfig = {
				name: workerName,
				main: "worker.js",
				mtls_certificates: [
					{
						certificate_id: certificateId,
						binding: "MTLS",
					},
				],
			};
			await helper.seed({
				"worker.js": dedent /* javascript */ `
					export default {
						fetch(request) { return new Response("Hello"); }
					}
				`,
				"pre-deployment-wrangler.json": JSON.stringify(wranglerConfig, null, 2),
			});
			// Deploy the custom remote proxy worker for this test
			await helper.worker({
				workerName,
				configPath: "pre-deployment-wrangler.json",
			});

			const remoteProxySession = await startRemoteProxySession(
				{
					MTLS: {
						type: "mtls_certificate",
						certificate_id: certificateId,
					},
				},
				{ workerName }
			);

			const mf = new Miniflare({
				workers: [
					{
						config: {
							name: "",
							compatibilityDate: "2025-09-06",
							manifest: createManifest(helper.tmpPath, ["mtls.js"]),
							env: {
								MTLS: {
									type: "mtls-certificate",
									id: certificateId,
									dev: { remote: true },
								},
							},
						},
						dev: {
							remoteProxyConnectionString:
								remoteProxySession.remoteProxyConnectionString,
						},
					},
				],
			});
			const resp = await mf.dispatchFetch("http://example.com/");
			const respText = await resp.text();
			// Check that TLS negotiation does work by checking that we get an SSL
			// certificate error rather than a "no certificate sent" error.
			expect(respText).toEqual(
				expect.stringMatching(/The SSL certificate error/)
			);
			expect(respText).toEqual(
				expect.not.stringMatching(/No required SSL certificate was sent/)
			);
		});
	});

	// Separate describe block because oidc_tokens is enabled per account, so a
	// failed deploy must not fail the shared setup of the other test cases. Like
	// mTLS, a remote oidc_token binding needs a deployed Worker: the session is a
	// draft of it, and its tokens carry that Worker's script tag.
	describe("Remote bindings (oidc_tokens)", () => {
		it("issues tokens for the identity that wrangler deploy printed", async ({
			expect,
		}) => {
			const helper = new WranglerE2ETestHelper();
			await helper.seed(path.resolve(__dirname, "./workers"));

			const workerName = generateResourceName();
			const audience = "https://wrangler-e2e.example.com";
			const wranglerConfig: RawConfig = {
				name: workerName,
				main: "oidc-worker.js",
				oidc_tokens: [{ binding: "OIDC", audience }],
			};
			await helper.seed({
				"oidc-worker.js": dedent /* javascript */ `
					export default {
						async fetch(request, env) {
							const token = await env.OIDC.getToken();
							const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
							const claims = JSON.parse(atob(payload));
							// The token is a bearer credential, so only its identity claims leave this Worker.
							return Response.json({ iss: claims.iss, sub: claims.sub, aud: claims.aud });
						},
					};
				`,
				"oidc-wrangler.json": JSON.stringify(wranglerConfig, null, 2),
			});
			const { stdout } = await helper.worker({
				workerName,
				configPath: "oidc-wrangler.json",
			});
			// Verifiers' trust policies are written from this output.
			const issuer = stdout.match(/Issuer:\s+(?<value>\S+)/)?.groups?.value;
			const subject = stdout.match(/Subject:\s+(?<value>\S+)/)?.groups?.value;
			assert(issuer && subject, `Cannot find the OIDC identity in ${stdout}`);

			const remoteProxySession = await startRemoteProxySession({
				OIDC_WORKER: { type: "service", service: workerName },
			});
			helper.onTeardown(() => remoteProxySession.dispose());
			const mf = new Miniflare({
				workers: [
					{
						config: {
							name: "",
							compatibilityDate: "2025-09-06",
							manifest: createManifest(helper.tmpPath, ["oidc-token.js"]),
							env: {
								OIDC_WORKER: {
									type: "worker",
									worker: workerName,
									dev: { remote: true },
								},
							},
						},
						dev: {
							remoteProxyConnectionString:
								remoteProxySession.remoteProxyConnectionString,
						},
					},
				],
			});
			helper.onTeardown(() => mf.dispose());

			const text = await vi.waitFor(
				async () => {
					const body = await (
						await mf.dispatchFetch("http://example.com/")
					).text();
					// A newly deployed Worker can take a few seconds to reach the service binding.
					if (body === "Worker not found.") {
						throw new Error(body);
					}
					return body;
				},
				{ interval: 2_000, timeout: 30_000 }
			);
			expect(JSON.parse(text)).toEqual({
				iss: issuer,
				sub: subject,
				aud: audience,
			});
		});

		it("issues tokens for the deployed Worker's dev identity through a remote binding", async ({
			expect,
		}) => {
			const helper = new WranglerE2ETestHelper();
			await helper.seed(path.resolve(__dirname, "./workers"));

			const workerName = generateResourceName();
			const audience = "https://wrangler-e2e.example.com";
			const wranglerConfig: RawConfig = {
				name: workerName,
				main: "oidc-dev-worker.js",
				oidc_tokens: [{ binding: "OIDC", audience }],
			};
			await helper.seed({
				"oidc-dev-worker.js": dedent /* javascript */ `
					export default {
						fetch() { return new Response("Hello"); }
					}
				`,
				"oidc-dev-wrangler.json": JSON.stringify(wranglerConfig, null, 2),
			});
			const { stdout } = await helper.worker({
				workerName,
				configPath: "oidc-dev-wrangler.json",
			});
			const issuer = stdout.match(/Issuer:\s+(?<value>\S+)/)?.groups?.value;
			const subject = stdout.match(/Subject:\s+(?<value>\S+)/)?.groups?.value;
			assert(issuer && subject, `Cannot find the OIDC identity in ${stdout}`);

			// Named after the deployed Worker, so the session is a draft of it.
			const remoteProxySession = await startRemoteProxySession(
				{ OIDC: { type: "oidc_token", audience, remote: true } },
				{ workerName }
			);
			helper.onTeardown(() => remoteProxySession.dispose());
			const mf = new Miniflare({
				workers: [
					{
						config: {
							name: "",
							compatibilityDate: "2025-09-06",
							manifest: createManifest(helper.tmpPath, [
								"oidc-token-remote-dev.js",
							]),
							env: {
								OIDC: {
									type: "oidc-token",
									audience,
									dev: { remote: true },
								},
							},
						},
						dev: {
							remoteProxyConnectionString:
								remoteProxySession.remoteProxyConnectionString,
						},
					},
				],
			});
			helper.onTeardown(() => mf.dispose());

			const resp = await mf.dispatchFetch("http://example.com/");
			// The dev subject nests under the deployed Worker's, and has no version.
			expect(await resp.json()).toEqual({
				iss: issuer,
				sub: `${subject}:dev`,
				aud: audience,
				execution: "dev",
				version_id: null,
			});
		});
	});

	// Separate describe block for the same reasons as oidc_tokens. The binding
	// rejects hosts outside AWS before any token exchange, so the role can be fake.
	describe("Remote bindings (federated_credentials)", () => {
		it("rejects an AWS credential request to a non-AWS host", async ({
			expect,
		}) => {
			const helper = new WranglerE2ETestHelper();
			await helper.seed(path.resolve(__dirname, "./workers"));

			const workerName = generateResourceName();
			const wranglerConfig: RawConfig = {
				name: workerName,
				main: "credential-worker.js",
				federated_credentials: [
					{
						binding: "AWS",
						provider: "aws",
						role_arn: "arn:aws:iam::123456789012:role/wrangler-e2e",
						region: "us-east-1",
					},
				],
			};
			await helper.seed({
				"credential-worker.js": dedent /* javascript */ `
					export default {
						async fetch(request, env) {
							try {
								const response = await env.AWS.fetch("https://example.com/");
								return new Response(await response.text(), { status: 500 });
							} catch (error) {
								return new Response(String(error?.message ?? error));
							}
						},
					};
				`,
				"credential-wrangler.json": JSON.stringify(wranglerConfig, null, 2),
			});
			await helper.worker({
				workerName,
				configPath: "credential-wrangler.json",
			});

			const remoteProxySession = await startRemoteProxySession({
				CREDENTIAL_WORKER: { type: "service", service: workerName },
			});
			helper.onTeardown(() => remoteProxySession.dispose());
			const mf = new Miniflare({
				workers: [
					{
						config: {
							name: "",
							compatibilityDate: "2025-09-06",
							manifest: createManifest(helper.tmpPath, [
								"federated-credential.js",
							]),
							env: {
								CREDENTIAL_WORKER: {
									type: "worker",
									worker: workerName,
									dev: { remote: true },
								},
							},
						},
						dev: {
							remoteProxyConnectionString:
								remoteProxySession.remoteProxyConnectionString,
						},
					},
				],
			});
			helper.onTeardown(() => mf.dispose());

			const text = await vi.waitFor(
				async () => {
					const body = await (
						await mf.dispatchFetch("http://example.com/")
					).text();
					if (body === "Worker not found.") {
						throw new Error(body);
					}
					return body;
				},
				{ interval: 2_000, timeout: 30_000 }
			);
			expect(text).toContain("aws_host_not_allowed");
		});

		it("reaches the binding through a remote binding", async ({ expect }) => {
			const helper = new WranglerE2ETestHelper();
			await helper.seed(path.resolve(__dirname, "./workers"));

			// Like oidc_tokens, the session is a draft of a deployed Worker.
			const workerName = generateResourceName();
			await helper.seed({
				"credential-dev-worker.js": dedent /* javascript */ `
					export default {
						fetch() { return new Response("Hello"); }
					}
				`,
			});
			await helper.worker({
				workerName,
				entryPoint: "credential-dev-worker.js",
			});

			const remoteProxySession = await startRemoteProxySession(
				{
					AWS: {
						type: "federated_credential",
						provider: "aws",
						role_arn: "arn:aws:iam::123456789012:role/wrangler-e2e",
						region: "us-east-1",
						remote: true,
					},
				},
				{ workerName }
			);
			helper.onTeardown(() => remoteProxySession.dispose());
			const mf = new Miniflare({
				workers: [
					{
						config: {
							name: "",
							compatibilityDate: "2025-09-06",
							manifest: createManifest(helper.tmpPath, [
								"federated-credential-remote-dev.js",
							]),
							env: {
								AWS: {
									type: "federated-credential",
									provider: "aws",
									roleArn: "arn:aws:iam::123456789012:role/wrangler-e2e",
									region: "us-east-1",
									dev: { remote: true },
								},
							},
						},
						dev: {
							remoteProxyConnectionString:
								remoteProxySession.remoteProxyConnectionString,
						},
					},
				],
			});
			helper.onTeardown(() => mf.dispose());

			const resp = await mf.dispatchFetch("http://example.com/");
			// The edge binding answered, so the request went through the session.
			expect(await resp.text()).toContain("aws_host_not_allowed");
		});
	});
}

describe("Remote bindings (remote proxy session disabled)", () => {
	let helper: WranglerE2ETestHelper;
	let mf: MiniflareType;
	const onTeardown = useTeardown({ timeout: testCases.length * 15_000 });
	const activeTestCases = testCases.filter(
		(testCase) => !testCase.skip && testCase.worksWithoutRemoteBindings
	);

	beforeAll(async () => {
		helper = new WranglerE2ETestHelper(onTeardown);
		await helper.seed(path.resolve(__dirname, "./workers"));
		const testConfigs: TestConfig[] = [];
		for (const testCase of activeTestCases) {
			testConfigs.push(await testCase.setup(helper));
		}

		const env = Object.assign(
			{},
			...testConfigs.map((config) => config.miniflareConfig(undefined))
		);
		const miniflareConfig: MiniflareOptions = {
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2025-09-06",
						manifest: createManifest(helper.tmpPath, [
							"index.js",
							...activeTestCases.map((testCase) => testCase.scriptPath),
						]),
						env,
					},
				},
			],
		};
		mf = new Miniflare(miniflareConfig);
	}, activeTestCases.length * 15_000);

	for (const testCase of activeTestCases) {
		it("should work for " + testCase.name, async ({ expect }) => {
			const resp = await mf.dispatchFetch("http://example.com/", {
				headers: { "x-test-module": testCase.scriptPath },
			});
			const respText = await resp.text();
			testCase.getExpectFetchToMatch(expect).forEach((match) => {
				expect(respText).toEqual(match);
			});
		});
	}
});

function useTeardown(options: { timeout?: number } = {}) {
	const tearDownCallbacks: Array<() => Awaitable<void>> = [];
	function onTeardown(fn: () => Awaitable<void>) {
		tearDownCallbacks.push(fn);
	}
	afterAll(async () => {
		for (const fn of tearDownCallbacks.reverse()) {
			try {
				await fn();
			} catch (e) {
				console.warn(
					"Teardown callback failed:",
					e instanceof Error ? e.message : e
				);
			}
		}
		tearDownCallbacks.length = 0;
	}, options.timeout);
	return onTeardown;
}
