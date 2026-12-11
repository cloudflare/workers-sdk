import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { removeDirSync } from "@cloudflare/workers-utils";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, test } from "vitest";
import { CorePaths } from "../../../src/workers/core/constants";
import {
	disposeWithRetry,
	singleModuleManifest,
	useTmp,
	waitForWorkersInRegistry,
} from "../../test-shared";

const BASE_URL = `http://localhost${CorePaths.EXPLORER}/api`;

interface ListResponse {
	result?: Array<{ id?: string; uuid?: string; [key: string]: unknown }>;
	result_info?: { count?: number };
}

/**
 * Helper to normalize list responses for snapshot testing.
 * Sorts results by id to ensure consistent ordering.
 */
function normalizeListResponse(data: ListResponse) {
	const sorted = [...(data.result ?? [])].sort((a, b) =>
		(a.id ?? a.uuid ?? "").localeCompare(b.id ?? b.uuid ?? "")
	);
	return {
		result: sorted,
		result_info: data.result_info,
	};
}

describe("Cross-process aggregation", () => {
	let registryPath: string;
	let instanceA: Miniflare;
	let instanceB: Miniflare;

	beforeAll(async () => {
		// Create a shared dev registry directory
		registryPath = mkdtempSync(path.join(tmpdir(), "mf-registry-"));

		instanceA = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			unsafeDevRegistryPath: registryPath,
			workers: [
				{
					dev: { unsafeRegisterWorker: true },
					config: {
						name: "worker-a",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(`
				import { WorkflowEntrypoint } from "cloudflare:workers";
				export class MyDO {
					constructor(state) { this.state = state; }
					async fetch() { return new Response("DO A"); }
				}
				export class WorkflowA extends WorkflowEntrypoint {
					async run() { return "Workflow A"; }
				}
				export default { fetch() { return new Response("Worker A"); } }
			`),
						env: {
							KV_A_1: { type: "kv", id: "kv-a-1" },
							KV_A_2: { type: "kv", id: "kv-a-2" },
							DB_A: { type: "d1", id: "db-a" },
							MY_DO: {
								type: "durable-object",
								worker: "worker-a",
								exportName: "MyDO",
							},
							BUCKET_A: { type: "r2", name: "bucket-a" },
							WF_A: {
								type: "workflow",
								name: "workflow-a",
								worker: "worker-a",
								exportName: "WorkflowA",
							},
							FLAGS_A: { type: "flagship", id: "app-a" },
							SHARED_A: { type: "flagship", id: "shared-app" },
						},
						exports: {
							MyDO: { type: "durable-object", storage: "legacy-kv" },
						},
					},
				},
			],
		});

		instanceB = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			unsafeDevRegistryPath: registryPath,
			workers: [
				{
					dev: { unsafeRegisterWorker: true },
					config: {
						name: "worker-b",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(`
				import { WorkflowEntrypoint } from "cloudflare:workers";
				export class OtherDO {
					constructor(state) { this.state = state; }
					async fetch() { return new Response("DO B"); }
				}
				export class WorkflowB extends WorkflowEntrypoint {
					async run() { return "Workflow B"; }
				}
				export default { fetch() { return new Response("Worker B"); } }
			`),
						env: {
							KV_B_1: { type: "kv", id: "kv-b-1" },
							DB_B: { type: "d1", id: "db-b" },
							OTHER_DO: {
								type: "durable-object",
								worker: "worker-b",
								exportName: "OtherDO",
							},
							BUCKET_B: { type: "r2", name: "bucket-b" },
							WF_B: {
								type: "workflow",
								name: "workflow-b",
								worker: "worker-b",
								exportName: "WorkflowB",
							},
							FLAGS_B: { type: "flagship", id: "app-b" },
							SHARED_B: { type: "flagship", id: "shared-app" },
						},
						exports: {
							OtherDO: { type: "durable-object", storage: "legacy-kv" },
						},
					},
				},
			],
		});
		await instanceA.ready;
		await instanceB.ready;

		// Wait for both instances to register in the dev registry
		await waitForWorkersInRegistry(registryPath, ["worker-a", "worker-b"]);
	});

	afterAll(async () => {
		await Promise.all([
			disposeWithRetry(instanceA),
			disposeWithRetry(instanceB),
		]);
		removeDirSync(registryPath);
	});

	describe("KV namespace aggregation", () => {
		test("only lists local KV namespaces without shared storage", async ({
			expect,
		}) => {
			const response = await instanceA.dispatchFetch(
				`${BASE_URL}/storage/kv/namespaces`
			);
			const data = (await response.json()) as ListResponse;

			expect(normalizeListResponse(data)).toMatchInlineSnapshot(`
				{
				  "result": [
				    {
				      "id": "kv-a-1",
				      "title": "KV_A_1",
				    },
				    {
				      "id": "kv-a-2",
				      "title": "KV_A_2",
				    },
				  ],
				  "result_info": {
				    "count": 2,
				  },
				}
			`);
		});

		test("only lists its local KV namespaces from instance B", async ({
			expect,
		}) => {
			const response = await instanceB.dispatchFetch(
				`${BASE_URL}/storage/kv/namespaces`
			);
			const data = (await response.json()) as ListResponse;

			expect(normalizeListResponse(data)).toMatchInlineSnapshot(`
				{
				  "result": [
				    {
				      "id": "kv-b-1",
				      "title": "KV_B_1",
				    },
				  ],
				  "result_info": {
				    "count": 1,
				  },
				}
			`);
		});

		test("resolves arbitrary KV namespace IDs locally", async ({ expect }) => {
			const kvB = await instanceB.getKVNamespace("KV_B_1");
			await kvB.put("peer-key-1", "value1");

			const response = await instanceA.dispatchFetch(
				`${BASE_URL}/storage/kv/namespaces/kv-b-1/keys`
			);
			const data = await response.json();

			expect(data).toMatchObject({
				success: true,
				result: [],
			});
		});

		test("does not read an arbitrary KV namespace ID from a peer", async ({
			expect,
		}) => {
			const kvB = await instanceB.getKVNamespace("KV_B_1");
			await kvB.put("peer-value-key", "peer-value-content");

			const response = await instanceA.dispatchFetch(
				`${BASE_URL}/storage/kv/namespaces/kv-b-1/values/peer-value-key`
			);

			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({
				errors: [expect.objectContaining({ code: 10009 })],
				success: false,
			});
		});

		test("writes an arbitrary KV namespace ID locally", async ({ expect }) => {
			const response = await instanceA.dispatchFetch(
				`${BASE_URL}/storage/kv/namespaces/kv-b-1/values/cross-write-key`,
				{
					method: "PUT",
					body: "cross-written-value",
				}
			);

			expect(response.status).toBe(200);
			await response.json(); // Consume body

			const kvB = await instanceB.getKVNamespace("KV_B_1");
			expect(await kvB.get("cross-write-key")).toBeNull();
			const localResponse = await instanceA.dispatchFetch(
				`${BASE_URL}/storage/kv/namespaces/kv-b-1/values/cross-write-key`
			);
			expect(await localResponse.text()).toBe("cross-written-value");
		});

		test("does not delete from an arbitrary KV namespace ID on a peer", async ({
			expect,
		}) => {
			const kvB = await instanceB.getKVNamespace("KV_B_1");
			await kvB.put("to-delete-key", "value");

			const response = await instanceA.dispatchFetch(
				`${BASE_URL}/storage/kv/namespaces/kv-b-1/values/to-delete-key`,
				{ method: "DELETE" }
			);

			expect(response.status).toBe(200);
			await response.json(); // Consume body

			expect(await kvB.get("to-delete-key")).toBe("value");
		});

		test("returns an empty list for an arbitrary KV namespace ID", async ({
			expect,
		}) => {
			const response = await instanceA.dispatchFetch(
				`${BASE_URL}/storage/kv/namespaces/non-existent/keys`
			);

			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({
				result: [],
				success: true,
			});
		});
	});

	describe("D1 database aggregation", () => {
		test("only lists local D1 databases without shared storage", async ({
			expect,
		}) => {
			const response = await instanceA.dispatchFetch(`${BASE_URL}/d1/database`);
			const data = (await response.json()) as ListResponse;

			expect(normalizeListResponse(data)).toMatchInlineSnapshot(`
				{
				  "result": [
				    {
				      "name": "DB_A",
				      "uuid": "db-a",
				      "version": "production",
				    },
				  ],
				  "result_info": {
				    "count": 1,
				  },
				}
			`);
		});

		test("resolves arbitrary D1 database IDs locally", async ({ expect }) => {
			const dbB = await instanceB.getD1Database("DB_B");
			await dbB.exec(
				"CREATE TABLE IF NOT EXISTS test_table (id INTEGER PRIMARY KEY, name TEXT)"
			);
			await dbB.exec("DELETE FROM test_table"); // Clean slate
			await dbB.exec("INSERT INTO test_table (name) VALUES ('peer-row')");

			const response = await instanceA.dispatchFetch(
				`${BASE_URL}/d1/database/db-b/raw`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'test_table'",
						params: [],
					}),
				}
			);

			expect(response.status).toBe(200);
			const data = (await response.json()) as {
				success: boolean;
				result: Array<{ results: { columns: string[]; rows: unknown[][] } }>;
			};
			expect(data.success).toBe(true);
			expect(data.result[0].results).toMatchInlineSnapshot(`
				{
				  "columns": [
				    "name",
				  ],
				  "rows": [],
				}
			`);
		});
	});

	describe("DO namespace aggregation", () => {
		test("only lists local DO namespaces without shared storage", async ({
			expect,
		}) => {
			const response = await instanceA.dispatchFetch(
				`${BASE_URL}/workers/durable_objects/namespaces`
			);
			const data = (await response.json()) as ListResponse;
			const normalized = normalizeListResponse(data);

			// use_sqlite depends on migrations config, so we check structure without it
			expect(normalized.result?.map(({ id, name }) => ({ id, name })))
				.toMatchInlineSnapshot(`
				[
				  {
				    "id": "worker-a-MyDO",
				    "name": "worker-a_MyDO",
				  },
				]
			`);
			expect(normalized.result_info).toMatchInlineSnapshot(`
				{
				  "count": 1,
				}
			`);
		});
	});

	describe("workflow aggregation", () => {
		test("only lists local workflows without shared storage", async ({
			expect,
		}) => {
			const response = await instanceA.dispatchFetch(`${BASE_URL}/workflows`);
			const data = (await response.json()) as {
				result?: Array<{ name: string }>;
				result_info?: { count?: number };
			};
			expect(data.result).toMatchObject([{ name: "workflow-a" }]);
			expect(data.result_info?.count).toBe(1);
		});
	});

	describe("Flagship aggregation", () => {
		const FLAG = {
			key: "peer-flag",
			enabled: true,
			default_variation: "off",
			variations: { on: true, off: false },
			rules: [],
		};

		test("only lists local Flagship apps without shared storage", async ({
			expect,
		}) => {
			const response = await instanceA.dispatchFetch(
				`${BASE_URL}/flagship/apps`
			);
			const data = (await response.json()) as ListResponse;

			expect(normalizeListResponse(data)).toMatchInlineSnapshot(`
				{
				  "result": [
				    {
				      "bindings": [
				        "FLAGS_A",
				      ],
				      "id": "app-a",
				    },
				    {
				      "bindings": [
				        "SHARED_A",
				      ],
				      "id": "shared-app",
				    },
				  ],
				  "result_info": {
				    "count": 2,
				  },
				}
			`);
		});

		test("does not read a peer's flags without shared storage", async ({
			expect,
		}) => {
			const adminB = (await instanceB.getFlagshipBindingAPI("FLAGS_B"))();
			await adminB.putFlag(FLAG);

			const response = await instanceA.dispatchFetch(
				`${BASE_URL}/flagship/apps/app-b/flags`
			);

			expect(await response.json()).toMatchObject({
				success: true,
				result: [],
			});
			await adminB.deleteFlag(FLAG.key);
		});

		test("writes an arbitrary app ID locally", async ({ expect }) => {
			const response = await instanceA.dispatchFetch(
				`${BASE_URL}/flagship/apps/app-b/flags`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(FLAG),
				}
			);
			expect(response.status).toBe(201);
			await response.json(); // Consume body

			const adminB = (await instanceB.getFlagshipBindingAPI("FLAGS_B"))();
			expect(await adminB.listFlags()).toStrictEqual([]);
			const local = await instanceA.dispatchFetch(
				`${BASE_URL}/flagship/apps/app-b/flags/peer-flag`
			);
			expect(await local.json()).toMatchObject({
				result: { key: "peer-flag" },
			});
		});
	});

	describe("r2 bucket aggregation", () => {
		test("only lists local R2 buckets without shared storage", async ({
			expect,
		}) => {
			const response = await instanceA.dispatchFetch(`${BASE_URL}/r2/buckets`);
			const data = (await response.json()) as ListResponse;

			expect(data.result).toMatchInlineSnapshot(`
				{
				  "buckets": [
				    {
				      "name": "bucket-a",
				    },
				  ],
				}
			`);
			expect(data.result_info).toMatchInlineSnapshot(`
				{
				  "count": 1,
				  "total_count": 1,
				}
			`);

			const responseB = await instanceB.dispatchFetch(`${BASE_URL}/r2/buckets`);
			const dataB = (await responseB.json()) as ListResponse;
			expect(dataB.result).toMatchInlineSnapshot(`
				{
				  "buckets": [
				    {
				      "name": "bucket-b",
				    },
				  ],
				}
			`);
		});
	});
});

describe("Multi-worker peer deduplication", () => {
	let registryPath: string;
	let instanceA: Miniflare;
	let instanceB: Miniflare;
	let instanceC: Miniflare;
	let instanceD: Miniflare;

	beforeAll(async () => {
		registryPath = mkdtempSync(path.join(tmpdir(), "mf-registry-multiworker-"));
		const persistencePath = await useTmp();

		instanceA = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			unsafeEnableSharedStorage: true,
			resourcePersistencePath: persistencePath,
			isolatedResourcePersistencePath: await useTmp(),
			unsafeDevRegistryPath: registryPath,
			workers: [
				{
					dev: { unsafeRegisterWorker: true },
					config: {
						name: "worker-a",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(`
				import { WorkflowEntrypoint } from "cloudflare:workers";
				export class MyDO {
					constructor(state) { this.state = state; }
					async fetch() { return new Response("DO A"); }
				}
				export class MyWorkflowA extends WorkflowEntrypoint {
					async run() { return "Workflow A"; }
				}
				export default { fetch() { return new Response("Worker A"); } }
			`),
						env: {
							KV_A: { type: "kv", id: "kv-a" },
							DO_A: {
								type: "durable-object",
								worker: "worker-a",
								exportName: "MyDO",
							},
							WF_A: {
								type: "workflow",
								name: "workflow-a",
								worker: "worker-a",
								exportName: "MyWorkflowA",
							},
						},
						exports: {
							MyDO: { type: "durable-object", storage: "legacy-kv" },
						},
					},
				},
			],
		});
		await instanceA.ready;

		// Instance B: TWO workers in the same Miniflare process
		// Both register in the dev registry with the same host:port
		instanceB = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			unsafeEnableSharedStorage: true,
			resourcePersistencePath: persistencePath,
			isolatedResourcePersistencePath: await useTmp(),
			unsafeDevRegistryPath: registryPath,
			workers: [
				{
					dev: { unsafeRegisterWorker: true },
					config: {
						name: "worker-b1",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(`
				import { WorkflowEntrypoint } from "cloudflare:workers";
				export class OtherDO {
					constructor(state) { this.state = state; }
					async fetch() { return new Response("DO B1"); }
				}
				export class MyWorkflowB extends WorkflowEntrypoint {
					async run() { return "Workflow B"; }
				}
				export default { fetch() { return new Response("Worker B1"); } }
			`),
						env: {
							KV_B1: { type: "kv", id: "kv-b1" },
							DO_B: {
								type: "durable-object",
								worker: "worker-b1",
								exportName: "OtherDO",
							},
							WF_B: {
								type: "workflow",
								name: "workflow-b",
								worker: "worker-b1",
								exportName: "MyWorkflowB",
							},
						},
						exports: {
							OtherDO: { type: "durable-object", storage: "legacy-kv" },
						},
					},
				},
				{
					dev: { unsafeRegisterWorker: true },
					config: {
						name: "worker-b2",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(
							`export default { fetch() { return new Response("Worker B2"); } }`
						),
						env: {
							KV_B2: { type: "kv", id: "kv-b2" },
						},
					},
				},
				{
					config: {
						name: "worker-shared",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(`
							export class SharedDO {
								constructor(state) { this.state = state; }
								async fetch() { return new Response("Shared DO"); }
							}
							export default { fetch() { return new Response("Shared Worker"); } }
						`),
						exports: {
							SharedDO: { type: "durable-object", storage: "legacy-kv" },
						},
					},
				},
			],
		});
		await instanceB.ready;

		// A separate peer advertises the same namespace as worker-b1. Since both
		// peers share storage, the namespace should only appear once.
		instanceD = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			unsafeEnableSharedStorage: true,
			resourcePersistencePath: persistencePath,
			isolatedResourcePersistencePath: await useTmp(),
			unsafeDevRegistryPath: registryPath,
			workers: [
				{
					dev: { unsafeRegisterWorker: true },
					config: {
						name: "worker-d",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(
							`export default { fetch() { return new Response("Worker D"); } }`
						),
						env: {
							KV_B1: { type: "kv", id: "kv-b1" },
							WF_B: {
								type: "workflow",
								name: "workflow-b",
								worker: "worker-b1",
								exportName: "MyWorkflowB",
							},
						},
					},
				},
				{
					config: {
						name: "worker-shared",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(`
							export class SharedDO {
								constructor(state) { this.state = state; }
								async fetch() { return new Response("Shared DO"); }
							}
							export default { fetch() { return new Response("Shared Worker"); } }
						`),
						exports: {
							SharedDO: { type: "durable-object", storage: "legacy-kv" },
						},
					},
				},
			],
		});
		await instanceD.ready;

		instanceC = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			unsafeEnableSharedStorage: true,
			resourcePersistencePath: await useTmp(),
			isolatedResourcePersistencePath: await useTmp(),
			unsafeDevRegistryPath: registryPath,
			workers: [
				{
					dev: { unsafeRegisterWorker: true },
					config: {
						name: "worker-c",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(`
				import { WorkflowEntrypoint } from "cloudflare:workers";
				export class ScopedDO {
					constructor(state) { this.state = state; }
					async fetch() { return new Response("DO C"); }
				}
				export class MyWorkflowC extends WorkflowEntrypoint {
					async run() { return "Workflow C"; }
				}
				export default { fetch() { return new Response("Worker C"); } }
			`),
						env: {
							KV_C: { type: "kv", id: "kv-c" },
							DO_C: {
								type: "durable-object",
								worker: "worker-c",
								exportName: "ScopedDO",
							},
							WF_C: {
								type: "workflow",
								name: "workflow-c",
								worker: "worker-c",
								exportName: "MyWorkflowC",
							},
						},
						exports: {
							ScopedDO: { type: "durable-object", storage: "legacy-kv" },
						},
					},
				},
			],
		});
		await instanceC.ready;

		// Wait for all workers to register in the dev registry
		await waitForWorkersInRegistry(registryPath, [
			"worker-a",
			"worker-b1",
			"worker-b2",
			"worker-c",
			"worker-d",
		]);
	});

	afterAll(async () => {
		await Promise.all([
			disposeWithRetry(instanceA),
			disposeWithRetry(instanceB),
			disposeWithRetry(instanceC),
			disposeWithRetry(instanceD),
		]);
		removeDirSync(registryPath);
	});

	test("only lists resources from peers in the same shared-storage scope", async ({
		expect,
	}) => {
		const response = await instanceA.dispatchFetch(
			`${BASE_URL}/storage/kv/namespaces`
		);
		const data = (await response.json()) as ListResponse;

		// The multi-worker process is fetched once, the duplicate kv-b1 advertised
		// by worker-d is collapsed, and kv-c's different storage scope is excluded.
		expect(normalizeListResponse(data)).toMatchInlineSnapshot(`
			{
			  "result": [
			    {
			      "id": "kv-a",
			      "title": "KV_A",
			    },
			    {
			      "id": "kv-b1",
			      "title": "KV_B1",
			    },
			    {
			      "id": "kv-b2",
			      "title": "KV_B2",
			    },
			  ],
			  "result_info": {
			    "count": 3,
			  },
			}
		`);
	});

	test("only lists DO namespaces from peers in the same shared-storage scope", async ({
		expect,
	}) => {
		const response = await instanceA.dispatchFetch(
			`${BASE_URL}/workers/durable_objects/namespaces`
		);
		const data = (await response.json()) as ListResponse;
		expect(normalizeListResponse(data)).toMatchObject({
			result: [
				{ id: "worker-a-MyDO", name: "worker-a_MyDO" },
				{ id: "worker-b1-OtherDO", name: "worker-b1_OtherDO" },
				{ id: "worker-shared-SharedDO", name: "worker-shared_SharedDO" },
			],
			result_info: { count: 3 },
		});
	});

	test("only lists workflows from peers in the same shared-storage scope", async ({
		expect,
	}) => {
		const response = await instanceA.dispatchFetch(`${BASE_URL}/workflows`);
		const data = (await response.json()) as {
			result?: Array<{ name: string }>;
			result_info?: { count?: number };
		};
		expect(data.result).toMatchObject([
			{ name: "workflow-a" },
			{ name: "workflow-b" },
		]);
		expect(data.result_info?.count).toBe(2);
	});

	test("resolves DO namespace owner only within the same shared-storage scope", async ({
		expect,
	}) => {
		const responseSameScope = await instanceA.dispatchFetch(
			`${BASE_URL}/workers/durable_objects/namespaces/worker-b1-OtherDO/objects`
		);
		expect(responseSameScope.status).toBe(200);
		await responseSameScope.text();

		const responseDiffScope = await instanceA.dispatchFetch(
			`${BASE_URL}/workers/durable_objects/namespaces/worker-c-ScopedDO/objects`
		);
		expect(responseDiffScope.status).toBe(404);
		await responseDiffScope.text();
	});

	test("resolves workflow owner only within the same shared-storage scope", async ({
		expect,
	}) => {
		const responseSameScope = await instanceA.dispatchFetch(
			`${BASE_URL}/workflows/workflow-b`
		);
		expect(responseSameScope.status).toBe(200);
		await responseSameScope.text();

		const responseDiffScope = await instanceA.dispatchFetch(
			`${BASE_URL}/workflows/workflow-c`
		);
		expect(responseDiffScope.status).toBe(404);
		await responseDiffScope.text();
	});
});

describe("Same ID across multiple instances with different persistence directories", () => {
	let registryPath: string;
	let instanceA: Miniflare;
	let instanceB: Miniflare;

	beforeAll(async () => {
		registryPath = mkdtempSync(path.join(tmpdir(), "mf-registry-same-id-"));

		// Both instances use the SAME KV and D1 ids
		// but they have separate storage (different default persistence paths)
		// Helpfully, DOs require you to specify a script name, which explicitly
		// ties it to a specific instance.
		instanceA = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			unsafeDevRegistryPath: registryPath,
			workers: [
				{
					dev: { unsafeRegisterWorker: true },
					config: {
						name: "worker-a",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(
							`export default { fetch() { return new Response("Worker A"); } }`
						),
						env: {
							MY_KV: { type: "kv", id: "shared-kv-id" },
							MY_DB: { type: "d1", id: "shared-db-id" },
							MY_DO: {
								type: "durable-object",
								worker: "worker-a",
								exportName: "MyDO",
							},
						},
						exports: {
							MyDO: { type: "durable-object", storage: "legacy-kv" },
						},
					},
				},
			],
		});

		instanceB = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			unsafeDevRegistryPath: registryPath,
			workers: [
				{
					dev: { unsafeRegisterWorker: true },
					config: {
						name: "worker-b",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(
							`export default { fetch() { return new Response("Worker B"); } }`
						),
						env: {
							MY_KV: { type: "kv", id: "shared-kv-id" },
							MY_DB: { type: "d1", id: "shared-db-id" },
							MY_DO: {
								type: "durable-object",
								worker: "worker-a",
								exportName: "MyDO",
							},
						},
					},
				},
			],
		});

		await instanceA.ready;
		await instanceB.ready;

		await waitForWorkersInRegistry(registryPath, ["worker-a", "worker-b"]);
	});

	afterAll(async () => {
		await Promise.all([
			disposeWithRetry(instanceA),
			disposeWithRetry(instanceB),
		]);
		removeDirSync(registryPath);
	});

	test("listing deduplicates namespaces with the same ID", async ({
		expect,
	}) => {
		let response = await instanceA.dispatchFetch(
			`${BASE_URL}/storage/kv/namespaces`
		);
		let data = (await response.json()) as ListResponse;
		expect(data.result_info?.count).toBe(1);

		response = await instanceA.dispatchFetch(`${BASE_URL}/d1/database`);
		data = (await response.json()) as ListResponse;
		expect(data.result_info?.count).toBe(1);

		response = await instanceA.dispatchFetch(
			`${BASE_URL}/workers/durable_objects/namespaces`
		);
		data = (await response.json()) as ListResponse;
		expect(data.result_info?.count).toBe(1);
	});

	// TODO: this is kind of a footgun - we should somehow check persistence paths
	// and warn if resources with the same id aren't using the same storage
	test("operations will prioritise local storage when ID exists locally", async ({
		expect,
	}) => {
		// Write different values to the same key in each instance's KV
		const kvA = await instanceA.getKVNamespace("MY_KV");
		const kvB = await instanceB.getKVNamespace("MY_KV");

		await kvA.put("test-key", "value-from-A");
		await kvB.put("test-key", "value-from-B");

		// Query from instance A - should get A's value, not B's
		const responseA = await instanceA.dispatchFetch(
			`${BASE_URL}/storage/kv/namespaces/shared-kv-id/values/test-key`
		);
		expect(await responseA.text()).toBe("value-from-A");

		// Query from instance B - should get B's value, not A's
		const responseB = await instanceB.dispatchFetch(
			`${BASE_URL}/storage/kv/namespaces/shared-kv-id/values/test-key`
		);
		expect(await responseB.text()).toBe("value-from-B");
	});
});

describe("Same ID across multiple instances with same persistence directories", () => {
	let registryPath: string;

	let instanceA: Miniflare;
	let instanceB: Miniflare;

	beforeAll(async () => {
		registryPath = mkdtempSync(path.join(tmpdir(), "mf-registry-same-id-"));
		const persistencePath = path.join(tmpdir(), "mf-persistence-same-id");

		// Both instances use the SAME KV and D1 ids
		// but they have separate storage (different default persistence paths)
		// Helpfully, DOs require you to specify a script name, which explicitly
		// ties it to a specific instance.
		instanceA = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			unsafeDevRegistryPath: registryPath,
			resourcePersistencePath: persistencePath,
			workers: [
				{
					dev: { unsafeRegisterWorker: true },
					config: {
						name: "worker-a",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(
							`export default { fetch() { return new Response("Worker A"); } }`
						),
						env: {
							MY_KV: { type: "kv", id: "shared-kv-id" },
						},
					},
				},
			],
		});

		// Wait for instanceA to be ready before starting instanceB to avoid
		// SQLite "database is locked" errors when both instances race to open
		// the same persistence file simultaneously.
		await instanceA.ready;

		instanceB = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			unsafeDevRegistryPath: registryPath,
			resourcePersistencePath: persistencePath,
			workers: [
				{
					dev: { unsafeRegisterWorker: true },
					config: {
						name: "worker-b",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(
							`export default { fetch() { return new Response("Worker B"); } }`
						),
						env: {
							MY_KV: { type: "kv", id: "shared-kv-id" },
						},
					},
				},
			],
		});

		await instanceB.ready;

		await waitForWorkersInRegistry(registryPath, ["worker-a", "worker-b"]);
	});

	afterAll(async () => {
		await Promise.all([
			disposeWithRetry(instanceA),
			disposeWithRetry(instanceB),
		]);
		removeDirSync(registryPath);
		removeDirSync(path.join(tmpdir(), "mf-persistence-same-id"));
	});

	test("operations will prioritise local storage when ID exists locally", async ({
		expect,
	}) => {
		// Write different values to the same key in each instance's KV
		const kvA = await instanceA.getKVNamespace("MY_KV");

		await kvA.put("test-key", "value-from-A");

		// Query from instance B - should get A's value
		const responseB = await instanceB.dispatchFetch(
			`${BASE_URL}/storage/kv/namespaces/shared-kv-id/values/test-key`
		);
		expect(await responseB.text()).toBe("value-from-A");
	});
});

describe("Explorer client with shared storage and a dev session without it (#17579)", () => {
	let registryPath: string;
	let devSession: Miniflare;
	let otherProject: Miniflare;
	let client: Miniflare;

	function workflowWorker(name: string, workflowName: string) {
		return {
			dev: { unsafeRegisterWorker: true },
			config: {
				name,
				compatibilityDate: "2025-01-01",
				manifest: singleModuleManifest(`
					import { WorkflowEntrypoint } from "cloudflare:workers";
					export class MyWorkflow extends WorkflowEntrypoint {
						async run() { return "done"; }
					}
					export default { fetch() { return new Response("worker"); } }
				`),
				env: {
					WF: {
						type: "workflow" as const,
						name: workflowName,
						worker: name,
						exportName: "MyWorkflow",
					},
				},
			},
		};
	}

	beforeAll(async () => {
		registryPath = mkdtempSync(path.join(tmpdir(), "mf-registry-no-shared-"));
		const projectStatePath = await useTmp();

		// Mirrors `@cloudflare/vite-plugin`: a dev registry and a persistence root,
		// but no shared storage.
		devSession = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			unsafeDevRegistryPath: registryPath,
			resourcePersistencePath: projectStatePath,
			workers: [workflowWorker("project-worker", "project-workflow")],
		});
		await devSession.ready;

		// Another project using the same registry, with its own state.
		otherProject = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			unsafeDevRegistryPath: registryPath,
			resourcePersistencePath: await useTmp(),
			workers: [workflowWorker("other-worker", "other-workflow")],
		});
		await otherProject.ready;

		// Mirrors the short-lived instance used by `cf ... --local`: same
		// persistence root as the project, with shared storage enabled.
		client = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			unsafeEnableSharedStorage: true,
			unsafeDevRegistryPath: registryPath,
			resourcePersistencePath: projectStatePath,
			isolatedResourcePersistencePath: await useTmp(),
			workers: [
				{
					config: {
						name: "client-worker",
						compatibilityDate: "2025-01-01",
						manifest: singleModuleManifest(
							`export default { fetch() { return new Response("client"); } }`
						),
					},
				},
			],
		});
		await client.ready;

		await waitForWorkersInRegistry(registryPath, [
			"project-worker",
			"other-worker",
		]);
	});

	afterAll(async () => {
		await Promise.all([
			disposeWithRetry(devSession),
			disposeWithRetry(otherProject),
			disposeWithRetry(client),
		]);
		removeDirSync(registryPath);
	});

	test("lists the workflow of the dev session using the same persistence root, but not another project's", async ({
		expect,
	}) => {
		const response = await client.dispatchFetch(`${BASE_URL}/workflows`);
		const data = (await response.json()) as {
			result?: Array<{ name: string }>;
			result_info?: { count?: number };
		};
		expect(data.result?.map((workflow) => workflow.name)).toEqual([
			"project-workflow",
		]);
	});

	test("resolves the owner of a workflow in the dev session using the same persistence root", async ({
		expect,
	}) => {
		const same = await client.dispatchFetch(
			`${BASE_URL}/workflows/project-workflow`
		);
		await same.text();
		expect(same.status).toBe(200);

		const other = await client.dispatchFetch(
			`${BASE_URL}/workflows/other-workflow`
		);
		await other.text();
		expect(other.status).toBe(404);
	});
});
