import { describe, it } from "vitest";
import { exports as exportConfig } from "../exports";
import {
	BindingSchema,
	CloudflareConfigSchema,
	ContainerConfigSchema,
	SettingsSchema,
	WorkerConfigSchema,
	BuildOutputContainerConfigSchema,
	BuildOutputRootConfigSchema,
	BuildOutputWorkerConfigSchema,
} from "../schema";
import type { ParsedWorkerConfig } from "../schema";

const baseConfig = {
	name: "my-worker",
	compatibilityDate: "2026-06-01",
} as const;

const baseContainer = {
	name: "my-container",
	image: { dockerfile: "./Dockerfile" },
} as const;

const baseOutputConfig = { ...baseConfig } as const;
const baseOutputContainer = { ...baseContainer } as const;

describe.each([
	["input", WorkerConfigSchema],
	["output", BuildOutputWorkerConfigSchema],
] as const)("%s Worker domains", (_name, schema) => {
	it.for([
		{ production: true, previews: false },
		{ production: false, previews: true },
		{ production: true, previews: true },
	])(
		"accepts traffic settings $production/$previews",
		(traffic, { expect }) => {
			const domains = [
				"example.com",
				{ hostname: "previews.example.com", ...traffic },
			];
			const result = schema.parse({ ...baseConfig, domains });
			expect(result.domains).toEqual(domains);
		}
	);

	it.for([
		{ hostname: "example.com", production: false, previews: false },
		{ hostname: "example.com", production: true },
		{ hostname: "example.com", previews: true },
		{ hostname: "example.com", production: "true", previews: false },
		{ hostname: "example.com", production: false, previews: "true" },
		{ production: true, previews: false },
		{ hostname: 123, production: true, previews: false },
		{
			hostname: "example.com",
			production: true,
			previews: false,
			enabled: true,
		},
		123,
	])("rejects invalid domain %j", (domain, { expect }) => {
		expect(schema.safeParse({ ...baseConfig, domains: [domain] }).success).toBe(
			false
		);
	});
});

describe.each([
	["input", WorkerConfigSchema],
	["output", BuildOutputWorkerConfigSchema],
] as const)("%s Worker tail consumers", (_name, schema) => {
	it("accepts tail and experimental streaming tail consumers", ({ expect }) => {
		const result = schema.parse({
			...baseConfig,
			tailConsumers: [{ worker: "tail-worker" }],
			experimental: {
				streamingTailConsumers: [{ worker: "stream-worker" }],
			},
		});
		expect(result.tailConsumers).toEqual([{ worker: "tail-worker" }]);
		expect(result.experimental).toEqual({
			streamingTailConsumers: [{ worker: "stream-worker" }],
		});
	});

	it("rejects the removed `streaming` flag on tailConsumers", ({ expect }) => {
		const result = schema.safeParse({
			...baseConfig,
			tailConsumers: [{ worker: "stream-worker", streaming: true }],
		});
		expect(result.success).toBe(false);
	});

	it("rejects unknown experimental fields", ({ expect }) => {
		const result = schema.safeParse({
			...baseConfig,
			experimental: { unknownFeature: true },
		});
		expect(result.success).toBe(false);
	});
});

describe("WorkerConfigSchema", () => {
	describe("env singleton bindings", () => {
		it("accepts undefined env", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({ ...baseConfig });

			expect(result.success).toBe(true);
		});

		it("accepts empty env", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({ ...baseConfig, env: {} });

			expect(result.success).toBe(true);
		});

		it("accepts a single singleton binding of each type", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					MY_AI: { type: "ai" },
					MY_ASSETS: { type: "assets" },
					MY_BROWSER: { type: "browser" },
					MY_ANALYTICS: { type: "analytics-sql" },
					MY_IMAGES: { type: "images" },
					MY_MEDIA: { type: "media" },
					MY_OTLP: { type: "otlp" },
					MY_STREAM: { type: "stream" },
					MY_VERSION_METADATA: { type: "version-metadata" },
				},
			});

			expect(result.success).toBe(true);
		});

		it("accepts multiple non-singleton bindings of the same type", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					KV_1: { type: "kv" },
					KV_2: { type: "kv" },
					KV_3: { type: "kv" },
				},
			});

			expect(result.success).toBe(true);
		});

		it("accepts a jurisdiction on D1 bindings", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					DB: { type: "d1", jurisdiction: "eu" },
				},
			});

			expect(result.success).toBe(true);
		});

		it("accepts multiple agent-memory bindings", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					MEM_1: { type: "agent-memory", namespace: "ns-1" },
					MEM_2: { type: "agent-memory", namespace: "ns-2" },
				},
			});

			expect(result.success).toBe(true);
		});

		it("accepts binding options nested under dev", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					KV: { type: "kv", dev: { remote: true } },
					HYPERDRIVE: {
						type: "hyperdrive",
						id: "hyperdrive-id",
						dev: { connectionString: "postgres://localhost/database" },
					},
					R2: {
						type: "r2",
						dev: {
							remote: false,
							experimentalS3Credentials: {
								accessKeyId: "access-key",
								secretAccessKey: "secret-key",
							},
						},
					},
				},
			});

			expect(result.success).toBe(true);
		});

		it("accepts Cloudflare Access local development configuration", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				access: {
					dev: {
						aud: "my-app-aud-tag",
						identity: { email: "user@example.com" },
					},
				},
			});

			expect(result.success).toBe(true);
		});

		it("does not require an identity in Cloudflare Access local development configuration", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				access: { dev: { aud: "my-app-aud-tag" } },
			});

			expect(result.success).toBe(true);
		});

		it("requires an audience in Cloudflare Access local development configuration", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				access: { dev: { identity: { email: "user@example.com" } } },
			});

			expect(result.success).toBe(false);
		});

		it("accepts Images URL transformations configuration", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				images: {
					urlTransformations: {
						enabled: true,
						allowedOrigins: ["images.example.com/public", "*.example.org"],
					},
				},
			});

			expect(result.success).toBe(true);
		});

		it("rejects invalid Images URL transformations configuration", ({
			expect,
		}) => {
			for (const images of [
				{ urlTransformations: {} },
				{ urlTransformations: { enabled: true, allowedOrigins: [] } },
				{ urlTransformations: { enabled: true, allowedOrigins: ["a,b"] } },
				{ urlTransformations: { enabled: true, allowedOrigins: ["*", "a"] } },
				{
					urlTransformations: {
						enabled: true,
						allowedOrigins: ["https://images.example.com"],
					},
				},
				{
					urlTransformations: {
						enabled: true,
						allowedOrigins: Array.from({ length: 11 }, (_, i) => `${i}.com`),
					},
				},
				{ urlTransformations: { enabled: true }, binding: "IMAGES" },
			]) {
				const result = WorkerConfigSchema.safeParse({ ...baseConfig, images });
				expect(result.success).toBe(false);
			}
		});

		it("rejects remote at the binding root", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: { KV: { type: "kv", remote: true } },
			});

			expect(result.success).toBe(false);
		});

		it.for([
			["ai"],
			["assets"],
			["browser"],
			["analytics-sql"],
			["images"],
			["media"],
			["stream"],
			["version-metadata"],
		] as const)("rejects two %s bindings", ([type], { expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					BINDING_1: { type },
					BINDING_2: { type },
				},
			});

			expect(result.success).toBe(false);

			if (!result.success) {
				expect(result.error.issues[0]?.message).toBe(
					`${type} bindings can only be defined once`
				);
			}
		});

		it("rejects multiple duplicate singleton types with 'and' message", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					AI_1: { type: "ai" },
					AI_2: { type: "ai" },
					ASSETS_1: { type: "assets" },
					ASSETS_2: { type: "assets" },
				},
			});

			expect(result.success).toBe(false);

			if (!result.success) {
				expect(result.error.issues[0]?.message).toBe(
					"ai and assets bindings can only be defined once"
				);
			}
		});

		it("rejects three duplicate singleton types with oxford comma", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					AI_1: { type: "ai" },
					AI_2: { type: "ai" },
					ASSETS_1: { type: "assets" },
					ASSETS_2: { type: "assets" },
					BROWSER_1: { type: "browser" },
					BROWSER_2: { type: "browser" },
				},
			});

			expect(result.success).toBe(false);

			if (!result.success) {
				expect(result.error.issues[0]?.message).toBe(
					"ai, assets, and browser bindings can only be defined once"
				);
			}
		});

		it("lists duplicates alphabetically regardless of input order", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					STREAM_1: { type: "stream" },
					STREAM_2: { type: "stream" },
					AI_1: { type: "ai" },
					AI_2: { type: "ai" },
				},
			});

			expect(result.success).toBe(false);

			if (!result.success) {
				expect(result.error.issues[0]?.message).toBe(
					"ai and stream bindings can only be defined once"
				);
			}
		});

		it("ignores non-singleton duplicates when reporting", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					AI_1: { type: "ai" },
					AI_2: { type: "ai" },
					KV_1: { type: "kv" },
					KV_2: { type: "kv" },
				},
			});

			expect(result.success).toBe(false);

			if (!result.success) {
				expect(result.error.issues[0]?.message).toBe(
					"ai bindings can only be defined once"
				);
			}
		});
	});

	describe("send-email bindings", () => {
		it.for([
			["no address restrictions", { type: "send-email" }],
			[
				"a destination address",
				{
					type: "send-email",
					destinationAddress: "destination@example.com",
				},
			],
			[
				"allowed destination addresses",
				{
					type: "send-email",
					allowedDestinationAddresses: ["destination@example.com"],
				},
			],
			[
				"sender restrictions without destination restrictions",
				{
					type: "send-email",
					allowedSenderAddresses: ["sender@example.com"],
				},
			],
			[
				"a destination address and sender restrictions",
				{
					type: "send-email",
					destinationAddress: "destination@example.com",
					allowedSenderAddresses: ["sender@example.com"],
				},
			],
			[
				"allowed destination addresses and sender restrictions",
				{
					type: "send-email",
					allowedDestinationAddresses: ["destination@example.com"],
					allowedSenderAddresses: ["sender@example.com"],
				},
			],
		] as const)("accepts %s", ([, binding], { expect }) => {
			expect(BindingSchema.safeParse(binding).success).toBe(true);
		});

		it("rejects both destination restriction forms", ({ expect }) => {
			const result = BindingSchema.safeParse({
				type: "send-email",
				destinationAddress: "destination@example.com",
				allowedDestinationAddresses: ["destination@example.com"],
			});

			expect(result.success).toBe(false);
			if (!result.success) {
				expect(result.error.issues[0]?.message).toBe(
					'"send-email" bindings cannot specify both "destinationAddress" and "allowedDestinationAddresses"'
				);
			}
		});
	});

	describe("workflow bindings", () => {
		const workflowBinding = {
			type: "workflow",
			name: "greeting",
			worker: "workflow-worker",
			exportName: "GreetingWorkflow",
		} as const;

		it("accepts a cross-Worker Workflow binding", ({ expect }) => {
			expect(BindingSchema.safeParse(workflowBinding).success).toBe(true);
		});

		it.for(["name", "worker", "exportName"] as const)(
			"requires %s",
			(field, { expect }) => {
				const binding: Record<string, unknown> = { ...workflowBinding };
				delete binding[field];

				expect(BindingSchema.safeParse(binding).success).toBe(false);
			}
		);
	});

	describe("entrypoint", () => {
		it("accepts a string entrypoint and passes it through unchanged", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				entrypoint: "./src/index.ts",
			});

			expect(result.success).toBe(true);
			if (result.success) {
				expect(result.data.entrypoint).toBe("./src/index.ts");
			}
		});

		it("rejects a namespace-like object", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				entrypoint: { default: "./src/index.ts" },
			});

			expect(result.success).toBe(false);
		});

		it("rejects a namespace object whose default is not a string", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				entrypoint: { default: 123 },
			});

			expect(result.success).toBe(false);
		});

		it("rejects a namespace object missing a default export", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				entrypoint: { other: "value" },
			});

			expect(result.success).toBe(false);
		});

		it("accepts an undefined entrypoint", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({ ...baseConfig });

			expect(result.success).toBe(true);
			if (result.success) {
				expect(result.data.entrypoint).toBeUndefined();
			}
		});
	});

	describe("unknown property rejection", () => {
		it("rejects unknown top-level keys (typo)", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				// Typo: should be `compatibilityDate`
				compatibilityDates: "2025-01-01",
			});

			expect(result.success).toBe(false);
			if (!result.success) {
				const issue = result.error.issues.find(
					(i) => i.code === "unrecognized_keys"
				);
				expect(issue).toBeDefined();
				expect(issue?.path).toEqual([]);
				expect((issue as { keys?: string[] } | undefined)?.keys).toContain(
					"compatibilityDates"
				);
			}
		});

		it("rejects a top-level `manifest` field (included in output schema only)", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				manifest: {
					type: "complete",
					mainModule: "index.js",
					modules: { "index.js": { type: "esm" } },
				},
			});

			expect(result.success).toBe(false);
			if (!result.success) {
				const issue = result.error.issues.find(
					(i) => i.code === "unrecognized_keys"
				);
				expect(issue).toBeDefined();
				expect(issue?.path).toEqual([]);
				expect((issue as { keys?: string[] } | undefined)?.keys).toContain(
					"manifest"
				);
			}
		});

		it("rejects unknown keys inside `assets`", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				assets: {
					// Typo: should be `htmlHandling`
					htmlHnadling: "none",
				},
			});

			expect(result.success).toBe(false);
			if (!result.success) {
				const issue = result.error.issues.find(
					(i) => i.code === "unrecognized_keys"
				);
				expect(issue).toBeDefined();
				expect(issue?.path).toEqual(["assets"]);
				expect((issue as { keys?: string[] } | undefined)?.keys).toContain(
					"htmlHnadling"
				);
			}
		});

		it("rejects unknown keys inside a binding", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					MY_KV: {
						type: "kv",
						// Typo: should be `id`
						idd: "abc123",
					},
				},
			});

			expect(result.success).toBe(false);
			if (!result.success) {
				const issue = result.error.issues.find(
					(i) => i.code === "unrecognized_keys"
				);
				expect(issue).toBeDefined();
				expect(issue?.path).toEqual(["env", "MY_KV"]);
				expect((issue as { keys?: string[] } | undefined)?.keys).toContain(
					"idd"
				);
			}
		});

		it("rejects unknown keys inside `observability.logs`", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				observability: {
					logs: {
						enabled: true,
						// Typo: should be `headSamplingRate`
						sampleRate: 0.5,
					},
				},
			});

			expect(result.success).toBe(false);
			if (!result.success) {
				const issue = result.error.issues.find(
					(i) => i.code === "unrecognized_keys"
				);
				expect(issue).toBeDefined();
				expect(issue?.path).toEqual(["observability", "logs"]);
				expect((issue as { keys?: string[] } | undefined)?.keys).toContain(
					"sampleRate"
				);
			}
		});

		it("accepts camelCase query string redaction configuration", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				observability: {
					enabled: true,
					redactQueryString: true,
				},
			});

			expect(result.success).toBe(true);
		});

		it("rejects snake_case query string redaction configuration", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				observability: {
					enabled: true,
					redact_query_string: true,
				},
			});

			expect(result.success).toBe(false);
		});

		it("rejects unknown keys inside a trigger", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				triggers: [
					{
						type: "scheduled",
						schedule: "0 0 * * *",
						// Typo: not a real field
						cronz: "0 0 * * *",
					},
				],
			});

			expect(result.success).toBe(false);
			if (!result.success) {
				const issue = result.error.issues.find(
					(i) => i.code === "unrecognized_keys"
				);
				expect(issue).toBeDefined();
				expect(issue?.path).toEqual(["triggers", 0]);
				expect((issue as { keys?: string[] } | undefined)?.keys).toContain(
					"cronz"
				);
			}
		});

		it("accepts a connect trigger", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				triggers: [
					{
						type: "connect",
						protocol: "tcp",
						port: 5432,
						address: "127.0.0.1",
					},
				],
			});

			expect(result.success).toBe(true);
		});

		it("accepts a UDP connect trigger", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				triggers: [
					{
						type: "connect",
						protocol: "udp",
						port: 5432,
						idleTimeoutMs: 1_000,
						maxPendingBytes: 65_536,
					},
				],
			});

			expect(result.success).toBe(true);
		});

		it("rejects UDP options on a TCP connect trigger", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				triggers: [
					{
						type: "connect",
						protocol: "tcp",
						port: 5432,
						idleTimeoutMs: 1_000,
					},
				],
			});

			expect(result.success).toBe(false);
		});

		it("rejects a connect trigger with an invalid protocol", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				triggers: [{ type: "connect", protocol: "ftp", port: 5432 }],
			});

			expect(result.success).toBe(false);
		});

		it("rejects unknown keys inside a connect trigger", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				triggers: [
					{
						type: "connect",
						protocol: "tcp",
						port: 5432,
						hostname: "127.0.0.1",
					},
				],
			});

			expect(result.success).toBe(false);
			if (!result.success) {
				const issue = result.error.issues.find(
					(i) => i.code === "unrecognized_keys"
				);
				expect(issue).toBeDefined();
				expect(issue?.path).toEqual(["triggers", 0]);
				expect((issue as { keys?: string[] } | undefined)?.keys).toContain(
					"hostname"
				);
			}
		});

		it("still accepts unknown keys on `unsafe:*` bindings (looseObject escape hatch)", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					MY_UNSAFE: {
						type: "unsafe:some-future-runtime-feature",
						unknownField: { nested: 123 },
						anotherUnknown: "ok",
					},
				},
			});

			expect(result.success).toBe(true);
		});

		it("passes the `unsafe:*` `type` through unchanged on parse", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					MY_UNSAFE: {
						type: "unsafe:ratelimit",
						namespace_id: "123",
					},
				},
			});

			expect(result.success).toBe(true);
			if (result.success) {
				const binding = result.data.env?.MY_UNSAFE as {
					type: string;
					namespace_id: string;
				};
				expect(binding.type).toBe("unsafe:ratelimit");
				expect(binding.namespace_id).toBe("123");
			}
		});

		it("rejects `unsafe:` (empty suffix)", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					MY_UNSAFE: { type: "unsafe:" },
				},
			});

			expect(result.success).toBe(false);
		});

		it("still accepts arbitrary binding names in `env` (record, not object)", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					MY_WEIRDLY_NAMED_BINDING_1234: { type: "kv" },
				},
			});

			expect(result.success).toBe(true);
		});
	});

	describe("workersDev", () => {
		const fetchTrigger = { type: "fetch", pattern: "example.com/*" } as const;

		it.for([
			["email without url", { email: true }, {}],
			["url off and email off", { url: false, email: false }, {}],
			[
				"url and email on with a fetch trigger",
				{ url: true, email: true },
				{ triggers: [fetchTrigger] },
			],
			[
				"email on without url and a non-fetch trigger",
				{ email: true },
				{ triggers: [{ type: "scheduled", schedule: "* * * * *" }] },
			],
			[
				"email on without url and empty domains",
				{ email: true },
				{ domains: [] },
			],
		] as const)("accepts %s", ([, workersDev, fields], { expect }) => {
			const result = CloudflareConfigSchema.parse({
				worker: { ...baseConfig, ...fields, workersDev },
			});
			expect(result.worker?.workersDev).toEqual(workersDev);
			expect(CloudflareConfigSchema.parse(result)).toEqual(result);
		});

		it("rejects email on with url off", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				workersDev: { url: false, email: true },
			});

			expect(result.success).toBe(false);
			expect(result.error?.issues).toEqual([
				expect.objectContaining({
					path: ["workersDev", "email"],
					message:
						'"workersDev.email" can\'t be true when "workersDev.url" is false, because the workers.dev email address needs the workers.dev URL.',
				}),
			]);
		});

		it.for([
			["a fetch trigger", { triggers: [fetchTrigger] }],
			["a domain", { domains: ["example.com"] }],
		] as const)(
			"rejects email on without url when the Worker has %s",
			([, fields], { expect }) => {
				const worker = {
					...baseConfig,
					...fields,
					workersDev: { email: true },
				};
				const message =
					'"workersDev.email" is true, but "workersDev.url" defaults to false because the Worker has fetch triggers or "domains". Set "workersDev.url" to true, because the workers.dev email address needs the workers.dev URL.';

				expect(
					CloudflareConfigSchema.safeParse({ worker }).error?.issues
				).toEqual([
					expect.objectContaining({ path: ["worker", "workersDev"], message }),
				]);
			}
		);

		it("keeps the exported WorkerConfigSchema free of refinements", ({
			expect,
		}) => {
			expect(() => WorkerConfigSchema.pick({ name: true })).not.toThrow();
		});

		it.for([
			["an unknown key", { url: true, mail: true }],
			["a non-boolean part", { email: 1 }],
		] as const)("rejects %s", ([, workersDev], { expect }) => {
			expect(
				WorkerConfigSchema.safeParse({ ...baseConfig, workersDev }).success
			).toBe(false);
		});
	});

	describe("vpc-network binding", () => {
		it("accepts a binding with `tunnelId`", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: { V: { type: "vpc-network", tunnelId: "tun-1" } },
			});

			expect(result.success).toBe(true);
		});

		it("accepts a binding with `networkId`", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: { V: { type: "vpc-network", networkId: "net-1" } },
			});

			expect(result.success).toBe(true);
		});

		it("rejects a binding with neither `tunnelId` nor `networkId`", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: { V: { type: "vpc-network" } },
			});

			expect(result.success).toBe(false);
		});

		it("rejects a binding with both `tunnelId` and `networkId`", ({
			expect,
		}) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					V: { type: "vpc-network", tunnelId: "tun-1", networkId: "net-1" },
				},
			});

			expect(result.success).toBe(false);
		});

		it("rejects unknown keys on a `vpc-network` binding", ({ expect }) => {
			const result = WorkerConfigSchema.safeParse({
				...baseConfig,
				env: {
					V: { type: "vpc-network", tunnelId: "tun-1", unknownField: "x" },
				},
			});

			expect(result.success).toBe(false);
			if (!result.success) {
				const issue = result.error.issues.find(
					(i) => i.code === "unrecognized_keys"
				);
				expect(issue).toBeDefined();
				expect((issue as { keys?: string[] } | undefined)?.keys).toContain(
					"unknownField"
				);
			}
		});
	});
});

describe("ContainerConfigSchema", () => {
	it("accepts a Container with a Dockerfile", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse(baseContainer);

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data).not.toHaveProperty("maxInstances");
		}
	});

	it("accepts a Container with an image reference", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			image: { reference: "registry.example.com/my-image:latest" },
		});

		expect(result.success).toBe(true);
	});

	it("accepts a Container with the us jurisdiction", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			constraints: { jurisdiction: "us" },
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data).toMatchObject({
				constraints: { jurisdiction: "us" },
			});
		}
	});

	it("rejects a local image reference", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			image: { localReference: "locally-built-image:latest" },
		});

		expect(result.success).toBe(false);
	});

	it("accepts all optional fields", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			image: {
				dockerfile: "./container/Dockerfile",
				buildContext: "./container",
				buildVars: { NODE_VERSION: "24" },
			},
			maxInstances: 10,
			instanceType: { vcpu: 2, memoryMib: 4096, diskMb: 20_000 },
			schedulingPolicy: "regional",
			ssh: { enabled: true, port: 2222 },
			authorizedKeys: [{ name: "developer", publicKey: "ssh-ed25519 AAAA" }],
			constraints: {
				regions: ["ENAM", "WEUR", "APAC"],
				jurisdiction: "eu",
			},
			rollout: {
				kind: "full-manual",
				stepPercentage: [10, 50, 100],
				activeGracePeriod: 300,
			},
			observability: {
				enabled: true,
				logs: { enabled: true },
				targetInstancePercentage: 25,
			},
			unsafe: { experimentalFeature: true },
		});

		expect(result.success).toBe(true);
	});

	it.for(["name", "image"] as const)("requires %s", (field, { expect }) => {
		const { [field]: _omitted, ...container } = baseContainer;
		const result = ContainerConfigSchema.safeParse(container);

		expect(result.success).toBe(false);
	});

	it("rejects an empty name", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			name: "",
		});

		expect(result.success).toBe(false);
	});

	it("accepts a Durable Object Container", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			name: "durable-object-container",
			schedulingPolicy: "durable-object",
			images: {
				primary: { dockerfile: "./Dockerfile" },
				fallback: { reference: "registry.example.com/fallback:latest" },
			},
		});

		expect(result.success).toBe(true);
	});

	it("accepts image jurisdictions for a Durable Object Container", ({
		expect,
	}) => {
		const result = ContainerConfigSchema.safeParse({
			name: "durable-object-container",
			schedulingPolicy: "durable-object",
			images: {
				primary: { dockerfile: "./Dockerfile", jurisdictions: ["fedramp"] },
				eu: { dockerfile: "./Dockerfile", jurisdictions: ["eu"] },
				us: { dockerfile: "./Dockerfile", jurisdictions: ["us"] },
				retail: { dockerfile: "./Dockerfile", jurisdictions: ["retail"] },
				multiple: {
					dockerfile: "./Dockerfile",
					jurisdictions: ["retail", "eu", "fedramp", "us"],
				},
				fallback: {
					reference: "frm.registry.cloudflare.com/account/fallback@sha256:abc",
					jurisdictions: ["fedramp"],
				},
				shared: {
					reference: "account/shared@sha256:abc",
					jurisdictions: ["eu", "us"],
				},
			},
		});

		expect(result.success).toBe(true);
	});

	it.for([
		{ jurisdictions: [] },
		{ jurisdictions: ["fedramp", "fedramp"] },
		{ jurisdictions: ["eu", "us", "eu"] },
		{ jurisdictions: ["ca"] },
		{ jurisdictions: "fedramp" },
	])(
		"rejects invalid image jurisdictions for a Durable Object Container: $jurisdictions",
		({ jurisdictions }, { expect }) => {
			const result = ContainerConfigSchema.safeParse({
				name: "durable-object-container",
				schedulingPolicy: "durable-object",
				images: { primary: { dockerfile: "./Dockerfile", jurisdictions } },
			});

			expect(result.success).toBe(false);
		}
	);

	it("rejects image jurisdictions for a standard Container", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			image: { dockerfile: "./Dockerfile", jurisdictions: ["fedramp"] },
		});

		expect(result.success).toBe(false);
	});

	it("accepts a Durable Object Container without images", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			name: "durable-object-container",
			schedulingPolicy: "durable-object",
		});

		expect(result.success).toBe(true);
	});

	it("accepts application-wide observability for a Durable Object Container", ({
		expect,
	}) => {
		const result = ContainerConfigSchema.safeParse({
			name: "durable-object-container",
			schedulingPolicy: "durable-object",
			observability: { enabled: true, logs: { enabled: true } },
		});

		expect(result.success).toBe(true);
	});

	it("accepts SSH settings for a Durable Object Container", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			name: "durable-object-container",
			schedulingPolicy: "durable-object",
			ssh: { enabled: true, port: 2222 },
			authorizedKeys: [{ name: "developer", publicKey: "ssh-ed25519 AAAA" }],
		});

		expect(result.success).toBe(true);
	});

	it.for([{ targetInstancePercentage: 50 }, { targetInstanceCount: 2 }])(
		"rejects observability instance targeting for a Durable Object Container: %o",
		(observability, { expect }) => {
			const result = ContainerConfigSchema.safeParse({
				name: "durable-object-container",
				schedulingPolicy: "durable-object",
				observability,
			});

			expect(result.success).toBe(false);
		}
	);

	it("rejects Docker build fields without a Dockerfile", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			image: {
				reference: "registry.example.com/my-image:latest",
				buildContext: ".",
			},
		});

		expect(result.success).toBe(false);
	});

	it.for([
		{ description: "Dockerfile path", image: { dockerfile: "" } },
		{ description: "image reference", image: { reference: "" } },
	])("rejects an empty $description", ({ image }, { expect }) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			image,
		});

		expect(result.success).toBe(false);
	});

	it.for([-1, 1.5])(
		"rejects maxInstances of %s",
		(maxInstances, { expect }) => {
			const result = ContainerConfigSchema.safeParse({
				...baseContainer,
				maxInstances,
			});

			expect(result.success).toBe(false);
		}
	);

	it.for([
		["vcpu", 0.0624],
		["memoryMib", -1],
		["diskMb", -1],
	] as const)(
		"rejects an invalid custom instance type %s",
		([field, value], { expect }) => {
			const result = ContainerConfigSchema.safeParse({
				...baseContainer,
				instanceType: { [field]: value },
			});

			expect(result.success).toBe(false);
		}
	);

	it.for([-1, 0, 1.5, 65_536])(
		"rejects an SSH port of %s",
		(port, { expect }) => {
			const result = ContainerConfigSchema.safeParse({
				...baseContainer,
				ssh: { enabled: true, port },
			});

			expect(result.success).toBe(false);
		}
	);

	it("rejects an unsupported rollout step percentage", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			rollout: { stepPercentage: 15 },
		});

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0]?.path).toEqual([
				"rollout",
				"stepPercentage",
			]);
		}
	});

	it.for([5, 10, 20, 25, 50, 100])(
		"accepts a rollout step percentage of %s",
		(stepPercentage, { expect }) => {
			const result = ContainerConfigSchema.safeParse({
				...baseContainer,
				rollout: { stepPercentage },
			});

			expect(result.success).toBe(true);
		}
	);

	it.for([
		{
			description: "empty",
			stepPercentage: [],
			path: ["rollout", "stepPercentage"],
		},
		{
			description: "out of range",
			stepPercentage: [5, 100],
			path: ["rollout", "stepPercentage", 0],
		},
		{
			description: "descending",
			stepPercentage: [50, 10, 100],
			path: ["rollout", "stepPercentage", 1],
		},
		{
			description: "not completed",
			stepPercentage: [10, 50],
			path: ["rollout", "stepPercentage", 1],
		},
	])(
		"rejects a $description rollout plan",
		({ stepPercentage, path }, { expect }) => {
			const result = ContainerConfigSchema.safeParse({
				...baseContainer,
				rollout: { stepPercentage },
			});

			expect(result.success).toBe(false);
			if (!result.success) {
				expect(result.error.issues.map((issue) => issue.path)).toContainEqual(
					path
				);
			}
		}
	);

	it("rejects more rollout steps than maximum instances", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			maxInstances: 2,
			rollout: { stepPercentage: [10, 50, 100] },
		});

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues[0]?.path).toEqual([
				"rollout",
				"stepPercentage",
			]);
		}
	});

	it("rejects a negative rollout active grace period", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			rollout: { activeGracePeriod: -1 },
		});

		expect(result.success).toBe(false);
	});

	it.for([
		{ targetInstancePercentage: -1 },
		{ targetInstancePercentage: 101 },
		{ targetInstanceCount: -1 },
		{ targetInstanceCount: 1.5 },
	])(
		"rejects an invalid observability target: %o",
		(observability, { expect }) => {
			const result = ContainerConfigSchema.safeParse({
				...baseContainer,
				observability,
			});

			expect(result.success).toBe(false);
		}
	);

	it.for([{ targetInstancePercentage: 100 }, { targetInstanceCount: 0 }])(
		"accepts an observability target boundary: %o",
		(observability, { expect }) => {
			const result = ContainerConfigSchema.safeParse({
				...baseContainer,
				observability,
			});

			expect(result.success).toBe(true);
		}
	);

	it("rejects both observability targets together", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			observability: {
				targetInstancePercentage: 50,
				targetInstanceCount: 2,
			},
		});

		expect(result.success).toBe(false);
	});

	it("rejects standard Container fields with durable-object scheduling", ({
		expect,
	}) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			schedulingPolicy: "durable-object",
		});

		expect(result.success).toBe(false);
	});

	it("rejects unsupported enum values", ({ expect }) => {
		const result = ContainerConfigSchema.safeParse({
			...baseContainer,
			instanceType: "standard",
			schedulingPolicy: "random",
		});

		expect(result.success).toBe(false);
	});
});

describe("BuildOutputContainerConfigSchema", () => {
	it("accepts a Container with the us jurisdiction", ({ expect }) => {
		const result = BuildOutputContainerConfigSchema.safeParse({
			...baseOutputContainer,
			image: { reference: "registry.example.com/my-image:digest" },
			constraints: { jurisdiction: "us" },
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data).toMatchObject({
				constraints: { jurisdiction: "us" },
			});
		}
	});

	it.for([
		{ reference: "registry.example.com/my-image:digest" },
		{ localReference: "locally-built-image:latest" },
	])("accepts a built image reference: %o", (image, { expect }) => {
		const result = BuildOutputContainerConfigSchema.safeParse({
			...baseOutputContainer,
			image,
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data).not.toHaveProperty("maxInstances");
		}
	});

	it("rejects a Dockerfile that has not been built", ({ expect }) => {
		const result =
			BuildOutputContainerConfigSchema.safeParse(baseOutputContainer);

		expect(result.success).toBe(false);
	});

	it.for([{ reference: "" }, { localReference: "" }])(
		"rejects an empty image reference: %o",
		(image, { expect }) => {
			const result = BuildOutputContainerConfigSchema.safeParse({
				...baseOutputContainer,
				image,
			});

			expect(result.success).toBe(false);
		}
	);

	it("rejects both image reference types together", ({ expect }) => {
		const result = BuildOutputContainerConfigSchema.safeParse({
			...baseOutputContainer,
			image: {
				reference: "registry.example.com/my-image:digest",
				localReference: "locally-built-image:latest",
			},
		});

		expect(result.success).toBe(false);
	});

	it("accepts built Durable Object Container images", ({ expect }) => {
		const result = BuildOutputContainerConfigSchema.safeParse({
			name: "durable-object-container",
			schedulingPolicy: "durable-object",
			images: {
				primary: { reference: "registry.example.com/primary:digest" },
				local: { localReference: "locally-built-fallback:latest" },
			},
		});

		expect(result.success).toBe(true);
	});

	it("preserves image jurisdictions for a Durable Object Container", ({
		expect,
	}) => {
		const container = {
			name: "durable-object-container",
			schedulingPolicy: "durable-object",
			images: {
				primary: {
					reference: "frm.registry.cloudflare.com/account/primary@sha256:abc",
					jurisdictions: ["fedramp"],
				},
				local: {
					localReference: "locally-built:latest",
					jurisdictions: ["retail", "fedramp"],
				},
			},
		};
		const result = BuildOutputContainerConfigSchema.safeParse(container);

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data).toEqual(container);
		}
	});

	it("preserves SSH settings for a Durable Object Container", ({ expect }) => {
		const container = {
			name: "durable-object-container",
			schedulingPolicy: "durable-object",
			ssh: { enabled: true },
			authorizedKeys: [{ name: "developer", publicKey: "ssh-ed25519 AAAA" }],
		};
		const result = BuildOutputContainerConfigSchema.safeParse(container);

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data).toEqual(container);
		}
	});

	it("rejects unbuilt Durable Object Container images", ({ expect }) => {
		const result = BuildOutputContainerConfigSchema.safeParse({
			name: "durable-object-container",
			schedulingPolicy: "durable-object",
			images: { primary: { dockerfile: "./Dockerfile" } },
		});

		expect(result.success).toBe(false);
	});

	it("validates rollout steps against maximum instances", ({ expect }) => {
		const result = BuildOutputContainerConfigSchema.safeParse({
			...baseOutputContainer,
			image: { reference: "registry.example.com/my-image:digest" },
			maxInstances: 2,
			rollout: { stepPercentage: [10, 50, 100] },
		});

		expect(result.success).toBe(false);
	});

	it("rejects invalid custom instance resources", ({ expect }) => {
		const result = BuildOutputContainerConfigSchema.safeParse({
			...baseOutputContainer,
			image: { reference: "registry.example.com/my-image:digest" },
			instanceType: { vcpu: 0, memoryMib: -1, diskMb: -1 },
		});

		expect(result.success).toBe(false);
	});

	it("rejects invalid observability targets", ({ expect }) => {
		const result = BuildOutputContainerConfigSchema.safeParse({
			...baseOutputContainer,
			image: { reference: "registry.example.com/my-image:digest" },
			observability: { targetInstancePercentage: 101 },
		});

		expect(result.success).toBe(false);
	});
});

describe("BuildOutputWorkerConfigSchema", () => {
	it("accepts a config without manifest (assets-only mode)", ({ expect }) => {
		const result = BuildOutputWorkerConfigSchema.safeParse({
			...baseOutputConfig,
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.manifest).toBeUndefined();
		}
	});

	it("accepts a config with a valid complete manifest", ({ expect }) => {
		const result = BuildOutputWorkerConfigSchema.safeParse({
			...baseOutputConfig,
			manifest: {
				type: "complete",
				mainModule: "index.js",
				modules: {
					"index.js": { type: "esm" },
					"data.bin": { type: "data" },
				},
			},
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.manifest?.mainModule).toBe("index.js");
		}
	});

	it("accepts a partial manifest that omits its main module from modules.manifest", ({
		expect,
	}) => {
		const result = BuildOutputWorkerConfigSchema.safeParse({
			...baseOutputConfig,
			manifest: {
				type: "partial",
				mainModule: "index.js",
				modules: { "other.js": { type: "cjs" } },
			},
		});

		expect(result.success).toBe(true);
	});

	it("rejects a partial manifest that includes its main module in modules.manifest", ({
		expect,
	}) => {
		const result = BuildOutputWorkerConfigSchema.safeParse({
			...baseOutputConfig,
			manifest: {
				type: "partial",
				mainModule: "index.js",
				modules: { "index.js": { type: "esm" } },
			},
		});

		expect(result.success).toBe(false);
	});

	it("rejects an entrypoint field (included in input schema only)", ({
		expect,
	}) => {
		const result = BuildOutputWorkerConfigSchema.safeParse({
			...baseOutputConfig,
			entrypoint: "./src/index.ts",
		});

		expect(result.success).toBe(false);
	});

	it("rejects a manifest with an unknown module type", ({ expect }) => {
		const result = BuildOutputWorkerConfigSchema.safeParse({
			...baseOutputConfig,
			manifest: {
				type: "complete",
				mainModule: "index.js",
				modules: {
					"index.js": { type: "bogus-type" },
				},
			},
		});

		expect(result.success).toBe(false);
	});

	it("rejects a manifest without mainModule", ({ expect }) => {
		const result = BuildOutputWorkerConfigSchema.safeParse({
			...baseOutputConfig,
			manifest: {
				type: "complete",
				modules: { "index.js": { type: "esm" } },
			},
		});

		expect(result.success).toBe(false);
	});

	it("rejects a complete manifest that does not include its main module", ({
		expect,
	}) => {
		const result = BuildOutputWorkerConfigSchema.safeParse({
			...baseOutputConfig,
			manifest: {
				type: "complete",
				mainModule: "index.js",
				modules: {},
			},
		});

		expect(result.success).toBe(false);
	});

	it("rejects a manifest module entry with unknown keys", ({ expect }) => {
		const result = BuildOutputWorkerConfigSchema.safeParse({
			...baseOutputConfig,
			manifest: {
				type: "complete",
				mainModule: "index.js",
				modules: {
					"index.js": { type: "esm", extra: "field" },
				},
			},
		});

		expect(result.success).toBe(false);
	});
});

describe("CloudflareConfigSchema", () => {
	it("accepts settings without a Worker or Containers", ({ expect }) => {
		const result = CloudflareConfigSchema.safeParse({
			accountId: "account-id",
			complianceRegion: "public",
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.worker).toBeUndefined();
			expect(result.data.containers).toBeUndefined();
		}
	});

	it("accepts a Container without a Worker", ({ expect }) => {
		const result = CloudflareConfigSchema.safeParse({
			containers: [baseContainer],
		});

		expect(result.success).toBe(true);
	});

	it("accepts resolved Container links and unlinked Containers", ({
		expect,
	}) => {
		const result = CloudflareConfigSchema.safeParse({
			worker: {
				...baseConfig,
				exports: {
					Api: {
						type: "durable-object",
						storage: "sqlite",
						container: "my-container",
					},
				},
			},
			containers: [baseContainer, { ...baseContainer, name: "unlinked" }],
		});

		expect(result.success).toBe(true);
	});

	it("rejects duplicate Container names without a Worker", ({ expect }) => {
		const result = CloudflareConfigSchema.safeParse({
			containers: [baseContainer, { ...baseContainer }],
		});

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues).toContainEqual(
				expect.objectContaining({
					path: ["containers", 1, "name"],
					message: expect.stringContaining("Container names must be unique"),
				})
			);
		}
	});

	it("rejects references to missing Containers", ({ expect }) => {
		const result = CloudflareConfigSchema.safeParse({
			worker: {
				...baseConfig,
				exports: {
					Api: {
						type: "durable-object",
						storage: "sqlite",
						container: "missing",
					},
				},
			},
			containers: [baseContainer],
		});

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues).toContainEqual(
				expect.objectContaining({
					path: ["worker", "exports", "Api", "container"],
					message:
						'The referenced Container "missing" is not included in the `containers` array.',
				})
			);
		}
	});

	it("rejects multiple Durable Objects linked to the same Container", ({
		expect,
	}) => {
		const result = CloudflareConfigSchema.safeParse({
			worker: {
				...baseConfig,
				exports: {
					Api: {
						type: "durable-object",
						storage: "sqlite",
						container: "my-container",
					},
					Other: {
						type: "durable-object",
						storage: "sqlite",
						container: "my-container",
					},
				},
			},
			containers: [baseContainer],
		});

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues).toContainEqual(
				expect.objectContaining({
					path: ["worker", "exports", "Other", "container"],
					message: expect.stringContaining(
						"already referenced by `worker.exports.Api`"
					),
				})
			);
		}
	});
});

describe("SettingsSchema", () => {
	it("accepts a minimal settings config", ({ expect }) => {
		const result = SettingsSchema.safeParse({});

		expect(result.success).toBe(true);
	});

	it("accepts accountId and complianceRegion", ({ expect }) => {
		const result = SettingsSchema.safeParse({
			accountId: "acc-123",
			complianceRegion: "fedramp-high",
		});

		expect(result.success).toBe(true);
	});

	it("strips fields outside the account settings", ({ expect }) => {
		const result = SettingsSchema.safeParse({
			accountId: "acc-123",
			name: "my-worker",
			mode: "staging",
		});

		expect(result).toEqual({
			success: true,
			data: { accountId: "acc-123" },
		});
	});
});

describe("BuildOutputRootConfigSchema", () => {
	it("accepts settings, build context and a producer", ({ expect }) => {
		const result = BuildOutputRootConfigSchema.safeParse({
			producer: { name: "@cloudflare/vite-plugin", version: "2.3.0" },
			settings: { accountId: "acc-123", complianceRegion: "public" },
			buildContext: { isPreview: false, mode: "staging" },
		});

		expect(result.success).toBe(true);
	});

	it("accepts no settings, no producer and no mode", ({ expect }) => {
		const result = BuildOutputRootConfigSchema.safeParse({
			buildContext: { isPreview: false },
		});

		expect(result.success).toBe(true);
	});

	it("rejects settings at the top level", ({ expect }) => {
		const result = BuildOutputRootConfigSchema.safeParse({
			accountId: "acc-123",
			buildContext: { isPreview: false },
		});

		expect(result.success).toBe(false);
	});

	it("rejects unknown settings", ({ expect }) => {
		const result = BuildOutputRootConfigSchema.safeParse({
			settings: { name: "my-worker" },
			buildContext: { isPreview: false },
		});

		expect(result.success).toBe(false);
	});

	it.for([
		{ name: "@cloudflare/vite-plugin" },
		{ name: "@cloudflare/vite-plugin", version: 2 },
		{ name: "@cloudflare/vite-plugin", version: "2.3.0", url: "x" },
	])("rejects an invalid producer %o", (producer, { expect }) => {
		const result = BuildOutputRootConfigSchema.safeParse({
			producer,
			buildContext: { isPreview: false },
		});

		expect(result.success).toBe(false);
	});

	it("requires build context", ({ expect }) => {
		const result = BuildOutputRootConfigSchema.safeParse({});

		expect(result.success).toBe(false);
	});

	it("requires Preview intent", ({ expect }) => {
		const result = BuildOutputRootConfigSchema.safeParse({
			buildContext: {},
		});

		expect(result.success).toBe(false);
	});

	it("rejects a non-string mode", ({ expect }) => {
		const result = BuildOutputRootConfigSchema.safeParse({
			buildContext: { isPreview: false, mode: 123 },
		});

		expect(result.success).toBe(false);
	});

	it("rejects unknown fields", ({ expect }) => {
		const result = BuildOutputRootConfigSchema.safeParse({
			buildContext: { isPreview: false, mode: "staging" },
			name: "my-worker",
		});

		expect(result.success).toBe(false);
	});
});

describe("ExportSchema", () => {
	function parseExports(exports: unknown) {
		return WorkerConfigSchema.safeParse({ ...baseConfig, exports });
	}

	it("accepts `container` on a live durable-object export", ({ expect }) => {
		const result = parseExports({
			MyDO: {
				type: "durable-object",
				storage: "sqlite",
				container: "my-container",
			},
		});

		expect(result.success).toBe(true);
	});

	it("accepts `container` on an expecting-transfer export", ({ expect }) => {
		const result = parseExports({
			Incoming: {
				type: "durable-object",
				state: "expecting-transfer",
				storage: "sqlite",
				transferFrom: "source-worker",
				container: "my-container",
			},
		});

		expect(result.success).toBe(true);
	});

	it("rejects `container` on a tombstone", ({ expect }) => {
		const result = parseExports({
			OldDO: {
				type: "durable-object",
				state: "deleted",
				container: "my-container",
			},
		});

		expect(result.success).toBe(false);
	});

	it("rejects a non-string `container`", ({ expect }) => {
		const result = parseExports({
			MyDO: { type: "durable-object", storage: "sqlite", container: 1 },
		});

		expect(result.success).toBe(false);
	});

	it("rejects `container` on a legacy-kv export", ({ expect }) => {
		const result = parseExports({
			MyDO: {
				type: "durable-object",
				storage: "legacy-kv",
				container: "my-container",
			},
		});

		expect(result.success).toBe(false);
	});

	it("rejects `container` on a legacy-kv expecting-transfer export", ({
		expect,
	}) => {
		const result = parseExports({
			Incoming: {
				type: "durable-object",
				state: "expecting-transfer",
				storage: "legacy-kv",
				transferFrom: "source-worker",
				container: "my-container",
			},
		});

		expect(result.success).toBe(false);
	});

	it("still accepts a legacy-kv export without a container", ({ expect }) => {
		const result = parseExports({
			MyDO: { type: "durable-object", storage: "legacy-kv" },
		});

		expect(result.success).toBe(true);
	});

	it("accepts a workflow export", ({ expect }) => {
		const result = parseExports({
			GreetingWorkflow: exportConfig.workflow({ name: "greeting" }),
			BatchWorkflow: exportConfig.workflow({
				name: "batch",
				limits: { steps: 10 },
			}),
		});

		expect(result.success).toBe(true);
		expect(result.data?.exports).toEqual({
			GreetingWorkflow: { type: "workflow", name: "greeting" },
			BatchWorkflow: { type: "workflow", name: "batch", limits: { steps: 10 } },
		});
	});

	it("accepts every Workflow setting on a workflow export", ({ expect }) => {
		const scheduled = exportConfig.workflow({
			name: "scheduled",
			limits: { steps: 10 },
			concurrency: { limit: 2 },
			schedules: ["0 * * * *"],
			defaultRetention: {
				successRetention: "3 days",
				errorRetention: 86_400_000,
			},
			jurisdiction: "eu",
		});
		const result = parseExports({ ScheduledWorkflow: scheduled });

		expect(result.success).toBe(true);
		expect(result.data?.exports).toEqual({ ScheduledWorkflow: scheduled });
	});

	it("rejects invalid Workflow settings on a workflow export", ({ expect }) => {
		for (const settings of [
			{ schedules: "" },
			{ schedules: [] },
			{ schedules: [""] },
			{ concurrency: { limit: 0 } },
			{ defaultRetention: { successRetention: -1 } },
			{ defaultRetention: { errorRetention: "" } },
			{ jurisdiction: "fedramp-high" },
		]) {
			const result = parseExports({
				GreetingWorkflow: { type: "workflow", name: "greeting", ...settings },
			});

			expect(result.success).toBe(false);
		}
	});

	it("rejects a workflow export without a name", ({ expect }) => {
		const result = parseExports({
			GreetingWorkflow: { type: "workflow" },
		});

		expect(result.success).toBe(false);
	});

	it("rejects a workflow step limit that is not a positive integer", ({
		expect,
	}) => {
		for (const steps of [0, -1, 1.5]) {
			const result = parseExports({
				GreetingWorkflow: {
					type: "workflow",
					name: "greeting",
					limits: { steps },
				},
			});

			expect(result.success).toBe(false);
		}
	});

	it("rejects Durable Object fields on a workflow export", ({ expect }) => {
		const result = parseExports({
			GreetingWorkflow: {
				type: "workflow",
				name: "greeting",
				storage: "sqlite",
			},
		});

		expect(result.success).toBe(false);
	});

	// Containers require the SQLite storage engine. The check below is the type
	// half of that rule: `tsc` checks this body (it is never called), so a missing
	// error fails `check:type` via the unused `@ts-expect-error` directives.
	it("forbids `container` on a legacy-kv export at the type level", ({
		expect,
	}) => {
		function typeAssertions() {
			exportConfig.durableObject({
				storage: "legacy-kv",
				// @ts-expect-error `container` requires `storage: "sqlite"`
				container: baseContainer,
			});

			exportConfig.durableObject({
				state: "expecting-transfer",
				storage: "legacy-kv",
				transferFrom: "source-worker",
				// @ts-expect-error `container` requires `storage: "sqlite"`
				container: baseContainer,
			});

			const _exports: NonNullable<ParsedWorkerConfig["exports"]> = {
				MyDO: {
					type: "durable-object",
					storage: "legacy-kv",
					// @ts-expect-error `container` requires `storage: "sqlite"`
					container: "my-container",
				},
			};

			// The permitted combinations must still compile.
			exportConfig.durableObject({
				storage: "sqlite",
				container: baseContainer,
			});
			exportConfig.durableObject({ storage: "legacy-kv" });
			exportConfig.durableObject({
				state: "expecting-transfer",
				storage: "sqlite",
				transferFrom: "source-worker",
				container: baseContainer,
			});
			exportConfig.durableObject({
				state: "expecting-transfer",
				storage: "legacy-kv",
				transferFrom: "source-worker",
			});

			return _exports;
		}

		expect(typeAssertions).toBeTypeOf("function");
	});
});

describe("oidc-token bindings", () => {
	it.for([
		["a URL", "https://api.example.com"],
		["a URI", "api://token-exchange"],
		["2,048 characters", "a".repeat(2048)],
	])("accepts an audience of %s", ([, audience], { expect }) => {
		expect(
			BindingSchema.safeParse({ type: "oidc-token", audience }).success
		).toBe(true);
	});

	it.for([
		["empty", ""],
		["with a space", "has space"],
		["with a tab", "tab\there"],
		["of 2,049 characters", "a".repeat(2049)],
		["with non-ASCII characters", "café"],
	])("rejects an audience %s", ([, audience], { expect }) => {
		expect(
			BindingSchema.safeParse({ type: "oidc-token", audience }).success
		).toBe(false);
	});

	it("rejects an alg other than ES256 or RS256", ({ expect }) => {
		expect(
			BindingSchema.safeParse({
				type: "oidc-token",
				audience: "https://api.example.com",
				alg: "HS256",
			}).success
		).toBe(false);
	});
});

describe("otlp bindings", () => {
	it("accepts a binding with only a type", ({ expect }) => {
		expect(BindingSchema.safeParse({ type: "otlp" }).success).toBe(true);
	});

	it("accepts dev.remote", ({ expect }) => {
		expect(
			BindingSchema.safeParse({ type: "otlp", dev: { remote: true } }).success
		).toBe(true);
	});

	it("rejects unknown fields", ({ expect }) => {
		expect(
			BindingSchema.safeParse({ type: "otlp", endpoint: "https://example.com" })
				.success
		).toBe(false);
	});

	it("rejects more than one otlp binding on a Worker", ({ expect }) => {
		const result = WorkerConfigSchema.safeParse({
			...baseConfig,
			env: { OTLP: { type: "otlp" }, OTHER_OTLP: { type: "otlp" } },
		});

		expect(result.success).toBe(false);
	});
});

describe("federated credential bindings", () => {
	const valid = {
		aws: {
			type: "federated-credential",
			provider: "aws",
			roleArn: "arn:aws:iam::123456789012:role/orders-worker",
			region: "eu-west-1",
		},
		gcp: {
			type: "federated-credential",
			provider: "gcp",
			workloadIdentityProvider:
				"projects/123/locations/global/workloadIdentityPools/workers/providers/cloudflare",
			serviceAccount: "vertex@my-project.iam.gserviceaccount.com",
			scopes: ["https://www.googleapis.com/auth/cloud-platform"],
			subject: "admin@example.com",
		},
		cloudRun: {
			type: "federated-credential",
			provider: "gcp",
			workloadIdentityProvider:
				"projects/123/locations/global/workloadIdentityPools/workers/providers/cloudflare",
			serviceAccount: "orders@my-project.iam.gserviceaccount.com",
			targetUrl: "https://orders-123.us-central1.run.app",
		},
		anthropic: {
			type: "federated-credential",
			provider: "anthropic",
			organizationId: "6b1f7c2e-8d3a-4f5b-9c0d-1e2f3a4b5c6d",
			federationRuleId: "fdrl_01AbCdEfGh",
			serviceAccountId: "svac_01AbCdEfGh",
			workspaceId: "wrkspc_01AbCdEfGh",
			audience: "https://api.anthropic.com",
		},
		openai: {
			type: "federated-credential",
			provider: "openai",
			identityProviderId: "idp_abc123",
			serviceAccountId: "svcacct_abc123",
		},
	};

	it.for(Object.entries(valid))(
		"accepts a %s credential",
		([, binding], { expect }) => {
			expect(BindingSchema.safeParse(binding).success).toBe(true);
		}
	);

	it.for(Object.entries(valid))(
		"accepts a %s credential that's remote in development",
		([, binding], { expect }) => {
			expect(
				BindingSchema.safeParse({ ...binding, dev: { remote: true } }).success
			).toBe(true);
		}
	);

	it.for([
		["an AWS credential without a region", { ...valid.aws, region: undefined }],
		["a GCP subject without scopes", { ...valid.gcp, scopes: undefined }],
		["GCP scopes that aren't a list", { ...valid.gcp, scopes: "x" }],
		[
			"an Anthropic credential without a rule ID",
			{ ...valid.anthropic, federationRuleId: undefined },
		],
		["an audience that isn't a string", { ...valid.openai, audience: 1 }],
		[
			"another provider's field",
			{ ...valid.aws, serviceAccount: "x@y.iam.gserviceaccount.com" },
		],
		["an unknown provider", { ...valid.aws, provider: "azure" }],
		[
			"a Cloud Run URL without a service account",
			{ ...valid.cloudRun, serviceAccount: undefined },
		],
		[
			"a Cloud Run URL with scopes",
			{
				...valid.cloudRun,
				scopes: ["https://www.googleapis.com/auth/cloud-platform"],
			},
		],
		[
			"a Cloud Run URL with a subject",
			{ ...valid.cloudRun, subject: "admin@example.com" },
		],
		[
			"a Cloud Run URL on another provider",
			{ ...valid.aws, targetUrl: "https://orders-123.us-central1.run.app" },
		],
		["no provider", { ...valid.aws, provider: undefined }],
		["a remote setting outside dev", { ...valid.aws, remote: true }],
	])("rejects %s", ([, binding], { expect }) => {
		expect(BindingSchema.safeParse(binding).success).toBe(false);
	});
});
