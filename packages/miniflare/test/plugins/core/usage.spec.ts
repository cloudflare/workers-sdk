import { Miniflare } from "miniflare";
import { describe, test } from "vitest";
import { CorePaths } from "../../../src/workers/core/constants";
import { zObservabilityQueryResponse } from "../../../src/workers/local-explorer/generated/zod.gen";
import { singleModuleManifest, useDispose } from "../../test-shared";
import type { WorkerOptions } from "miniflare";

// Local observability counts what every invocation did into the trace store's
// `usage` table, and the Local Explorer serves it through its read-only SQL
// route, next to the spans and logs.

const EXPLORER_API = `http://localhost${CorePaths.EXPLORER}/api/local/observability`;

/** Rows of a read-only SQL query through the Local Explorer. */
async function query(mf: Miniflare, sql: string): Promise<unknown[][]> {
	const response = await mf.dispatchFetch(`${EXPLORER_API}/query`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ sql }),
	});
	const { result } = zObservabilityQueryResponse.parse(await response.json());
	return result?.rows ?? [];
}

/** Every counter in the `usage` table, keyed `<worker> <meter>`. */
async function readUsage(mf: Miniflare): Promise<Record<string, number>> {
	const usage: Record<string, number> = {};
	for (const [worker, meter, quantity] of await query(
		mf,
		"SELECT worker, meter, quantity FROM usage ORDER BY worker, meter"
	)) {
		usage[`${String(worker)} ${String(meter)}`] = Number(quantity);
	}
	return usage;
}

function observed(workers: WorkerOptions[]): Miniflare {
	const mf = new Miniflare({
		unsafeObservability: true,
		unsafeLocalExplorer: true,
		workers,
	});
	useDispose(mf);
	return mf;
}

const STORAGE_SCRIPT = `
import { DurableObject } from "cloudflare:workers";

export class Counter extends DurableObject {
	async increment() {
		this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS hits (n INTEGER)");
		this.ctx.storage.sql.exec("INSERT INTO hits VALUES (1), (2), (3)");
		return this.ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM hits").one().n;
	}
}

export default {
	async fetch(request, env) {
		await env.CACHE.put("key", "value");
		await env.CACHE.get("key");
		await env.CACHE.get("key");
		// A bulk get is one call that reads several keys.
		await env.CACHE.get(["key", "other", "third"]);
		await env.DB.exec("CREATE TABLE IF NOT EXISTS t (id INTEGER)");
		await env.DB.prepare("INSERT INTO t VALUES (1), (2)").run();
		const stub = env.COUNTER.get(env.COUNTER.idFromName("a"));
		return new Response(String(await stub.increment()));
	},
};`;

const KV_SCRIPT = `export default {
	async fetch(request, env) {
		await env.CACHE.get("key");
		return new Response("ok");
	},
};`;

/** A Workflow whose one step reads KV, started by `<workflow>.create()`. */
function workflowScript(workflow: string) {
	return `
import { WorkflowEntrypoint } from "cloudflare:workers";

export class Flow extends WorkflowEntrypoint {
	async run(event, step) {
		return step.do("read", async () => (await this.env.CACHE.get("key")) ?? "none");
	}
}

export default {
	async fetch(request, env, ctx) {
		await ${workflow}.create();
		return new Response("started");
	},
};`;
}

describe("usage", () => {
	test("counts what every invocation did", async ({ expect }) => {
		const mf = observed([
			{
				config: {
					name: "api",
					compatibilityDate: "2026-06-01",
					manifest: singleModuleManifest(STORAGE_SCRIPT),
					env: {
						CACHE: { type: "kv", id: "cache" },
						DB: { type: "d1", id: "db" },
						COUNTER: {
							type: "durable-object",
							worker: "api",
							exportName: "Counter",
						},
					},
					exports: {
						Counter: { type: "durable-object", storage: "sqlite" },
					},
				},
			},
		]);

		const res = await mf.dispatchFetch("http://localhost/");
		expect(await res.text()).toBe("3");

		// Usage is counted from tail events, after the response.
		await expect
			.poll(() => readUsage(mf))
			.toMatchObject({
				"api workers.requests": 1,
				"api durable_objects.requests": 1,
			});
		const usage = await readUsage(mf);
		expect(usage).toMatchObject({
			"api kv.put": 1,
			"api kv.get": 3,
			"api kv.keys_read": 5,
		});
		expect(usage["api d1.rows_written"]).toBeGreaterThanOrEqual(2);
		expect(usage["api durable_objects.sql_exec"]).toBeGreaterThanOrEqual(3);
		expect(
			usage["api durable_objects.sql_rows_written"]
		).toBeGreaterThanOrEqual(3);
		expect(usage["api durable_objects.sql_rows_read"]).toBeGreaterThan(0);
	});

	test("counts a service binding call for the Worker that served it", async ({
		expect,
	}) => {
		const mf = observed([
			{
				config: {
					name: "web",
					compatibilityDate: "2026-06-01",
					manifest: singleModuleManifest(
						`export default { fetch(request, env) { return env.API.fetch(request); } }`
					),
					env: { API: { type: "worker", worker: "api" } },
				},
			},
			{
				config: {
					name: "api",
					compatibilityDate: "2026-06-01",
					manifest: singleModuleManifest(KV_SCRIPT),
					env: { CACHE: { type: "kv", id: "cache" } },
				},
			},
		]);

		const res = await mf.dispatchFetch("http://localhost/");
		expect(await res.text()).toBe("ok");

		await expect
			.poll(() => readUsage(mf))
			.toMatchObject({
				"web workers.requests": 1,
				"api workers.service_binding_calls": 1,
				"api kv.get": 1,
				"api kv.keys_read": 1,
			});
		// The call into `api` is not a request of its own.
		expect(await readUsage(mf)).not.toHaveProperty(["api workers.requests"]);
	});

	test.for<[string, string, Pick<WorkerOptions["config"], "env" | "exports">]>([
		[
			"a Workflow binding",
			"env.FLOW",
			{
				env: {
					CACHE: { type: "kv", id: "cache" },
					FLOW: {
						type: "workflow",
						name: "flow",
						worker: "api",
						exportName: "Flow",
					},
				},
			},
		],
		[
			"an exported Workflow",
			"ctx.exports.Flow",
			{
				env: { CACHE: { type: "kv", id: "cache" } },
				exports: { Flow: { type: "workflow", name: "flow" } },
			},
		],
	])(
		"counts the steps of %s, but not the Workflows engine",
		async ([, workflow, config], { expect }) => {
			const mf = observed([
				{
					config: {
						name: "api",
						compatibilityDate: "2026-06-01",
						manifest: singleModuleManifest(workflowScript(workflow)),
						...config,
					},
				},
			]);

			await (await mf.dispatchFetch("http://localhost/")).text();

			// The engine stores its state in Durable Object storage; any usage of
			// its invocations is stored with their spans.
			await expect
				.poll(
					async () =>
						Number(
							(
								await query(
									mf,
									"SELECT COUNT(*) FROM spans WHERE name LIKE 'durable_object_storage_%' AND duration_ms IS NOT NULL"
								)
							)[0]?.[0] ?? 0
						),
					{ timeout: 5_000 }
				)
				.toBeGreaterThan(0);
			await expect
				.poll(() => readUsage(mf), { timeout: 5_000 })
				.toMatchObject({ "api kv.get": 1 });

			// The request, the engine's call into the Workflow, and the step's KV
			// read, once each; none of the engine's own requests and SQL. The
			// step's read and the call into the Workflow end the same invocation,
			// so they are counted together.
			const usage = await readUsage(mf);
			expect(
				Object.fromEntries(
					Object.entries(usage).filter(([key]) => !key.endsWith("_ms"))
				)
			).toEqual({
				"api kv.get": 1,
				"api kv.keys_read": 1,
				"api workers.requests": 1,
				"api workers.service_binding_calls": 1,
			});
		}
	);

	test("is cleared with the traces and logs", async ({ expect }) => {
		const mf = observed([
			{
				config: {
					name: "api",
					compatibilityDate: "2026-06-01",
					manifest: singleModuleManifest(KV_SCRIPT),
					env: { CACHE: { type: "kv", id: "cache" } },
				},
			},
		]);

		await (await mf.dispatchFetch("http://localhost/")).text();
		await expect
			.poll(() => readUsage(mf))
			.toMatchObject({ "api workers.requests": 1 });

		const cleared = await mf.dispatchFetch(`${EXPLORER_API}/clear`, {
			method: "POST",
		});
		expect(cleared.status).toBe(200);
		await cleared.arrayBuffer();
		expect(await readUsage(mf)).toEqual({});

		await (await mf.dispatchFetch("http://localhost/")).text();
		await expect
			.poll(() => readUsage(mf))
			.toMatchObject({ "api workers.requests": 1, "api kv.get": 1 });
	});
});
