import { describe, test } from "vitest";
import { InvocationUsage } from "../../src/workers/observability/usage";

describe("InvocationUsage", () => {
	test("counts entry requests apart from service-binding calls", ({
		expect,
	}) => {
		const entry = new InvocationUsage();
		entry.start({
			executionModel: "stateless",
			hasParent: false,
			info: { type: "fetch" },
		});
		entry.end({ cpuTimeMs: 3, wallTimeMs: 10 });
		expect(entry.usage).toEqual({
			"workers.requests": 1,
			"workers.cpu_ms": 3,
		});

		const callee = new InvocationUsage();
		callee.start({
			executionModel: "stateless",
			hasParent: true,
			info: { type: "jsrpc" },
		});
		callee.end({ cpuTimeMs: 2, wallTimeMs: 4 });
		expect(callee.usage).toEqual({
			"workers.service_binding_calls": 1,
			"workers.cpu_ms": 2,
		});
	});

	test("counts Durable Object requests, WebSocket messages and wall time", ({
		expect,
	}) => {
		const object = new InvocationUsage();
		object.start({
			executionModel: "durableObject",
			hasParent: true,
			info: { type: "jsrpc" },
		});
		object.end({ cpuTimeMs: 1, wallTimeMs: 2000 });
		expect(object.usage).toEqual({
			"durable_objects.requests": 1,
			"durable_objects.wall_ms": 2000,
		});

		const message = new InvocationUsage();
		message.start({
			executionModel: "durableObject",
			hasParent: false,
			info: { type: "hibernatableWebSocket", info: { type: "message" } },
		});
		expect(message.usage).toEqual({ "durable_objects.websocket_messages": 1 });
	});

	test("does not count the Vite plugin's module runner object", ({
		expect,
	}) => {
		const runner = new InvocationUsage();
		runner.start({
			executionModel: "durableObject",
			entrypoint: "__VITE_RUNNER_OBJECT__",
			hasParent: true,
			info: { type: "jsrpc" },
		});
		// User code runs inside it, so its binding calls still count.
		runner.span("kv_get", {});
		runner.end({ cpuTimeMs: 1, wallTimeMs: 1000 });
		expect(runner.usage).toEqual({ "kv.get": 1, "kv.keys_read": 1 });
	});

	test("counts delivered queue messages", ({ expect }) => {
		const consumer = new InvocationUsage();
		consumer.start({
			executionModel: "stateless",
			hasParent: false,
			info: { type: "queue", batchSize: 10 },
		});
		expect(consumer.usage).toEqual({
			"workers.requests": 1,
			"queues.messages_delivered": 10,
		});
	});

	test.for<[string, Record<string, unknown>, Record<string, number>]>([
		[
			"kv_get",
			{ "cloudflare.kv.query.keys.count": 4 },
			{ "kv.get": 1, "kv.keys_read": 4 },
		],
		["kv_getWithMetadata", {}, { "kv.get": 1, "kv.keys_read": 1 }],
		["kv_put", {}, { "kv.put": 1 }],
		["kv_delete", {}, { "kv.delete": 1 }],
		["kv_list", {}, { "kv.list": 1 }],
		["r2_put", {}, { "r2.put": 1 }],
		["r2_list", {}, { "r2.list": 1 }],
		["r2_get", {}, { "r2.get": 1 }],
		["r2_delete", {}, { "r2.delete": 1 }],
		["r2_uploadPart", {}, { "r2.upload_part": 1 }],
		[
			"d1_run",
			{
				"cloudflare.d1.response.rows_read": 5,
				"cloudflare.d1.response.rows_written": 2,
			},
			{ "d1.rows_read": 5, "d1.rows_written": 2 },
		],
		[
			"durable_object_storage_exec",
			{
				"cloudflare.durable_object.response.rows_read": 7n,
				"cloudflare.durable_object.response.rows_written": 0n,
			},
			{ "durable_objects.sql_exec": 1, "durable_objects.sql_rows_read": 7 },
		],
		["durable_object_storage_put", {}, { "durable_objects.storage_put": 1 }],
		["durable_object_storage_kv_get", {}, { "durable_objects.storage_get": 1 }],
		["queue_send", {}, { "queues.send": 1 }],
		["fetch", {}, {}],
	])("maps the %s span", ([name, attributes, expected], { expect }) => {
		const usage = new InvocationUsage();
		usage.span(name, attributes);
		expect(usage.usage).toEqual(expected);
	});
});
