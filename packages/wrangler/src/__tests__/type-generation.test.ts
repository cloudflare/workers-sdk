import * as fs from "node:fs";
import { getRuntimeHeader } from "@cloudflare/runtime-types";
import { removeDirSync } from "@cloudflare/workers-utils";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
import {
	createProgram,
	flattenDiagnosticMessageText,
	getPreEmitDiagnostics,
} from "typescript";
import { afterAll, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { version as workerdVersion } from "workerd";
import { experimental_generateTypes } from "../api";
import { readConfig } from "../config";
import { getEntry } from "../deployment-bundle/entry";
import {
	constructTSModuleGlob,
	constructTypeKey,
	escapeTypeScriptString,
	generateImportSpecifier,
	isValidIdentifier,
} from "../type-generation";
import {
	ENV_HEADER_COMMENT_PREFIX,
	checkTypesDiff,
	getEnvHeader,
	throwMissingBindingError,
	toEnvInterfaceName,
	TOP_LEVEL_ENV_NAME,
	toPascalCase,
	validateEnvInterfaceNames,
} from "../type-generation/helpers";
import * as generateRuntime from "../type-generation/runtime";
import { dedent } from "../utils/dedent";
import { mockAccountId, mockApiToken } from "./helpers/mock-account-id";
import { mockConsoleMethods } from "./helpers/mock-console";
import { createFetchResult, msw } from "./helpers/msw";
import { runWrangler } from "./helpers/run-wrangler";
import type { EnvironmentNonInheritable } from "@cloudflare/workers-utils/config";
import type { MockInstance } from "vitest";

describe("isValidIdentifier", () => {
	it("should return true for valid identifiers", ({ expect }) => {
		expect(isValidIdentifier("valid")).toBe(true);
		expect(isValidIdentifier("valid123")).toBe(true);
		expect(isValidIdentifier("valid_123")).toBe(true);
		expect(isValidIdentifier("valid_123_")).toBe(true);
		expect(isValidIdentifier("_valid_123_")).toBe(true);
		expect(isValidIdentifier("_valid_123_")).toBe(true);
		expect(isValidIdentifier("$valid")).toBe(true);
		expect(isValidIdentifier("$valid$")).toBe(true);
	});

	it("should return false for invalid identifiers", ({ expect }) => {
		expect(isValidIdentifier("123invalid")).toBe(false);
		expect(isValidIdentifier("invalid-123")).toBe(false);
		expect(isValidIdentifier("invalid 123")).toBe(false);
	});
});

describe("escapeTypeScriptString", () => {
	it("should escape special characters", ({ expect }) => {
		expect(escapeTypeScriptString("normal")).toBe("normal");
		expect(escapeTypeScriptString('with"quotes')).toBe('with\\"quotes');
		expect(escapeTypeScriptString("with\\backslash")).toBe("with\\\\backslash");
		expect(escapeTypeScriptString("with\nnewline")).toBe("with\\nnewline");
		expect(escapeTypeScriptString("with\rcarriage")).toBe("with\\rcarriage");
		expect(escapeTypeScriptString("with\ttab")).toBe("with\\ttab");
		expect(escapeTypeScriptString('all"\\special\n\r\t')).toBe(
			'all\\"\\\\special\\n\\r\\t'
		);
	});
});

describe("constructTypeKey", () => {
	it("should return a valid type key", ({ expect }) => {
		expect(constructTypeKey("valid")).toBe("valid");
		expect(constructTypeKey("valid123")).toBe("valid123");
		expect(constructTypeKey("valid_123")).toBe("valid_123");
		expect(constructTypeKey("valid_123_")).toBe("valid_123_");
		expect(constructTypeKey("_valid_123_")).toBe("_valid_123_");
		expect(constructTypeKey("_valid_123_")).toBe("_valid_123_");
		expect(constructTypeKey("$valid")).toBe("$valid");
		expect(constructTypeKey("$valid$")).toBe("$valid$");

		expect(constructTypeKey("123invalid")).toBe('"123invalid"');
		expect(constructTypeKey("invalid-123")).toBe('"invalid-123"');
		expect(constructTypeKey("invalid 123")).toBe('"invalid 123"');
	});

	it("should escape special characters in quoted keys", ({ expect }) => {
		expect(constructTypeKey('key"with"quotes')).toBe('"key\\"with\\"quotes"');
		expect(constructTypeKey("key\nwith\nnewlines")).toBe(
			'"key\\nwith\\nnewlines"'
		);
		expect(constructTypeKey("key\\with\\backslash")).toBe(
			'"key\\\\with\\\\backslash"'
		);
	});
});

describe("constructTSModuleGlob() should return a valid TS glob ", () => {
	it.for([
		["**/*.wasm", "*.wasm"],
		["**/*.txt", "*.txt"],
		["**/foo", "*/foo"],
		["**/*foo", "*foo"],
		["file.foo", "file.foo"],
		["folder/file.foo", "folder/file.foo"],
		["folder/*", "folder/*"],
		["folder/**/*.foo", "folder/*.foo"],
		["folder/*/nested/*.foo", "*.foo"],
		["folder/**", "folder/*"],
		["folder/**/*", "folder/*"],
	])("$1 -> $2", ([from, to], { expect }) => {
		expect(constructTSModuleGlob(from)).toBe(to);
	});
});

describe("generateImportSpecifier", () => {
	it("should generate a relative import specifier", ({ expect }) => {
		expect(generateImportSpecifier("/app/types.ts", "/app/index.ts")).toBe(
			"./index"
		);
		expect(
			generateImportSpecifier("/app/types.ts", "/app/src/deep/dir/index.ts")
		).toBe("./src/deep/dir/index");
		expect(
			generateImportSpecifier("/app/deep/dir/index.ts", "/app/types.ts")
		).toBe("../../types");

		expect(generateImportSpecifier("/app/types.ts", "/app/src/index.mjs")).toBe(
			"./src/index"
		);
	});
});

describe("getEnvHeader", () => {
	it("should generate a header with the provided hash and command", ({
		expect,
	}) => {
		const result = getEnvHeader("abc123", "wrangler types");
		expect(result).toBe(
			`${ENV_HEADER_COMMENT_PREFIX} \`wrangler types\` (hash: abc123)`
		);
	});

	it("should include complex commands with flags", ({ expect }) => {
		const result = getEnvHeader(
			"def456",
			"wrangler types --strict-vars=false --env-interface=MyEnv"
		);
		expect(result).toBe(
			`${ENV_HEADER_COMMENT_PREFIX} \`wrangler types --strict-vars=false --env-interface=MyEnv\` (hash: def456)`
		);
	});

	it("should handle empty hash", ({ expect }) => {
		const result = getEnvHeader("", "wrangler types");
		expect(result).toBe(
			`${ENV_HEADER_COMMENT_PREFIX} \`wrangler types\` (hash: )`
		);
	});

	it("should use process.argv when command is not provided", ({ expect }) => {
		const originalArgv = process.argv;
		process.argv = ["node", "wrangler", "types", "--include-runtime=false"];

		try {
			const result = getEnvHeader("xyz789");
			expect(result).toBe(
				`${ENV_HEADER_COMMENT_PREFIX} \`wrangler types --include-runtime=false\` (hash: xyz789)`
			);
		} finally {
			process.argv = originalArgv;
		}
	});
});

describe("toPascalCase", () => {
	it("should convert simple strings to PascalCase", ({ expect }) => {
		expect(toPascalCase("staging")).toBe("Staging");
		expect(toPascalCase("production")).toBe("Production");
	});

	it("should convert kebab-case to PascalCase", ({ expect }) => {
		expect(toPascalCase("my-prod-env")).toBe("MyProdEnv");
		expect(toPascalCase("staging-env")).toBe("StagingEnv");
	});

	it("should convert snake_case to PascalCase", ({ expect }) => {
		expect(toPascalCase("my_test_env")).toBe("MyTestEnv");
		expect(toPascalCase("prod_env")).toBe("ProdEnv");
	});

	it("should handle mixed separators", ({ expect }) => {
		expect(toPascalCase("my-test_env")).toBe("MyTestEnv");
	});
});

describe("toEnvInterfaceName", () => {
	it("should add Env suffix to environment names", ({ expect }) => {
		expect(toEnvInterfaceName("staging")).toBe("StagingEnv");
		expect(toEnvInterfaceName("production")).toBe("ProductionEnv");
	});

	it("should deduplicate Env suffix", ({ expect }) => {
		expect(toEnvInterfaceName("staging-env")).toBe("StagingEnv");
		expect(toEnvInterfaceName("prod-env")).toBe("ProdEnv");
		expect(toEnvInterfaceName("my_env")).toBe("MyEnv");
	});

	it("should handle kebab-case environment names", ({ expect }) => {
		expect(toEnvInterfaceName("my-prod")).toBe("MyProdEnv");
		expect(toEnvInterfaceName("test-staging")).toBe("TestStagingEnv");
	});
});

describe("validateEnvInterfaceNames", () => {
	it("should not throw for valid, unique environment names", ({ expect }) => {
		expect(() =>
			validateEnvInterfaceNames(["staging", "production", "dev"])
		).not.toThrow();
	});

	it("should throw for reserved name Env", ({ expect }) => {
		expect(() => validateEnvInterfaceNames(["env"])).toThrow(
			/Environment name "env" converts to reserved interface name "Env"/
		);
	});

	it("should throw when two environment names convert to the same interface name", ({
		expect,
	}) => {
		// Both staging-env and staging_env convert to StagingEnv
		expect(() =>
			validateEnvInterfaceNames(["staging-env", "staging_env"])
		).toThrow(
			/Environment names "staging-env" and "staging_env" both convert to interface name "StagingEnv"/
		);
	});

	it("should throw when names with different separators collide", ({
		expect,
	}) => {
		expect(() => validateEnvInterfaceNames(["my-prod", "my_prod"])).toThrow(
			/Environment names "my-prod" and "my_prod" both convert to interface name "MyProdEnv"/
		);
	});
});

describe("throwMissingBindingError", () => {
	it("should throw a `UserError` for top-level bindings with array index", ({
		expect,
	}) => {
		expect(() =>
			throwMissingBindingError({
				binding: { id: "1234" },
				bindingType: "kv_namespaces",
				configPath: "wrangler.json",
				envName: TOP_LEVEL_ENV_NAME,
				fieldName: "binding",
				index: 0,
			})
		).toThrow(
			'Processing wrangler.json configuration:\n  - "kv_namespaces[0]" bindings should have a string "binding" field but got {"id":"1234"}.'
		);
	});

	it("should throw a `UserError` for environment bindings with array index", ({
		expect,
	}) => {
		expect(() =>
			throwMissingBindingError({
				binding: { database_id: "abc123" },
				bindingType: "d1_databases",
				configPath: "wrangler.json",
				envName: "production",
				fieldName: "binding",
				index: 2,
			})
		).toThrow(
			'Processing wrangler.json configuration:\n  - "env.production" environment configuration\n    - "env.production.d1_databases[2]" bindings should have a string "binding" field but got {"database_id":"abc123"}.'
		);
	});

	it("should handle non-array bindings (index omitted)", ({ expect }) => {
		expect(() =>
			throwMissingBindingError({
				binding: {},
				bindingType: "ai",
				configPath: "wrangler.json",
				envName: TOP_LEVEL_ENV_NAME,
				fieldName: "binding",
			})
		).toThrow(
			'Processing wrangler.json configuration:\n  - "ai" bindings should have a string "binding" field but got {}.'
		);
	});

	it("should handle undefined config path", ({ expect }) => {
		expect(() =>
			throwMissingBindingError({
				binding: {},
				bindingType: "kv_namespaces",
				configPath: undefined,
				envName: TOP_LEVEL_ENV_NAME,
				fieldName: "binding",
				index: 0,
			})
		).toThrow(
			'Processing Wrangler configuration configuration:\n  - "kv_namespaces[0]" bindings should have a string "binding" field but got {}.'
		);
	});

	it("should handle different field names", ({ expect }) => {
		expect(() =>
			throwMissingBindingError({
				binding: { type: "ratelimit" },
				bindingType: "unsafe",
				configPath: "wrangler.json",
				envName: "staging",
				fieldName: "name",
				index: 1,
			})
		).toThrow(
			'Processing wrangler.json configuration:\n  - "env.staging" environment configuration\n    - "env.staging.unsafe[1]" bindings should have a string "name" field but got {"type":"ratelimit"}.'
		);
	});
});

const bindingsConfigMock: Omit<
	EnvironmentNonInheritable,
	"define" | "tail_consumers" | "cloudchamber"
> &
	Record<string, unknown> = {
	kv_namespaces: [{ binding: "TEST_KV_NAMESPACE", id: "1234" }],
	vars: {
		SOMETHING: "asdasdfasdf",
		ANOTHER: "thing",
		OBJECT_VAR: {
			enterprise: "1701-D",
			activeDuty: true,
			captain: "Picard",
		}, // We can assume the objects will be stringified
		"some-other-var": "some-other-value",
	},
	queues: {
		producers: [
			{
				binding: "TEST_QUEUE_BINDING",
				queue: "TEST_QUEUE",
			},
		],
		consumers: [
			{
				queue: "my-queue",
				max_batch_size: 10,
				max_batch_timeout: 1,
				max_retries: 3,
			},
		],
	},
	durable_objects: {
		bindings: [
			{ name: "DURABLE_DIRECT_EXPORT", class_name: "DurableDirect" },
			{ name: "DURABLE_RE_EXPORT", class_name: "DurableReexport" },
			{ name: "DURABLE_NO_EXPORT", class_name: "DurableNoexport" },
			{
				name: "DURABLE_EXTERNAL_UNKNOWN_ENTRY",
				class_name: "DurableExternal",
				script_name: "external-worker",
			},
			{
				name: "DURABLE_EXTERNAL_PROVIDED_ENTRY",
				class_name: "RealDurableExternal",
				script_name: "service_name_2",
			},
		],
	},
	migrations: [
		{
			tag: "v1",
			new_classes: ["RandomDo"],
		},
		{
			tag: "v2",
			new_sqlite_classes: ["DurableReexport"],
			renamed_classes: [
				{
					from: "RandomDo",
					to: "DurableDirect",
				},
			],
		},
	],
	workflows: [
		{
			name: "workflows",
			binding: "MY_WORKFLOW",
			class_name: "MyWorkflow",
		},
	],
	containers: undefined,
	r2_buckets: [
		{
			binding: "R2_BUCKET_BINDING",
			bucket_name: "r2bucket-name-test",
		},
	],
	d1_databases: [
		{
			binding: "D1_TESTING_SOMETHING",
			database_name: "D1_BINDING",
			database_id: "1234",
		},
	],
	secrets_store_secrets: [
		{
			binding: "SECRET",
			store_id: "store_id",
			secret_name: "secret_name",
		},
	],
	artifacts: [
		{
			binding: "MY_ARTIFACTS",
			namespace: "default",
		},
	],
	unsafe_hello_world: [
		{
			binding: "HELLO_WORLD",
			enable_timer: true,
		},
	],
	flagship: [
		{
			binding: "FLAGS",
			app_id: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
		},
	],
	realtimekit: [
		{
			binding: "RTK",
			app_id: "2da1c5c6-8e8f-4119-b89e-18558e051486",
			remote: true,
		},
	],
	services: [
		{ binding: "SERVICE_BINDING", service: "service_name" },
		{
			binding: "OTHER_SERVICE_BINDING",
			service: "service_name_2",
			entrypoint: "FakeEntrypoint",
		},
		{
			binding: "OTHER_SERVICE_BINDING_ENTRYPOINT",
			service: "service_name_2",
			entrypoint: "RealEntrypoint",
		},
	],
	analytics_engine_datasets: [
		{
			binding: "AE_DATASET_BINDING",
			dataset: "AE_DATASET_TEST",
		},
	],
	dispatch_namespaces: [
		{ binding: "NAMESPACE_BINDING", namespace: "NAMESPACE_ID" },
	],
	send_email: [{ name: "SEND_EMAIL_BINDING" }],
	vectorize: [{ binding: "VECTORIZE_BINDING", index_name: "VECTORIZE_NAME" }],
	ai_search_namespaces: [
		{ binding: "AI_SEARCH_NS_BINDING", namespace: "production" },
	],
	ai_search: [
		{
			binding: "AI_SEARCH_BINDING",
			instance_name: "cloudflare-blog",
		},
	],
	agent_memory: [
		{
			binding: "AGENT_MEMORY_BINDING",
			namespace: "my-agent",
		},
	],
	hyperdrive: [{ binding: "HYPERDRIVE_BINDING", id: "HYPERDRIVE_ID" }],
	mtls_certificates: [
		{ binding: "MTLS_BINDING", certificate_id: "MTLS_CERTIFICATE_ID" },
	],
	oidc_tokens: [{ binding: "OIDC_TOKEN_BINDING", audience: "api://example" }],
	federated_credentials: [],
	browser: {
		binding: "BROWSER_BINDING",
	},
	ai: {
		binding: "AI_BINDING",
	},
	images: {
		binding: "IMAGES_BINDING",
	},
	stream: {
		binding: "STREAM_BINDING",
	},
	media: {
		binding: "MEDIA_BINDING",
	},
	otlp: {
		binding: "OTLP_BINDING",
	},
	version_metadata: {
		binding: "VERSION_METADATA_BINDING",
	},
	logfwdr: {
		bindings: [{ name: "LOGFWDR_BINDING", destination: "LOGFWDR_DESTINATION" }],
	},
	data_blobs: {
		SOME_DATA_BLOB1: "SOME_DATA_BLOB1.bin",
		SOME_DATA_BLOB2: "SOME_DATA_BLOB2.bin",
	},
	text_blobs: {
		SOME_TEXT_BLOB1: "SOME_TEXT_BLOB1.txt",
		SOME_TEXT_BLOB2: "SOME_TEXT_BLOB2.txt",
	},
	wasm_modules: { MODULE1: "module1.wasm", MODULE2: "module2.wasm" },
	unsafe: {
		bindings: [
			{ name: "testing_unsafe", type: "plain_text" },
			{ name: "UNSAFE_RATELIMIT", type: "ratelimit" },
			{
				name: "UNSAFE_SERVICE_BINDING",
				type: "service",
				service: "some-unsafe-service",
			},
		],
		metadata: { some_key: "some_value" },
	},
	rules: [
		{
			type: "Text",
			globs: ["**/*.txt"],
			fallthrough: true,
		},
		{
			type: "Data",
			globs: ["**/*.webp"],
			fallthrough: true,
		},
		{ type: "CompiledWasm", globs: ["**/*.wasm"], fallthrough: true },
	],
	pipelines: [{ binding: "PIPELINE", stream: "my-pipeline" }],
	k2: [
		{
			binding: "K2_BINDING",
			stream: "0123456789abcdef0123456789abcdef",
		},
	],
	assets: {
		binding: "ASSETS_BINDING",
		directory: "/assets",
	},
	ratelimits: [
		{
			name: "RATE_LIMITER",
			namespace_id: "1001",
			simple: {
				limit: 5,
				period: 60,
			},
		},
	],
	worker_loaders: [
		{
			binding: "WORKER_LOADER_BINDING",
		},
	],
	vpc_services: [
		{
			binding: "VPC_SERVICE_BINDING",
			service_id: "0199295b-b3ac-7760-8246-bca40877b3e9",
		},
	],
	vpc_networks: [],
	analytics: { binding: "ANALYTICS_SQL_BINDING" },
	connect: [],
};

describe("generate types - CLI", () => {
	let spy: MockInstance;
	const std = mockConsoleMethods();
	const originalColumns = process.stdout.columns;
	runInTempDir();

	beforeAll(() => {
		process.stdout.columns = 60;
	});

	afterAll(() => {
		process.stdout.columns = originalColumns;
	});
	beforeEach(() => {
		spy = vi
			.spyOn(generateRuntime, "generateRuntimeTypes")
			.mockImplementation(async () => ({
				runtimeHeader: "// Runtime types generated with workerd@",
				runtimeTypes: "<runtime types go here>",
			}));
		fs.writeFileSync(
			"./tsconfig.json",
			JSON.stringify({
				compilerOptions: { types: ["worker-configuration.d.ts"] },
			})
		);
	});

	it("includes string-valued JSON bindings in the generated environment types", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"wrangler.jsonc",
			JSON.stringify({
				json_vars: { MODE: "live" },
				env: { staging: { json_vars: { MODE: "test" } } },
			})
		);

		await runWrangler("types --include-runtime=false");
		expect(fs.readFileSync("worker-configuration.d.ts", "utf-8")).toContain(
			'MODE: "test" | "live";'
		);
	});

	describe("main module inference", () => {
		it.for(["src/index.ts", ".worker-src/index.ts", ".worker.ts"])(
			"includes the main module by default for %s",
			async (main, { expect }) => {
				const directory = main.substring(0, main.lastIndexOf("/"));
				if (directory) {
					fs.mkdirSync(directory, { recursive: true });
				}
				fs.writeFileSync(main, "export default {};");
				fs.writeFileSync("wrangler.jsonc", JSON.stringify({ main }));

				await runWrangler("types --include-runtime=false");

				expect(fs.readFileSync("worker-configuration.d.ts", "utf-8")).toContain(
					`mainModule: typeof import("./${main.slice(0, -3)}");`
				);
				await runWrangler("types --check");
				await expect(
					runWrangler("types --check --include-main-module=false")
				).rejects.toThrow("are out of date");
			}
		);

		it.for([false, true])(
			"keeps opted-out types stable before and after a build (per-environment: %s)",
			async (perEnvironment, { expect }) => {
				fs.writeFileSync(
					"wrangler.jsonc",
					JSON.stringify({
						main: ".svelte-kit/cloudflare/_worker.js",
						assets: { directory: ".svelte-kit/cloudflare", binding: "ASSETS" },
						env: perEnvironment ? { staging: {} } : undefined,
					})
				);
				const command =
					"types --include-runtime=false --include-main-module=false";
				await runWrangler(command);
				const beforeBuild = fs.readFileSync(
					"worker-configuration.d.ts",
					"utf-8"
				);
				expect(beforeBuild).toContain("ASSETS: Fetcher;");
				expect(beforeBuild).not.toContain("interface GlobalProps");

				fs.mkdirSync(".svelte-kit/cloudflare", { recursive: true });
				fs.writeFileSync(
					".svelte-kit/cloudflare/_worker.js",
					"export default { fetch() { return new Response('Hello'); } };"
				);
				await runWrangler("types --check");
				await runWrangler(command);
				expect(fs.readFileSync("worker-configuration.d.ts", "utf-8")).toBe(
					beforeBuild
				);
				await expect(
					runWrangler("types --check --include-main-module=true")
				).rejects.toThrow("are out of date");

				removeDirSync(".svelte-kit");
				await runWrangler("types --check");
			}
		);

		it.for([false, true])(
			"preserves Durable Object namespace declarations and binding imports when opted out (per-environment: %s)",
			async (perEnvironment, { expect }) => {
				fs.writeFileSync(
					"index.ts",
					`import { DurableObject, WorkerEntrypoint, WorkflowEntrypoint } from "cloudflare:workers";
					export class Counter extends DurableObject {}
					export class Greeter extends WorkerEntrypoint {}
					export class GreetingWorkflow extends WorkflowEntrypoint { async run(event) {} }
					 export default {};`
				);
				fs.writeFileSync(
					"wrangler.jsonc",
					JSON.stringify({
						name: "test-worker",
						main: "index.ts",
						durable_objects: {
							bindings: [{ name: "COUNTER", class_name: "Counter" }],
						},
						migrations: [{ tag: "v1", new_sqlite_classes: ["Counter"] }],
						services: [
							{
								binding: "SELF",
								service: "test-worker",
								entrypoint: "Greeter",
							},
						],
						workflows: [
							{
								binding: "WORKFLOW",
								name: "greeting",
								class_name: "GreetingWorkflow",
							},
						],
						env: perEnvironment ? { staging: {} } : undefined,
					})
				);

				await runWrangler("types --include-main-module=false");
				const content = fs.readFileSync("worker-configuration.d.ts", "utf-8");
				expect(content).not.toContain("mainModule:");
				expect(content).toContain('durableNamespaces: "Counter";');
				const optional = perEnvironment ? "?" : "";
				expect(content).toContain(
					`COUNTER${optional}: DurableObjectNamespace<import("./index").Counter>;`
				);
				expect(content).toContain(
					`SELF${optional}: Service<typeof import("./index").Greeter>;`
				);
				expect(content).toContain(
					`WORKFLOW${optional}: Workflow<Parameters<import("./index").GreetingWorkflow['run']>[0]['payload']>;`
				);
				expect(content).toContain("<runtime types go here>");
			}
		);

		it.for([
			{ main: undefined, perEnvironment: false },
			{ main: undefined, perEnvironment: true },
			{ main: ".svelte-kit/cloudflare/_worker.js", perEnvironment: false },
			{ main: ".svelte-kit/cloudflare/_worker.js", perEnvironment: true },
		])(
			"preserves Durable Object metadata without a resolvable entrypoint (main: $main, per-environment: $perEnvironment)",
			async ({ main, perEnvironment }, { expect }) => {
				fs.writeFileSync(
					"wrangler.jsonc",
					JSON.stringify({
						main,
						durable_objects: {
							bindings: [{ name: "COUNTER", class_name: "Counter" }],
						},
						migrations: [{ tag: "v1", new_sqlite_classes: ["Counter"] }],
						env: perEnvironment ? { staging: {} } : undefined,
					})
				);

				await runWrangler("types --include-runtime=false");
				const content = fs.readFileSync("worker-configuration.d.ts", "utf-8");
				expect(content).toContain('durableNamespaces: "Counter";');
				expect(content).not.toContain("mainModule:");
				await runWrangler("types --check");
			}
		);

		it.for([
			"",
			"--env-file=.env.production",
			"--env-file=.env.production --env-file=.env.extra",
			"--env=production",
			"--env=production --env-file=.env.production",
		])(
			"preserves generation inputs across automatic regeneration (%s)",
			async (flags, { expect }) => {
				spy.mockResolvedValue({
					runtimeHeader: getRuntimeHeader(workerdVersion, "2026-01-01"),
					runtimeTypes: "<runtime types go here>",
				});
				fs.writeFileSync("index.ts", "export default {};");
				fs.writeFileSync(".dev.vars", "DEV_SECRET=dev");
				fs.writeFileSync(".dev.vars.production", "ENV_SECRET=production");
				fs.writeFileSync(".env.production", "FILE_SECRET=production");
				fs.writeFileSync(".env.extra", "EXTRA_SECRET=extra");
				const config = {
					main: "index.ts",
					compatibility_date: "2026-01-01",
					dev: { generate_types: true },
					vars: { VALUE: "initial" },
					env: { production: { vars: { VALUE: "initial" } } },
				};
				fs.writeFileSync("wrangler.jsonc", JSON.stringify(config));
				await runWrangler(`types --include-main-module=false ${flags}`);

				for (const value of ["updated", "updated again"]) {
					config.vars.VALUE = value;
					config.env.production.vars.VALUE = value;
					fs.writeFileSync("wrangler.jsonc", JSON.stringify(config));
					const resolvedConfig = readConfig({
						config: "wrangler.jsonc",
						env: "production",
					});
					const entry = await getEntry({}, resolvedConfig, "types");
					expect(await checkTypesDiff(resolvedConfig, entry)).toBe(true);
					const content = fs.readFileSync("worker-configuration.d.ts", "utf-8");
					expect(content).toContain("--include-main-module=false");
					expect(content).toContain(flags);
					expect(content).not.toContain("mainModule:");
					expect(content).toContain(`VALUE: "${value}";`);
					if (flags.includes("--env-file")) {
						expect(content).toContain("FILE_SECRET: string;");
						expect(content).not.toContain("DEV_SECRET:");
						expect(content).not.toContain("ENV_SECRET:");
					}
					if (flags.includes(".env.extra")) {
						expect(content).toContain("EXTRA_SECRET: string;");
					}
					if (flags === "--env=production") {
						expect(content).toContain("ENV_SECRET: string;");
						expect(content).not.toContain("DEV_SECRET:");
					}
					await runWrangler("types --check");
				}
			}
		);
	});

	it("keeps the runtime header stable after trailing whitespace is removed", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2024-11-06",
				vars: { value: "test" },
			}),
			"utf-8"
		);
		spy.mockResolvedValue({
			runtimeHeader: getRuntimeHeader("1.0.0-test", "2024-11-06"),
			runtimeTypes: "<runtime types go here>",
		});

		await runWrangler("types");
		const generatedContent = fs.readFileSync(
			"./worker-configuration.d.ts",
			"utf-8"
		);
		const cleanedContent = generatedContent.replace(/[ \t]+$/gm, "");
		fs.writeFileSync("./worker-configuration.d.ts", cleanedContent);

		await runWrangler("types");

		expect(fs.readFileSync("./worker-configuration.d.ts", "utf-8")).toBe(
			cleanedContent
		);
	});

	it("should report CRLF types files as up to date (--check)", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2024-11-06",
				vars: { value: "test" },
			}),
			"utf-8"
		);
		spy.mockResolvedValue({
			runtimeHeader: getRuntimeHeader(workerdVersion, "2024-11-06"),
			runtimeTypes: "<runtime types go here>",
		});

		await runWrangler("types");
		// Simulate a checkout with `core.autocrlf=true` (the Git for Windows default)
		const generatedContent = fs.readFileSync(
			"./worker-configuration.d.ts",
			"utf-8"
		);
		fs.writeFileSync(
			"./worker-configuration.d.ts",
			generatedContent.replace(/\n/g, "\r\n")
		);

		await runWrangler("types --check");

		expect(std.out).toContain(
			"Types at worker-configuration.d.ts are up to date."
		);
	});

	it("should error when no config file is detected", async ({ expect }) => {
		await expect(runWrangler("types")).rejects.toMatchInlineSnapshot(
			`[Error: No config file detected. This command requires a Wrangler configuration file.]`
		);
	});

	it("should error when a specified custom config file is missing", async ({
		expect,
	}) => {
		await expect(() =>
			runWrangler("types -c hello.toml")
		).rejects.toMatchInlineSnapshot(
			`[ParseError: Could not read file: hello.toml]`
		);
	});

	it("should respect the top level -c|--config flag", async ({ expect }) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				compatibility_flags: ["fake-compat-1"],
				vars: {
					var: "from wrangler toml",
				},
			}),
			"utf-8"
		);

		fs.writeFileSync(
			"./my-wrangler-config-a.jsonc",
			JSON.stringify({
				compatibility_date: "2023-01-12",
				compatibility_flags: ["fake-compat-2"],
				vars: {
					var: "from my-wrangler-config-a",
				},
			}),
			"utf-8"
		);

		fs.writeFileSync(
			"./my-wrangler-config-b.jsonc",
			JSON.stringify({
				compatibility_date: "2024-01-12",
				compatibility_flags: ["fake-compat-3"],
				vars: {
					var: "from my-wrangler-config-b",
				},
			}),
			"utf-8"
		);

		await runWrangler("types");
		expect(spy).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				config: expect.objectContaining({
					compatibility_date: "2022-01-12",
					compatibility_flags: ["fake-compat-1"],
				}),
			})
		);

		await runWrangler("types --config ./my-wrangler-config-a.jsonc");
		expect(spy).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				config: expect.objectContaining({
					compatibility_date: "2023-01-12",
					compatibility_flags: ["fake-compat-2"],
				}),
			})
		);

		await runWrangler("types -c my-wrangler-config-b.jsonc");
		expect(spy).toHaveBeenNthCalledWith(
			3,
			expect.objectContaining({
				config: expect.objectContaining({
					compatibility_date: "2024-01-12",
					compatibility_flags: ["fake-compat-3"],
				}),
			})
		);
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				var: "from wrangler toml";
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			Generating runtime types...

			Runtime types generated.

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📖 Read about runtime types
			https://developers.cloudflare.com/workers/languages/typescript/#generate-types
			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.


			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				var: "from my-wrangler-config-a";
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			Generating runtime types...

			Runtime types generated.

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📖 Read about runtime types
			https://developers.cloudflare.com/workers/languages/typescript/#generate-types
			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.


			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				var: "from my-wrangler-config-b";
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			Generating runtime types...

			Runtime types generated.

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📖 Read about runtime types
			https://developers.cloudflare.com/workers/languages/typescript/#generate-types
			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should log the interface type generated and declare modules", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./index.ts",
			`import { DurableObject, WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
				export default { async fetch () {} };
				export class DurableDirect extends DurableObject {}
				export { DurableReexport } from './durable-2.js';
				// This should not be picked up, because it's external:
				export class DurableExternal extends DurableObject {}

			type Params = { email: string; metadata: Record<string, string> };
			export class MyWorkflow extends WorkflowEntrypoint<Env, Params> {
				async run(event: WorkflowEvent<Params>, step: WorkflowStep) { }
			}`
		);
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				name: "test-name",
				main: "./index.ts",
				...bindingsConfigMock,
				unsafe: bindingsConfigMock.unsafe,
			}),
			"utf-8"
		);

		await runWrangler("types --include-runtime=false");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				TEST_KV_NAMESPACE: KVNamespace;
				R2_BUCKET_BINDING: R2Bucket;
				D1_TESTING_SOMETHING: D1Database;
				VECTORIZE_BINDING: VectorizeIndex;
				HYPERDRIVE_BINDING: Hyperdrive;
				SEND_EMAIL_BINDING: SendEmail;
				AE_DATASET_BINDING: AnalyticsEngineDataset;
				NAMESPACE_BINDING: DispatchNamespace;
				MTLS_BINDING: Fetcher;
				TEST_QUEUE_BINDING: Queue;
				K2_BINDING: {
					send(records:
						| { content: ArrayBuffer; headers?: Record<string, string> }[]
						| { content: Uint8Array; headers?: Record<string, string> }[]
					): Promise<
						| { success: true }
						| { success: false; error: { code: number; message: string; retryable: boolean } }
					>;
				};
				SECRET: SecretsStoreSecret;
				MY_ARTIFACTS: Artifacts;
				HELLO_WORLD: HelloWorldBinding;
				FLAGS: Flagship;
				RTK: RealtimeKitBinding;
				RATE_LIMITER: RateLimit;
				WORKER_LOADER_BINDING: WorkerLoader;
				VPC_SERVICE_BINDING: Fetcher;
				OIDC_TOKEN_BINDING: OidcTokenBinding;
				AI_SEARCH_NS_BINDING: AiSearchNamespace;
				AI_SEARCH_BINDING: AiSearchInstance;
				AGENT_MEMORY_BINDING: AgentMemoryNamespace;
				LOGFWDR_SCHEMA: any;
				BROWSER_BINDING: BrowserRun;
				ANALYTICS_SQL_BINDING: AnalyticsSQLBinding;
				AI_BINDING: Ai;
				IMAGES_BINDING: ImagesBinding;
				STREAM_BINDING: StreamBinding;
				MEDIA_BINDING: MediaBinding;
				OTLP_BINDING: {
					ingest(
						payload: Uint8Array | ArrayBuffer | string | Record<string, unknown>,
						options?: { contentType?: "application/x-protobuf" | "application/json" } | null
					): Promise<Response>;
				};
				VERSION_METADATA_BINDING: WorkerVersionMetadata;
				ASSETS_BINDING: Fetcher;
				PIPELINE: import("cloudflare:pipelines").Pipeline<import("cloudflare:pipelines").PipelineRecord>;
				SOMETHING: "asdasdfasdf";
				ANOTHER: "thing";
				OBJECT_VAR: {"enterprise":"1701-D","activeDuty":true,"captain":"Picard"};
				"some-other-var": "some-other-value";
				DURABLE_DIRECT_EXPORT: DurableObjectNamespace<import("./index").DurableDirect>;
				DURABLE_RE_EXPORT: DurableObjectNamespace<import("./index").DurableReexport>;
				DURABLE_NO_EXPORT: DurableObjectNamespace /* DurableNoexport */;
				DURABLE_EXTERNAL_UNKNOWN_ENTRY: DurableObjectNamespace /* DurableExternal from external-worker */;
				DURABLE_EXTERNAL_PROVIDED_ENTRY: DurableObjectNamespace /* RealDurableExternal from service_name_2 */;
				SERVICE_BINDING: Fetcher /* service_name */;
				OTHER_SERVICE_BINDING: Service /* entrypoint FakeEntrypoint from service_name_2 */;
				OTHER_SERVICE_BINDING_ENTRYPOINT: Service /* entrypoint RealEntrypoint from service_name_2 */;
				MY_WORKFLOW: Workflow<Parameters<import("./index").MyWorkflow['run']>[0]['payload']>;
				testing_unsafe: any;
				UNSAFE_RATELIMIT: RateLimit;
				UNSAFE_SERVICE_BINDING: Fetcher;
				SOME_DATA_BLOB1: ArrayBuffer;
				SOME_DATA_BLOB2: ArrayBuffer;
				SOME_TEXT_BLOB1: string;
				SOME_TEXT_BLOB2: string;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
					durableNamespaces: "DurableDirect" | "DurableReexport";
				}
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}
			declare module "*.txt" {
				const value: string;
				export default value;
			}
			declare module "*.webp" {
				const value: ArrayBuffer;
				export default value;
			}
			declare module "*.wasm" {
				const value: WebAssembly.Module;
				export default value;
			}
			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should include stringified process.env types for vars, secrets, and json", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./index.ts",
			`import { DurableObject, WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
				export default { async fetch () {} };
				export class DurableDirect extends DurableObject {}
				export { DurableReexport } from './durable-2.js';
				// This should not be picked up, because it's external:
				export class DurableExternal extends DurableObject {}

			type Params = { email: string; metadata: Record<string, string> };
			export class MyWorkflow extends WorkflowEntrypoint<Env, Params> {
				async run(event: WorkflowEvent<Params>, step: WorkflowStep) { }
			}`
		);
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				compatibility_flags: [
					"nodejs_compat",
					"nodejs_compat_populate_process_env",
				],
				name: "test-name",
				main: "./index.ts",
				...bindingsConfigMock,
				unsafe: bindingsConfigMock.unsafe,
			}),
			"utf-8"
		);
		fs.writeFileSync("./.dev.vars", "SECRET=test", "utf-8");

		await runWrangler("types --include-runtime=false");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				TEST_KV_NAMESPACE: KVNamespace;
				R2_BUCKET_BINDING: R2Bucket;
				D1_TESTING_SOMETHING: D1Database;
				VECTORIZE_BINDING: VectorizeIndex;
				HYPERDRIVE_BINDING: Hyperdrive;
				SEND_EMAIL_BINDING: SendEmail;
				AE_DATASET_BINDING: AnalyticsEngineDataset;
				NAMESPACE_BINDING: DispatchNamespace;
				MTLS_BINDING: Fetcher;
				TEST_QUEUE_BINDING: Queue;
				K2_BINDING: {
					send(records:
						| { content: ArrayBuffer; headers?: Record<string, string> }[]
						| { content: Uint8Array; headers?: Record<string, string> }[]
					): Promise<
						| { success: true }
						| { success: false; error: { code: number; message: string; retryable: boolean } }
					>;
				};
				SECRET: SecretsStoreSecret;
				MY_ARTIFACTS: Artifacts;
				HELLO_WORLD: HelloWorldBinding;
				FLAGS: Flagship;
				RTK: RealtimeKitBinding;
				RATE_LIMITER: RateLimit;
				WORKER_LOADER_BINDING: WorkerLoader;
				VPC_SERVICE_BINDING: Fetcher;
				OIDC_TOKEN_BINDING: OidcTokenBinding;
				AI_SEARCH_NS_BINDING: AiSearchNamespace;
				AI_SEARCH_BINDING: AiSearchInstance;
				AGENT_MEMORY_BINDING: AgentMemoryNamespace;
				LOGFWDR_SCHEMA: any;
				BROWSER_BINDING: BrowserRun;
				ANALYTICS_SQL_BINDING: AnalyticsSQLBinding;
				AI_BINDING: Ai;
				IMAGES_BINDING: ImagesBinding;
				STREAM_BINDING: StreamBinding;
				MEDIA_BINDING: MediaBinding;
				OTLP_BINDING: {
					ingest(
						payload: Uint8Array | ArrayBuffer | string | Record<string, unknown>,
						options?: { contentType?: "application/x-protobuf" | "application/json" } | null
					): Promise<Response>;
				};
				VERSION_METADATA_BINDING: WorkerVersionMetadata;
				ASSETS_BINDING: Fetcher;
				PIPELINE: import("cloudflare:pipelines").Pipeline<import("cloudflare:pipelines").PipelineRecord>;
				SOMETHING: "asdasdfasdf";
				ANOTHER: "thing";
				OBJECT_VAR: {"enterprise":"1701-D","activeDuty":true,"captain":"Picard"};
				"some-other-var": "some-other-value";
				SECRET: string;
				DURABLE_DIRECT_EXPORT: DurableObjectNamespace<import("./index").DurableDirect>;
				DURABLE_RE_EXPORT: DurableObjectNamespace<import("./index").DurableReexport>;
				DURABLE_NO_EXPORT: DurableObjectNamespace /* DurableNoexport */;
				DURABLE_EXTERNAL_UNKNOWN_ENTRY: DurableObjectNamespace /* DurableExternal from external-worker */;
				DURABLE_EXTERNAL_PROVIDED_ENTRY: DurableObjectNamespace /* RealDurableExternal from service_name_2 */;
				SERVICE_BINDING: Fetcher /* service_name */;
				OTHER_SERVICE_BINDING: Service /* entrypoint FakeEntrypoint from service_name_2 */;
				OTHER_SERVICE_BINDING_ENTRYPOINT: Service /* entrypoint RealEntrypoint from service_name_2 */;
				MY_WORKFLOW: Workflow<Parameters<import("./index").MyWorkflow['run']>[0]['payload']>;
				testing_unsafe: any;
				UNSAFE_RATELIMIT: RateLimit;
				UNSAFE_SERVICE_BINDING: Fetcher;
				SOME_DATA_BLOB1: ArrayBuffer;
				SOME_DATA_BLOB2: ArrayBuffer;
				SOME_TEXT_BLOB1: string;
				SOME_TEXT_BLOB2: string;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
					durableNamespaces: "DurableDirect" | "DurableReexport";
				}
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}
			type StringifyValues<EnvType extends Record<string, unknown>> = {
				[Binding in keyof EnvType]: EnvType[Binding] extends string ? EnvType[Binding] : string;
			};
			declare namespace NodeJS {
				interface ProcessEnv extends StringifyValues<Pick<Cloudflare.Env, "SOMETHING" | "ANOTHER" | "OBJECT_VAR" | "some-other-var" | "SECRET">> {}
			}
			declare module "*.txt" {
				const value: string;
				export default value;
			}
			declare module "*.webp" {
				const value: ArrayBuffer;
				export default value;
			}
			declare module "*.wasm" {
				const value: WebAssembly.Module;
				export default value;
			}
			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should handle multiple worker configs", async ({ expect }) => {
		fs.mkdirSync("a");

		fs.writeFileSync(
			"./a/index.ts",
			`import { DurableObject, WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
				export default { async fetch () {} };
				export class DurableDirect extends DurableObject {}

			type Params = { email: string; metadata: Record<string, string> };
			export class MyWorkflow extends WorkflowEntrypoint<Env, Params> {
				async run(event: WorkflowEvent<Params>, step: WorkflowStep) { }
			}`
		);
		fs.writeFileSync(
			"./a/wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				compatibility_flags: [
					"nodejs_compat",
					"nodejs_compat_populate_process_env",
				],
				name: "test-name",
				main: "./index.ts",
				...bindingsConfigMock,
				unsafe: bindingsConfigMock.unsafe,
			}),
			"utf-8"
		);
		fs.writeFileSync("./a/.dev.vars", "SECRET=test", "utf-8");

		fs.mkdirSync("b");

		fs.writeFileSync("./b/index.ts", `export default { async fetch () {} };`);
		fs.writeFileSync(
			"./b/wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				compatibility_flags: [
					"nodejs_compat",
					"nodejs_compat_populate_process_env",
				],
				name: "service_name",
				main: "./index.ts",
				vars: {
					// This should not be included in the generated types
					WORKER_B_VAR: "worker b var",
				},
			}),
			"utf-8"
		);
		// This should not be included in the generated types
		fs.writeFileSync("./b/.dev.vars", "SECRET_B=hidden", "utf-8");

		fs.mkdirSync("c");

		fs.writeFileSync(
			"./c/index.ts",
			`import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
				export default { async fetch () {} };

				export class RealDurableExternal extends DurableObject {}

				export class RealEntrypoint extends WorkerEntrypoint {}
				`
		);
		fs.writeFileSync(
			"./c/wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				compatibility_flags: [
					"nodejs_compat",
					"nodejs_compat_populate_process_env",
				],
				name: "service_name_2",
				main: "./index.ts",
				vars: {
					// This should not be included in the generated types
					WORKER_C_VAR: "worker c var",
				},
			}),
			"utf-8"
		);
		// This should not be included in the generated types
		fs.writeFileSync("./c/.dev.vars", "SECRET_C=hidden", "utf-8");

		await runWrangler(
			"types --include-runtime=false -c a/wrangler.jsonc -c b/wrangler.jsonc -c c/wrangler.jsonc --path a/worker-configuration.d.ts"
		);
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			- Found Worker 'service_name' at 'b/index.ts' (b/wrangler.jsonc)
			- Found Worker 'service_name_2' at 'c/index.ts' (c/wrangler.jsonc)
			Generating project types...

			interface __BaseEnv_Env {
				TEST_KV_NAMESPACE: KVNamespace;
				R2_BUCKET_BINDING: R2Bucket;
				D1_TESTING_SOMETHING: D1Database;
				VECTORIZE_BINDING: VectorizeIndex;
				HYPERDRIVE_BINDING: Hyperdrive;
				SEND_EMAIL_BINDING: SendEmail;
				AE_DATASET_BINDING: AnalyticsEngineDataset;
				NAMESPACE_BINDING: DispatchNamespace;
				MTLS_BINDING: Fetcher;
				TEST_QUEUE_BINDING: Queue;
				K2_BINDING: {
					send(records:
						| { content: ArrayBuffer; headers?: Record<string, string> }[]
						| { content: Uint8Array; headers?: Record<string, string> }[]
					): Promise<
						| { success: true }
						| { success: false; error: { code: number; message: string; retryable: boolean } }
					>;
				};
				SECRET: SecretsStoreSecret;
				MY_ARTIFACTS: Artifacts;
				HELLO_WORLD: HelloWorldBinding;
				FLAGS: Flagship;
				RTK: RealtimeKitBinding;
				RATE_LIMITER: RateLimit;
				WORKER_LOADER_BINDING: WorkerLoader;
				VPC_SERVICE_BINDING: Fetcher;
				OIDC_TOKEN_BINDING: OidcTokenBinding;
				AI_SEARCH_NS_BINDING: AiSearchNamespace;
				AI_SEARCH_BINDING: AiSearchInstance;
				AGENT_MEMORY_BINDING: AgentMemoryNamespace;
				LOGFWDR_SCHEMA: any;
				BROWSER_BINDING: BrowserRun;
				ANALYTICS_SQL_BINDING: AnalyticsSQLBinding;
				AI_BINDING: Ai;
				IMAGES_BINDING: ImagesBinding;
				STREAM_BINDING: StreamBinding;
				MEDIA_BINDING: MediaBinding;
				OTLP_BINDING: {
					ingest(
						payload: Uint8Array | ArrayBuffer | string | Record<string, unknown>,
						options?: { contentType?: "application/x-protobuf" | "application/json" } | null
					): Promise<Response>;
				};
				VERSION_METADATA_BINDING: WorkerVersionMetadata;
				ASSETS_BINDING: Fetcher;
				PIPELINE: import("cloudflare:pipelines").Pipeline<import("cloudflare:pipelines").PipelineRecord>;
				SOMETHING: "asdasdfasdf";
				ANOTHER: "thing";
				OBJECT_VAR: {"enterprise":"1701-D","activeDuty":true,"captain":"Picard"};
				"some-other-var": "some-other-value";
				SECRET: string;
				DURABLE_DIRECT_EXPORT: DurableObjectNamespace<import("./index").DurableDirect>;
				DURABLE_RE_EXPORT: DurableObjectNamespace /* DurableReexport */;
				DURABLE_NO_EXPORT: DurableObjectNamespace /* DurableNoexport */;
				DURABLE_EXTERNAL_UNKNOWN_ENTRY: DurableObjectNamespace /* DurableExternal from external-worker */;
				DURABLE_EXTERNAL_PROVIDED_ENTRY: DurableObjectNamespace<import("../c/index").RealDurableExternal>;
				SERVICE_BINDING: Service<typeof import("../b/index").default>;
				OTHER_SERVICE_BINDING: Service /* entrypoint FakeEntrypoint from service_name_2 */;
				OTHER_SERVICE_BINDING_ENTRYPOINT: Service<typeof import("../c/index").RealEntrypoint>;
				MY_WORKFLOW: Workflow<Parameters<import("./index").MyWorkflow['run']>[0]['payload']>;
				testing_unsafe: any;
				UNSAFE_RATELIMIT: RateLimit;
				UNSAFE_SERVICE_BINDING: Fetcher;
				SOME_DATA_BLOB1: ArrayBuffer;
				SOME_DATA_BLOB2: ArrayBuffer;
				SOME_TEXT_BLOB1: string;
				SOME_TEXT_BLOB2: string;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
					durableNamespaces: "DurableDirect" | "DurableReexport";
				}
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}
			type StringifyValues<EnvType extends Record<string, unknown>> = {
				[Binding in keyof EnvType]: EnvType[Binding] extends string ? EnvType[Binding] : string;
			};
			declare namespace NodeJS {
				interface ProcessEnv extends StringifyValues<Pick<Cloudflare.Env, "SOMETHING" | "ANOTHER" | "OBJECT_VAR" | "some-other-var" | "SECRET">> {}
			}
			declare module "*.txt" {
				const value: string;
				export default value;
			}
			declare module "*.webp" {
				const value: ArrayBuffer;
				export default value;
			}
			declare module "*.wasm" {
				const value: WebAssembly.Module;
				export default value;
			}
			────────────────────────────────────────────────────────────
			✨ Types written to a/worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should resolve secondary worker types when env overrides the worker name", async ({
		expect,
	}) => {
		// Reproduces https://github.com/cloudflare/workers-sdk/issues/12971
		// When a secondary worker has named environments that override the worker name
		// (e.g. name "do-worker" with env "staging" whose effective name is "do-worker-staging"),
		// service/DO bindings in the primary worker that reference "do-worker-staging" should
		// resolve to the typed entry instead of falling back to an unresolved comment type.
		fs.mkdirSync("primary");
		fs.mkdirSync("secondary");

		fs.writeFileSync(
			"./secondary/index.ts",
			`import { DurableObject } from 'cloudflare:workers';
			export default { async fetch() {} };
			export class MyDurableObject extends DurableObject {}
			`
		);
		fs.writeFileSync(
			"./secondary/wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				name: "do-worker",
				main: "./index.ts",
				durable_objects: {
					bindings: [{ name: "MY_DO", class_name: "MyDurableObject" }],
				},
				migrations: [{ tag: "v1", new_classes: ["MyDurableObject"] }],
				env: {
					staging: {
						name: "do-worker-staging",
						durable_objects: {
							bindings: [{ name: "MY_DO", class_name: "MyDurableObject" }],
						},
					},
				},
			}),
			"utf-8"
		);

		fs.writeFileSync(
			"./primary/index.ts",
			"export default { async fetch() {} };"
		);
		fs.writeFileSync(
			"./primary/wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				name: "primary-worker",
				main: "./index.ts",
				services: [{ binding: "DO_WORKER", service: "do-worker" }],
				durable_objects: {
					bindings: [
						{
							name: "DO_OBJECT",
							class_name: "MyDurableObject",
							script_name: "do-worker",
						},
					],
				},
				env: {
					staging: {
						name: "primary-worker-staging",
						services: [{ binding: "DO_WORKER", service: "do-worker-staging" }],
						durable_objects: {
							bindings: [
								{
									name: "DO_OBJECT",
									class_name: "MyDurableObject",
									script_name: "do-worker-staging",
								},
							],
						},
					},
				},
			}),
			"utf-8"
		);

		await runWrangler(
			"types --include-runtime=false -c primary/wrangler.jsonc -c secondary/wrangler.jsonc --path primary/worker-configuration.d.ts"
		);

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			- Found Worker 'do-worker' at 'secondary/index.ts' (secondary/wrangler.jsonc)
			Generating project types...

			interface __BaseEnv_Env {
				DO_OBJECT: DurableObjectNamespace<import("../secondary/index").MyDurableObject>;
				DO_WORKER: Service<typeof import("../secondary/index").default>;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
				}
				interface StagingEnv {
					DO_OBJECT: DurableObjectNamespace<import("../secondary/index").MyDurableObject>;
					DO_WORKER: Service<typeof import("../secondary/index").default>;
				}
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to primary/worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should create a DTS file at the location that the command is executed from", async ({
		expect,
	}) => {
		fs.writeFileSync("./index.ts", "export default { async fetch () {} };");
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				name: "test-name",
				main: "./index.ts",
				vars: bindingsConfigMock.vars,
			}),
			"utf-8"
		);
		await runWrangler("types");
		expect(fs.existsSync("./worker-configuration.d.ts")).toBe(true);
		expect(fs.readFileSync("./worker-configuration.d.ts", "utf-8"))
			.toMatchInlineSnapshot(`
				"/* eslint-disable */
				// Generated by Wrangler by running \`wrangler types\` (hash: 50c3c64833b8f8973b8c4b22434d3614)
				// Runtime types generated with workerd@
				interface __BaseEnv_Env {
					SOMETHING: "asdasdfasdf";
					ANOTHER: "thing";
					OBJECT_VAR: {"enterprise":"1701-D","activeDuty":true,"captain":"Picard"};
					"some-other-var": "some-other-value";
				}
				declare namespace Cloudflare {
					interface GlobalProps {
						mainModule: typeof import("./index");
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}
				declare module "*.txt" {
					const value: string;
					export default value;
				}
				declare module "*.html" {
					const value: string;
					export default value;
				}
				declare module "*.sql" {
					const value: string;
					export default value;
				}
				declare module "*.bin" {
					const value: ArrayBuffer;
					export default value;
				}
				declare module "*.wasm" {
					const value: WebAssembly.Module;
					export default value;
				}
				declare module "*.wasm?module" {
					const value: WebAssembly.Module;
					export default value;
				}
				// Begin runtime types
				<runtime types go here>"
			`);
	});

	describe("without configured project types", () => {
		it("should create a DTS file with default module declarations for service syntax workers", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./index.ts",
				'addEventListener("fetch", event => { event.respondWith(() => new Response("")); })'
			);
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					compatibility_date: "2022-01-12",
					name: "test-name",
					main: "./index.ts",
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");
			expect(fs.existsSync("./worker-configuration.d.ts")).toBe(true);
			expect(fs.readFileSync("./worker-configuration.d.ts", "utf-8")).toContain(
				'declare module "*.html"'
			);
			expect(std.out).not.toContain('declare module "*.html"');
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				export {};
				declare global {

				}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should create DTS file for service syntax workers with runtime types only", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./index.ts",
				'addEventListener("fetch", event => { event.respondWith(() => new Response("")); })'
			);
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					compatibility_date: "2022-01-12",
					name: "test-name",
					main: "./index.ts",
				}),
				"utf-8"
			);

			await runWrangler("types");
			expect(fs.readFileSync("./worker-configuration.d.ts", "utf8"))
				.toMatchInlineSnapshot(`
					"/* eslint-disable */
					// Generated by Wrangler by running \`wrangler types\` (hash: daedd69ee0d89220db2ebf313a7839dd)
					// Runtime types generated with workerd@
					declare module "*.txt" {
						const value: string;
						export default value;
					}
					declare module "*.html" {
						const value: string;
						export default value;
					}
					declare module "*.sql" {
						const value: string;
						export default value;
					}
					declare module "*.bin" {
						const value: ArrayBuffer;
						export default value;
					}
					declare module "*.wasm" {
						const value: WebAssembly.Module;
						export default value;
					}
					declare module "*.wasm?module" {
						const value: WebAssembly.Module;
						export default value;
					}
					// Begin runtime types
					<runtime types go here>"
				`);
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				export {};
				declare global {

				}

				Generating runtime types...

				Runtime types generated.

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📖 Read about runtime types
				https://developers.cloudflare.com/workers/languages/typescript/#generate-types
				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should create a DTS file with an empty env interface for module syntax workers", async ({
			expect,
		}) => {
			fs.writeFileSync("./index.ts", "export default { async fetch () {} };");
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					compatibility_date: "2022-01-12",
					name: "test-name",
					main: "./index.ts",
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
				}
				declare namespace Cloudflare {
					interface GlobalProps {
						mainModule: typeof import("./index");
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});
	});

	it("should create a DTS file at the location that the command is executed from", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./worker-configuration.d.ts",
			"NOT THE CONTENTS OF THE GENERATED FILE"
		);
		fs.writeFileSync("./index.ts", "export default { async fetch () {} };");
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				name: "test-name",
				main: "./index.ts",
				vars: bindingsConfigMock.vars,
			}),
			"utf-8"
		);

		await expect(runWrangler("types")).rejects.toMatchInlineSnapshot(
			`[Error: A non-Wrangler worker-configuration.d.ts already exists, please rename and try again.]`
		);
		expect(fs.existsSync("./worker-configuration.d.ts")).toBe(true);
	});

	it("should log the declare global type generated and declare modules", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./index.ts",
			`addEventListener('fetch', event => {  event.respondWith(handleRequest(event.request));
		}); async function handleRequest(request) {  return new Response('Hello worker!', {headers: { 'content-type': 'text/plain' },});}`
		);
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				name: "test-name",
				main: "./index.ts",
				unsafe: bindingsConfigMock.unsafe
					? {
							bindings: bindingsConfigMock.unsafe.bindings,
							metadata: bindingsConfigMock.unsafe.metadata,
						}
					: undefined,
			}),
			"utf-8"
		);

		await runWrangler("types --include-runtime=false");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			export {};
			declare global {
				const testing_unsafe: any;
				const UNSAFE_RATELIMIT: RateLimit;
				const UNSAFE_SERVICE_BINDING: Fetcher;
			}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should accept a toml file without an entrypoint and fallback to the standard modules declarations", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				vars: bindingsConfigMock.vars,
			}),
			"utf-8"
		);

		await runWrangler("types");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				SOMETHING: "asdasdfasdf";
				ANOTHER: "thing";
				OBJECT_VAR: {"enterprise":"1701-D","activeDuty":true,"captain":"Picard"};
				"some-other-var": "some-other-value";
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			Generating runtime types...

			Runtime types generated.

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📖 Read about runtime types
			https://developers.cloudflare.com/workers/languages/typescript/#generate-types
			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should not error if expected entrypoint is not found and assume module worker", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				main: "index.ts",
				vars: bindingsConfigMock.vars,
			}),
			"utf-8"
		);
		expect(fs.existsSync("index.ts")).toEqual(false);

		await runWrangler("types --include-runtime=false");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				SOMETHING: "asdasdfasdf";
				ANOTHER: "thing";
				OBJECT_VAR: {"enterprise":"1701-D","activeDuty":true,"captain":"Picard"};
				"some-other-var": "some-other-value";
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should include secret keys from .dev.vars", async ({ expect }) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				vars: {
					myTomlVarA: "A from wrangler toml",
					myTomlVarB: "B from wrangler toml",
				},
			}),
			"utf-8"
		);

		const localVarsEnvContent = dedent`
			# Preceding comment
			SECRET_A="A from .dev.vars"
			MULTI_LINE_SECRET="A: line 1
			line 2"
			UNQUOTED_SECRET= unquoted value
		`;
		fs.writeFileSync(".dev.vars", localVarsEnvContent, "utf8");

		// Add a .env file that will be ignored due to there being a .dev.vars file
		const dotEnvContent = dedent`
			# Preceding comment
			SECRET_A="A from .dev.vars"
			MULTI_LINE_SECRET="A: line 1
			line 2"
			UNQUOTED_SECRET= unquoted value
		`;
		fs.writeFileSync(".env", dotEnvContent, "utf8");

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				myTomlVarA: "A from wrangler toml";
				myTomlVarB: "B from wrangler toml";
				SECRET_A: string;
				MULTI_LINE_SECRET: string;
				UNQUOTED_SECRET: string;
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should use explicit --env-file instead of .dev.vars when both exist", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				vars: {
					myTomlVarA: "A from wrangler toml",
				},
			}),
			"utf-8"
		);

		// Create .dev.vars with secrets that should NOT appear
		const devVarsContent = dedent`
			SECRET_FROM_DEV_VARS="should not appear"
			ANOTHER_SECRET="also should not appear"
		`;
		fs.writeFileSync(".dev.vars", devVarsContent, "utf8");

		// Create .dev.vars.template with secrets that SHOULD appear
		const templateContent = dedent`
			SECRET_FROM_TEMPLATE="should appear"
			TEMPLATE_ONLY="only in template"
		`;
		fs.writeFileSync(".dev.vars.template", templateContent, "utf8");

		await runWrangler(
			"types --include-runtime=false --env-file=.dev.vars.template"
		);

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				myTomlVarA: "A from wrangler toml";
				SECRET_FROM_TEMPLATE: string;
				TEMPLATE_ONLY: string;
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
		// Verify that .dev.vars secrets are NOT included
		const out = std.out;
		expect(out).not.toContain("SECRET_FROM_DEV_VARS");
		expect(out).not.toContain("ANOTHER_SECRET");
	});

	it("should not report stale types when --env-file is used and .dev.vars exists (--check)", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				vars: {
					myTomlVarA: "A from wrangler jsonc",
				},
			}),
			"utf-8"
		);

		// Create .dev.vars with secrets that should NOT appear
		const devVarsContent = dedent`
			SECRET_FROM_DEV_VARS="should not appear"
		`;
		fs.writeFileSync(".dev.vars", devVarsContent, "utf8");

		// Create an empty env file (cross-platform alternative to /dev/null)
		fs.writeFileSync(".env.empty", "", "utf8");

		// Generate types with --env-file pointing at an empty file (no .dev.vars loading)
		await runWrangler("types --include-runtime=false --env-file=.env.empty");

		// Run --check with --env-file pointing at empty file - should not report stale
		await runWrangler(
			"types --check --include-runtime=false --env-file=.env.empty"
		);

		expect(std.out).toContain(
			"Types at worker-configuration.d.ts are up to date."
		);
	});

	it("should report types as up to date for multi-worker setup without re-passing -c flags (--check)", async ({
		expect,
	}) => {
		fs.mkdirSync("primary", { recursive: true });
		fs.mkdirSync("secondary", { recursive: true });

		fs.writeFileSync(
			"./primary/index.ts",
			`export default { async fetch() { return new Response("ok"); } };`,
			"utf-8"
		);
		fs.writeFileSync(
			"./primary/wrangler.jsonc",
			JSON.stringify({
				name: "primary-worker",
				main: "./index.ts",
				compatibility_date: "2024-01-01",
				services: [{ binding: "SECONDARY", service: "secondary-worker" }],
			}),
			"utf-8"
		);

		fs.writeFileSync(
			"./secondary/index.ts",
			`export default { async fetch() { return new Response("ok"); } };`,
			"utf-8"
		);
		fs.writeFileSync(
			"./secondary/wrangler.jsonc",
			JSON.stringify({
				name: "secondary-worker",
				main: "./index.ts",
				compatibility_date: "2024-01-01",
			}),
			"utf-8"
		);

		// Generate types with both configs
		await runWrangler(
			"types --include-runtime=false -c primary/wrangler.jsonc -c secondary/wrangler.jsonc --path primary/worker-configuration.d.ts"
		);

		// --check with only the primary -c (no secondary -c) should still detect
		// the types as up to date by recovering the secondary config from the header.
		await runWrangler(
			"types --check --include-runtime=false -c primary/wrangler.jsonc --path primary/worker-configuration.d.ts"
		);

		expect(std.out).toContain(
			"Types at primary/worker-configuration.d.ts are up to date."
		);
	});

	it("should include secret keys from .env, if there is no .dev.vars", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				vars: {
					myTomlVarA: "A from wrangler toml",
					myTomlVarB: "B from wrangler toml",
				},
			}),
			"utf-8"
		);

		const dotEnvContent = dedent`
		# Preceding comment
		SECRET_A_DOT_ENV="A from .env"
		MULTI_LINE_SECRET="A: line 1
		line 2"
		UNQUOTED_SECRET= unquoted value
		`;
		fs.writeFileSync(".env", dotEnvContent, "utf8");

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				myTomlVarA: "A from wrangler toml";
				myTomlVarB: "B from wrangler toml";
				SECRET_A_DOT_ENV: string;
				MULTI_LINE_SECRET: string;
				UNQUOTED_SECRET: string;
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should allow opting out of strict-vars", async ({ expect }) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				vars: {
					varStr: "A from wrangler toml",
					varArrNum: [1, 2, 3],
					varArrMix: [1, "two", 3, true],
					varArrEmpty: [],
					varObj: { test: true },
				},
			}),
			"utf-8"
		);

		await runWrangler("types --strict-vars=false --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				varStr: string;
				varArrNum: number[];
				varArrMix: (boolean|number|string)[];
				varArrEmpty: unknown[];
				varObj: object;
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should use native Container image types without a generated environment binding", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				name: "test-name",
				durable_objects: {
					bindings: [
						{
							name: "SANDBOX",
							class_name: "Sandbox",
						},
					],
				},
				migrations: [
					{
						tag: "v1",
						new_sqlite_classes: ["Sandbox"],
					},
				],
				containers: [
					{
						class_name: "Sandbox",
						scheduling_policy: "durable_object",
						images: {
							sandbox: {
								dockerfile: "./Dockerfile",
							},
							tools: {
								dockerfile: "./Dockerfile.tools",
							},
						},
					},
				],
			}),
			"utf-8"
		);

		await runWrangler("types --include-runtime=false");

		const generated = fs.readFileSync("worker-configuration.d.ts", "utf-8");
		expect(generated).toContain(dedent`
			interface __BaseEnv_Env {
				SANDBOX: DurableObjectNamespace /* Sandbox */;
			}
		`);
	});

	it("should not generate an images binding for url_transformations alone", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				name: "test-name",
				vars: { MY_VAR: "a" },
				images: { url_transformations: { enabled: true } },
			}),
			"utf-8"
		);

		await runWrangler("types --include-runtime=false");

		const generated = fs.readFileSync("worker-configuration.d.ts", "utf-8");
		expect(generated).toContain(dedent`
			interface __BaseEnv_Env {
				MY_VAR: "a";
			}
		`);
		expect(generated).not.toContain("ImagesBinding");
	});

	it("should throw for an images block with neither binding nor url_transformations in an inactive environment", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				name: "test-name",
				vars: { MY_VAR: "a" },
				env: { staging: { images: {} } },
			}),
			"utf-8"
		);

		await expect(runWrangler("types --include-runtime=false")).rejects.toThrow(
			'"env.staging.images" bindings should have a string "binding" field but got {}.'
		);
	});

	it("should override vars with secrets", async ({ expect }) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				vars: {
					MY_VARIABLE_A: "my variable",
					MY_VARIABLE_B: { variable: true },
				},
			}),
			"utf-8"
		);

		const localVarsEnvContent = dedent`
		# Preceding comment
		MY_VARIABLE_A = "my secret"
		MY_VARIABLE_B = "my secret A"
		`;
		fs.writeFileSync(".dev.vars", localVarsEnvContent, "utf8");

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				MY_VARIABLE_A: string;
				MY_VARIABLE_B: string;
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should generate types from config `secrets.required`", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				secrets: { required: ["API_KEY", "DB_PASSWORD"] },
			}),
			"utf-8"
		);

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				API_KEY: string;
				DB_PASSWORD: string;
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should ignore .dev.vars when config `secrets` is defined", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				secrets: { required: ["API_KEY"] },
			}),
			"utf-8"
		);

		fs.writeFileSync(
			".dev.vars",
			'DEV_VARS_SECRET="should not appear"\n',
			"utf8"
		);

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				API_KEY: string;
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should ignore .env when config `secrets` is defined", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				secrets: { required: ["API_KEY"] },
			}),
			"utf-8"
		);

		fs.writeFileSync(".env", 'DOT_ENV_SECRET="should not appear"\n', "utf8");

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				API_KEY: string;
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should generate types for per-env config `secrets`", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				secrets: { required: ["API_KEY"] },
				env: {
					staging: {
						secrets: {
							required: ["API_KEY", "DEBUG_TOKEN"],
						},
					},
					production: {
						secrets: {
							required: ["API_KEY", "PROD_DB_PASSWORD"],
						},
					},
				},
			}),
			"utf-8"
		);

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				API_KEY: string;
				DEBUG_TOKEN?: string;
				PROD_DB_PASSWORD?: string;
			}
			declare namespace Cloudflare {
				interface StagingEnv {
					API_KEY: string;
					DEBUG_TOKEN: string;
				}
				interface ProductionEnv {
					API_KEY: string;
					PROD_DB_PASSWORD: string;
				}
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should not fall back to .dev.vars for envs without `secrets` when another env declares `secrets`", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				env: {
					staging: {
						secrets: { required: ["STAGING_KEY"] },
					},
					production: {},
				},
			}),
			"utf-8"
		);

		fs.writeFileSync(
			".dev.vars",
			'FALLBACK_SECRET="should not appear"\n',
			"utf8"
		);

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				STAGING_KEY?: string;
			}
			declare namespace Cloudflare {
				interface StagingEnv {
					STAGING_KEY: string;
				}
				interface ProductionEnv {}
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("should exclude .dev.vars keys when `secrets` is declared without `required`", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				secrets: {},
			}),
			"utf-8"
		);

		fs.writeFileSync(".dev.vars", 'SHOULD_NOT_APPEAR="hidden"\n', "utf8");

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	it("various different types of vars", async ({ expect }) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				vars: {
					"var-a": '"a\\""',
					"var-a-1": '"a\\\\"',
					"var-a-b": '"a\\\\b"',
					"var-a-b-": '"a\\\\b\\""',
					1: 1,
					12345: 12345,
					true: true,
					false: false,
					"multi\nline\nvar": "this\nis\na\nmulti\nline\nvariable!",
				},
			}),
			"utf-8"
		);
		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				"1": 1;
				"12345": 12345;
				"var-a": "/"a///"/"";
				"var-a-1": "/"a/////"";
				"var-a-b": "/"a////b/"";
				"var-a-b-": "/"a////b///"/"";
				true: true;
				false: false;
				"multi/nline/nvar": "this/nis/na/nmulti/nline/nvariable!";
			}
			declare namespace Cloudflare {
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
			"
		`);
	});

	describe("vars present in multiple environments", () => {
		beforeEach(() => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					vars: {
						MY_VAR: "a var",
						MY_VAR_A: "A (dev)",
						MY_VAR_B: { value: "B (dev)" },
						MY_VAR_C: ["a", "b", "c"],
					},
					env: {
						production: {
							vars: {
								MY_VAR: "a var",
								MY_VAR_A: "A (prod)",
								MY_VAR_B: { value: "B (prod)" },
								MY_VAR_C: [1, 2, 3],
							},
						},
						staging: {
							vars: {
								MY_VAR_A: "A (stag)",
							},
						},
					},
				}),
				"utf-8"
			);
		});

		it("should produce string and union types for variables (default)", async ({
			expect,
		}) => {
			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					MY_VAR?: "a var";
					MY_VAR_A: "A (prod)" | "A (stag)" | "A (dev)";
					MY_VAR_B?: {"value":"B (prod)"} | {"value":"B (dev)"};
					MY_VAR_C?: [1,2,3] | ["a","b","c"];
				}
				declare namespace Cloudflare {
					interface ProductionEnv {
						MY_VAR: "a var";
						MY_VAR_A: "A (prod)";
						MY_VAR_B: {"value":"B (prod)"};
						MY_VAR_C: [1,2,3];
					}
					interface StagingEnv {
						MY_VAR_A: "A (stag)";
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should produce non-strict types for variables (with --strict-vars=false)", async ({
			expect,
		}) => {
			await runWrangler("types --strict-vars=false --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					MY_VAR?: string;
					MY_VAR_A: string;
					MY_VAR_B?: object;
					MY_VAR_C?: number[] | string[];
				}
				declare namespace Cloudflare {
					interface ProductionEnv {
						MY_VAR: string;
						MY_VAR_A: string;
						MY_VAR_B: object;
						MY_VAR_C: number[];
					}
					interface StagingEnv {
						MY_VAR_A: string;
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});
	});

	describe("bindings present in multiple environments", () => {
		it("should collect bindings from all environments when no --env is specified", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					d1_databases: [
						{
							binding: "D1_TOP",
							database_id: "top-d1-id",
							database_name: "top",
						},
					],
					kv_namespaces: [
						{
							binding: "KV_TOP",
							id: "top-kv-id",
						},
					],
					env: {
						staging: {
							d1_databases: [
								{
									binding: "D1_STAGING",
									database_id: "staging-d1-id",
									database_name: "staging",
								},
							],
							kv_namespaces: [
								{
									binding: "KV_STAGING",
									id: "staging-kv-id",
								},
							],
						},
						production: {
							kv_namespaces: [
								{
									binding: "KV_PROD",
									id: "prod-kv-id",
								},
							],
							r2_buckets: [
								{
									binding: "R2_PROD",
									bucket_name: "prod-bucket",
								},
							],
						},
					},
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					KV_STAGING?: KVNamespace;
					D1_STAGING?: D1Database;
					KV_PROD?: KVNamespace;
					R2_PROD?: R2Bucket;
					KV_TOP?: KVNamespace;
					D1_TOP?: D1Database;
				}
				declare namespace Cloudflare {
					interface StagingEnv {
						KV_STAGING: KVNamespace;
						D1_STAGING: D1Database;
					}
					interface ProductionEnv {
						KV_PROD: KVNamespace;
						R2_PROD: R2Bucket;
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should only collect bindings from the specified environment when --env is used", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					kv_namespaces: [
						{
							binding: "KV_TOP",
							id: "top-kv-id",
						},
					],
					env: {
						staging: {
							d1_databases: [
								{
									binding: "D1_STAGING",
									database_id: "staging-d1-id",
									database_name: "staging",
								},
							],
							kv_namespaces: [
								{
									binding: "KV_STAGING",
									id: "staging-kv-id",
								},
							],
						},
						production: {
							kv_namespaces: [
								{
									binding: "KV_PROD",
									id: "prod-kv-id",
								},
							],
						},
					},
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false --env staging");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					KV_STAGING: KVNamespace;
					D1_STAGING: D1Database;
				}
				declare namespace Cloudflare {
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should deduplicate bindings with the same name across environments", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					kv_namespaces: [
						{
							binding: "MY_KV",
							id: "top-kv-id",
						},
					],
					env: {
						staging: {
							kv_namespaces: [
								{
									binding: "MY_KV",
									id: "staging-kv-id",
								},
							],
						},
						production: {
							kv_namespaces: [
								{
									binding: "MY_KV",
									id: "prod-kv-id",
								},
							],
						},
					},
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					MY_KV: KVNamespace;
				}
				declare namespace Cloudflare {
					interface StagingEnv {
						MY_KV: KVNamespace;
					}
					interface ProductionEnv {
						MY_KV: KVNamespace;
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should produce union types when binding name has different types across environments", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					kv_namespaces: [
						{
							binding: "CACHE",
							id: "kv-id",
						},
					],
					env: {
						staging: {
							r2_buckets: [
								{
									binding: "CACHE",
									bucket_name: "r2-bucket",
								},
							],
						},
					},
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					CACHE: R2Bucket | KVNamespace;
				}
				declare namespace Cloudflare {
					interface StagingEnv {
						CACHE: R2Bucket;
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should error when a binding is missing its binding name in an environment", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					kv_namespaces: [
						{
							binding: "KV_TOP",
							id: "top-kv-id",
						},
					],
					env: {
						staging: {
							// Empty object with no binding property should error
							kv_namespaces: [{}],
						},
					},
				}),
				"utf-8"
			);

			await expect(
				runWrangler("types --include-runtime=false")
			).rejects.toThrow(
				/Processing wrangler\.jsonc configuration:\n\s+- "env\.staging" environment configuration\n\s+- "env\.staging\.kv_namespaces\[0\]" bindings should have a string "binding" field but got \{\}/
			);
		});

		it("should error when a binding is missing its binding name at top-level", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					r2_buckets: [
						{
							bucket_name: "my-bucket",
						},
					],
				}),
				"utf-8"
			);

			await expect(
				runWrangler("types --include-runtime=false")
			).rejects.toThrow(
				/Processing wrangler\.jsonc configuration:\n\s+- "r2_buckets\[0\]" bindings should have a string "binding" field/
			);
		});

		it("should collect vars only from specified environment with --env", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					vars: {
						MY_VAR: "top-level",
					},
					env: {
						staging: {
							vars: {
								MY_VAR: "staging",
								STAGING_ONLY: "staging-only-value",
							},
						},
						production: {
							vars: {
								MY_VAR: "production",
								PROD_ONLY: "prod-only-value",
							},
						},
					},
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false --env staging");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					MY_VAR: "staging";
					STAGING_ONLY: "staging-only-value";
				}
				declare namespace Cloudflare {
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should mark bindings as optional if not present in all environments", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					kv_namespaces: [{ binding: "KV_SHARED", id: "top-kv" }],
					env: {
						staging: {
							kv_namespaces: [
								{ binding: "KV_SHARED", id: "staging-kv" },
								{ binding: "KV_STAGING_ONLY", id: "staging-only" },
							],
						},
						production: {
							kv_namespaces: [
								{ binding: "KV_SHARED", id: "prod-kv" },
								{ binding: "KV_PROD_ONLY", id: "prod-only" },
							],
						},
					},
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					KV_SHARED: KVNamespace;
					KV_STAGING_ONLY?: KVNamespace;
					KV_PROD_ONLY?: KVNamespace;
				}
				declare namespace Cloudflare {
					interface StagingEnv {
						KV_SHARED: KVNamespace;
						KV_STAGING_ONLY: KVNamespace;
					}
					interface ProductionEnv {
						KV_SHARED: KVNamespace;
						KV_PROD_ONLY: KVNamespace;
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should not include top-level bindings in per-environment interfaces", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					kv_namespaces: [{ binding: "KV_TOP_ONLY", id: "top-kv" }],
					env: {
						staging: {
							d1_databases: [
								{
									binding: "D1_STAGING",
									database_id: "staging-d1",
									database_name: "staging",
								},
							],
						},
					},
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					D1_STAGING?: D1Database;
					KV_TOP_ONLY?: KVNamespace;
				}
				declare namespace Cloudflare {
					interface StagingEnv {
						D1_STAGING: D1Database;
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should include secrets in per-environment interfaces since they are inherited", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					env: {
						staging: {
							kv_namespaces: [{ binding: "KV_STAGING", id: "staging-kv" }],
						},
					},
				}),
				"utf-8"
			);

			fs.writeFileSync("./.dev.vars", "MY_SECRET=secret-value\n", "utf-8");

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					KV_STAGING?: KVNamespace;
					MY_SECRET: string;
				}
				declare namespace Cloudflare {
					interface StagingEnv {
						KV_STAGING: KVNamespace;
						MY_SECRET: string;
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should mark inheritable bindings as required when defined at top-level", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					assets: {
						binding: "ASSETS",
						directory: "/assets",
					},
					env: {
						staging: {
							kv_namespaces: [
								{
									binding: "KV_STAGING",
									id: "staging-kv",
								},
							],
						},
						production: {
							kv_namespaces: [
								{
									binding: "KV_PROD",
									id: "prod-kv",
								},
							],
						},
					},
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					KV_STAGING?: KVNamespace;
					ASSETS: Fetcher;
					KV_PROD?: KVNamespace;
				}
				declare namespace Cloudflare {
					interface StagingEnv {
						KV_STAGING: KVNamespace;
						ASSETS: Fetcher;
					}
					interface ProductionEnv {
						KV_PROD: KVNamespace;
						ASSETS: Fetcher;
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should allow inheritable bindings to be overridden in named environments", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					assets: {
						binding: "ASSETS",
						directory: "/assets",
					},
					env: {
						staging: {
							assets: {
								binding: "STAGING_ASSETS",
								directory: "/staging-assets",
							},
						},
						production: {
							// Uses inherited `ASSETS` binding from top-level
						},
					},
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					STAGING_ASSETS?: Fetcher;
					ASSETS?: Fetcher;
				}
				declare namespace Cloudflare {
					interface StagingEnv {
						STAGING_ASSETS: Fetcher;
					}
					interface ProductionEnv {
						ASSETS: Fetcher;
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should mark inheritable bindings as optional when only defined in some environments", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					env: {
						staging: {
							assets: {
								binding: "ASSETS",
								directory: "/assets",
							},
						},
						production: {
							kv_namespaces: [
								{
									binding: "KV_PROD",
									id: "prod-kv",
								},
							],
						},
					},
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					ASSETS?: Fetcher;
					KV_PROD?: KVNamespace;
				}
				declare namespace Cloudflare {
					interface StagingEnv {
						ASSETS: Fetcher;
					}
					interface ProductionEnv {
						KV_PROD: KVNamespace;
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should not inherit top-level inheritable bindings when env defines the property without a binding", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					assets: {
						binding: "ASSETS",
						directory: "/assets",
					},
					env: {
						staging: {
							// Defines assets but without a `binding` property - should NOT inherit top-level binding
							assets: {
								directory: "/staging-assets",
							},
						},
						production: {
							// Does NOT define `assets` at all - should inherit top-level binding
							kv_namespaces: [
								{
									binding: "KV_PROD",
									id: "prod-kv",
								},
							],
						},
					},
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					KV_PROD?: KVNamespace;
					ASSETS?: Fetcher;
				}
				declare namespace Cloudflare {
					interface StagingEnv {}
					interface ProductionEnv {
						KV_PROD: KVNamespace;
						ASSETS: Fetcher;
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should produce union types for vars with different values across environments", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					vars: { DEBUG: "false" },
					env: {
						staging: {
							vars: { DEBUG: "true" },
						},
						production: {
							vars: { DEBUG: "false" },
						},
					},
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					DEBUG: "true" | "false";
				}
				declare namespace Cloudflare {
					interface StagingEnv {
						DEBUG: "true";
					}
					interface ProductionEnv {
						DEBUG: "false";
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should generate simple Env when no environments are defined", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					kv_namespaces: [{ binding: "MY_KV", id: "kv-id" }],
					vars: { MY_VAR: "value" },
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					MY_KV: KVNamespace;
					MY_VAR: "value";
				}
				declare namespace Cloudflare {
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});

		it("should error when environment names would collide after conversion", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					env: {
						"my-env": {
							vars: { A: "a" },
						},
						my_env: {
							vars: { B: "b" },
						},
					},
				}),
				"utf-8"
			);

			await expect(
				runWrangler("types --include-runtime=false")
			).rejects.toThrow(
				/Environment names "my-env" and "my_env" both convert to interface name "MyEnv"/
			);
		});
	});

	describe("customization", () => {
		describe("env", () => {
			it("should allow the user to customize the interface name", async ({
				expect,
			}) => {
				fs.writeFileSync(
					"./wrangler.jsonc",
					JSON.stringify({
						vars: bindingsConfigMock.vars,
					}),
					"utf-8"
				);

				await runWrangler(
					"types --include-runtime=false --env-interface CloudflareEnv"
				);
				expect(std.out).toMatchInlineSnapshot(`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					Generating project types...

					interface __BaseEnv_CloudflareEnv {
						SOMETHING: "asdasdfasdf";
						ANOTHER: "thing";
						OBJECT_VAR: {"enterprise":"1701-D","activeDuty":true,"captain":"Picard"};
						"some-other-var": "some-other-value";
					}
					declare namespace Cloudflare {
						interface Env extends __BaseEnv_CloudflareEnv {}
					}
					interface CloudflareEnv extends __BaseEnv_CloudflareEnv {}

					────────────────────────────────────────────────────────────
					✨ Types written to worker-configuration.d.ts

					📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
					"
				`);
			});

			it("should error if --env-interface is specified with no argument", async ({
				expect,
			}) => {
				fs.writeFileSync(
					"./wrangler.jsonc",
					JSON.stringify({
						vars: bindingsConfigMock.vars,
					}),
					"utf-8"
				);

				await expect(runWrangler("types --env-interface")).rejects.toThrow(
					`Not enough arguments following: env-interface`
				);
			});

			it("should error if an invalid interface identifier is provided to --env-interface", async ({
				expect,
			}) => {
				fs.writeFileSync(
					"./wrangler.jsonc",
					JSON.stringify({
						vars: bindingsConfigMock.vars,
					}),
					"utf-8"
				);

				const invalidInterfaceNames = [
					"Cloudflare Env",
					"1",
					"123Env",
					"cloudflare-env",
					"env()v",
					"{}",
				];

				for (const interfaceName of invalidInterfaceNames) {
					await expect(
						runWrangler(`types --env-interface '${interfaceName}'`)
					).rejects.toThrow(
						/The provided env-interface value .*? does not satisfy the validation regex/
					);
				}
			});

			it("should error if --env-interface is used with a service-syntax worker", async ({
				expect,
			}) => {
				fs.writeFileSync(
					"./index.ts",
					`addEventListener('fetch', event => {  event.respondWith(handleRequest(event.request));
				}); async function handleRequest(request) {  return new Response('Hello worker!', {headers: { 'content-type': 'text/plain' },});}`
				);
				fs.writeFileSync(
					"./wrangler.jsonc",
					JSON.stringify({
						name: "test-name",
						main: "./index.ts",
						vars: bindingsConfigMock.vars,
					}),
					"utf-8"
				);

				await expect(
					runWrangler("types --env-interface CloudflareEnv")
				).rejects.toThrow(
					"An env-interface value has been provided but the worker uses the incompatible Service Worker syntax"
				);
			});
		});

		describe("output file", () => {
			it("should allow the user to specify where to write the result", async ({
				expect,
			}) => {
				fs.writeFileSync(
					"./wrangler.jsonc",
					JSON.stringify({
						compatibility_date: "2022-01-12",
						vars: bindingsConfigMock.vars,
					}),
					"utf-8"
				);

				await runWrangler("types cloudflare-env.d.ts");

				expect(fs.existsSync("./worker-configuration.d.ts")).toBe(false);

				expect(fs.readFileSync("./cloudflare-env.d.ts", "utf-8"))
					.toMatchInlineSnapshot(`
						"/* eslint-disable */
						// Generated by Wrangler by running \`wrangler types cloudflare-env.d.ts\` (hash: fcbccec9749c2d308c656acbd6774e9b)
						// Runtime types generated with workerd@
						interface __BaseEnv_Env {
							SOMETHING: "asdasdfasdf";
							ANOTHER: "thing";
							OBJECT_VAR: {"enterprise":"1701-D","activeDuty":true,"captain":"Picard"};
							"some-other-var": "some-other-value";
						}
						declare namespace Cloudflare {
							interface Env extends __BaseEnv_Env {}
						}
						interface Env extends __BaseEnv_Env {}
						declare module "*.txt" {
							const value: string;
							export default value;
						}
						declare module "*.html" {
							const value: string;
							export default value;
						}
						declare module "*.sql" {
							const value: string;
							export default value;
						}
						declare module "*.bin" {
							const value: ArrayBuffer;
							export default value;
						}
						declare module "*.wasm" {
							const value: WebAssembly.Module;
							export default value;
						}
						declare module "*.wasm?module" {
							const value: WebAssembly.Module;
							export default value;
						}
						// Begin runtime types
						<runtime types go here>"
					`);
			});

			it("should error if the user points to a non-d.ts file", async ({
				expect,
			}) => {
				fs.writeFileSync(
					"./wrangler.jsonc",
					JSON.stringify({
						vars: bindingsConfigMock.vars,
					}),
					"utf-8"
				);

				const invalidPaths = [
					"index.ts",
					"worker.js",
					"file.txt",
					"env.d",
					"env",
				];

				for (const path of invalidPaths) {
					await expect(runWrangler(`types ${path}`)).rejects.toThrow(
						/The provided output path '.*?' does not point to a declaration file/
					);
				}
			});

			it("should error if both --include-env and --include-runtime are false", async ({
				expect,
			}) => {
				fs.writeFileSync(
					"./wrangler.jsonc",
					JSON.stringify({
						vars: bindingsConfigMock.vars,
					}),
					"utf-8"
				);

				await expect(
					runWrangler("types --include-env=false --include-runtime=false")
				).rejects.toThrow(
					"At least one of --include-env or --include-runtime must be enabled."
				);
			});
		});

		it("should allow multiple customizations to be applied together", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					vars: bindingsConfigMock.vars,
				}),
				"utf-8"
			);

			await runWrangler(
				"types --env-interface MyCloudflareEnvInterface my-cloudflare-env-interface.d.ts"
			);

			expect(fs.readFileSync("./my-cloudflare-env-interface.d.ts", "utf-8"))
				.toMatchInlineSnapshot(`
					"/* eslint-disable */
					// Generated by Wrangler by running \`wrangler types --env-interface=MyCloudflareEnvInterface my-cloudflare-env-interface.d.ts\` (hash: 0459c01bccb746163afcb581d242e1d3)
					// Runtime types generated with workerd@
					interface __BaseEnv_MyCloudflareEnvInterface {
						SOMETHING: "asdasdfasdf";
						ANOTHER: "thing";
						OBJECT_VAR: {"enterprise":"1701-D","activeDuty":true,"captain":"Picard"};
						"some-other-var": "some-other-value";
					}
					declare namespace Cloudflare {
						interface Env extends __BaseEnv_MyCloudflareEnvInterface {}
					}
					interface MyCloudflareEnvInterface extends __BaseEnv_MyCloudflareEnvInterface {}
					declare module "*.txt" {
						const value: string;
						export default value;
					}
					declare module "*.html" {
						const value: string;
						export default value;
					}
					declare module "*.sql" {
						const value: string;
						export default value;
					}
					declare module "*.bin" {
						const value: ArrayBuffer;
						export default value;
					}
					declare module "*.wasm" {
						const value: WebAssembly.Module;
						export default value;
					}
					declare module "*.wasm?module" {
						const value: WebAssembly.Module;
						export default value;
					}
					// Begin runtime types
					<runtime types go here>"
				`);
		});
	});

	describe("runtime types output", () => {
		beforeEach(() => {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					compatibility_date: "2022-12-12",
					vars: {
						"var-a": "a",
					},
				}),
				"utf-8"
			);
		});
		it("errors helpfully if you use --experimental-include-runtime", async ({
			expect,
		}) => {
			await expect(runWrangler("types --experimental-include-runtime")).rejects
				.toMatchInlineSnapshot(`
				[Error: You no longer need to use --experimental-include-runtime.
				\`wrangler types\` will now generate runtime types in the same file as the Env types.
				You should delete the old runtime types file, and remove it from your tsconfig.json.
				Then rerun \`wrangler types\`.]
			`);
		});
		it("prints something helpful if you have @cloudflare/workers-types", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./tsconfig.json",
				JSON.stringify({
					compilerOptions: { types: ["@cloudflare/workers-types"] },
				})
			);
			await runWrangler("types --include-env=false");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating runtime types...

				Runtime types generated.

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				Action required Migrate from @cloudflare/workers-types to generated runtime types
				\`wrangler types\` now generates runtime types and supersedes @cloudflare/workers-types.
				You should now uninstall @cloudflare/workers-types and remove it from your tsconfig.json.

				📖 Read about runtime types
				https://developers.cloudflare.com/workers/languages/typescript/#generate-types
				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});
		it("prints something helpful if you have a runtime file at the old default location", async ({
			expect,
		}) => {
			fs.writeFileSync(
				"./tsconfig.json",
				JSON.stringify({
					compilerOptions: {
						types: [
							"./wrangler/types/runtime.d.ts",
							"worker-configuration.d.ts",
						],
					},
				})
			);
			fs.mkdirSync("./.wrangler/types", { recursive: true });
			fs.writeFileSync("./.wrangler/types/runtime.d.ts", "blah");
			await runWrangler("types --include-env=false");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating runtime types...

				Runtime types generated.

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				Action required Remove the old runtime.d.ts file
				\`wrangler types\` now outputs runtime and Env types in one file.
				You can now delete the ./.wrangler/types/runtime.d.ts and update your tsconfig.json\`

				📖 Read about runtime types
				https://developers.cloudflare.com/workers/languages/typescript/#generate-types
				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});
	});

	it("should generate types for VPC services bindings", async ({ expect }) => {
		fs.writeFileSync(
			"./index.ts",
			`export default { async fetch(request, env) { return await env.VPC_API.fetch(request); } };`
		);
		fs.writeFileSync(
			"./wrangler.json",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				name: "test-vpc-services",
				main: "./index.ts",
				vpc_services: [
					{
						binding: "VPC_API",
						service_id: "0199295b-b3ac-7760-8246-bca40877b3e9",
					},
					{
						binding: "VPC_DATABASE",
						service_id: "0299295b-b3ac-7760-8246-bca40877b3e0",
					},
				],
			}),
			"utf-8"
		);

		await runWrangler("types --include-runtime=false");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				VPC_API: Fetcher;
				VPC_DATABASE: Fetcher;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
				}
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.json file.
			"
		`);
	});

	it("should generate types for OIDC token bindings", async ({ expect }) => {
		fs.writeFileSync(
			"./index.ts",
			`export default { async fetch(request, env) { return new Response(await env.API_TOKEN.getToken()); } };`
		);
		fs.writeFileSync(
			"./wrangler.json",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				name: "test-oidc-tokens",
				main: "./index.ts",
				oidc_tokens: [
					{ binding: "API_TOKEN", audience: "https://api.example.com" },
					{
						binding: "RSA_TOKEN",
						audience: "api://token-exchange",
						alg: "RS256",
					},
				],
			}),
			"utf-8"
		);

		await runWrangler("types --include-runtime=false");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				API_TOKEN: OidcTokenBinding;
				RSA_TOKEN: OidcTokenBinding;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
				}
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.json file.
			"
		`);
	});

	it("should generate a type per provider for federated credential bindings", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./index.ts",
			`export default { async fetch(request, env) { return env.ORDERS_AWS.fetch(request); } };`
		);
		fs.writeFileSync(
			"./wrangler.json",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				name: "test-federated-credentials",
				main: "./index.ts",
				federated_credentials: [
					{
						binding: "ORDERS_AWS",
						provider: "aws",
						role_arn: "arn:aws:iam::123456789012:role/orders-worker",
						region: "eu-west-1",
					},
					{
						binding: "VERTEX",
						provider: "gcp",
						workload_identity_provider:
							"projects/1/locations/global/workloadIdentityPools/workers/providers/cloudflare",
					},
					{
						binding: "CLAUDE",
						provider: "anthropic",
						organization_id: "6b1f7c2e-8d3a-4f5b-9c0d-1e2f3a4b5c6d",
						federation_rule_id: "fdrl_01AbCdEfGh",
					},
					{
						binding: "OPENAI",
						provider: "openai",
						identity_provider_id: "idp_abc123",
						service_account_id: "svcacct_abc123",
					},
				],
			}),
			"utf-8"
		);

		await runWrangler("types --include-runtime=false");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				ORDERS_AWS: AwsCredentialBinding;
				VERTEX: GcpCredentialBinding;
				CLAUDE: AnthropicCredentialBinding;
				OPENAI: OpenAiCredentialBinding;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
				}
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.json file.
			"
		`);
	});

	it("should generate types for VPC networks bindings", async ({ expect }) => {
		fs.writeFileSync(
			"./index.ts",
			`export default { async fetch(request, env) { return await env.VPC_NET.fetch(request); } };`
		);
		fs.writeFileSync(
			"./wrangler.json",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				name: "test-vpc-networks",
				main: "./index.ts",
				vpc_networks: [
					{
						binding: "VPC_NET",
						tunnel_id: "0199295b-b3ac-7760-8246-bca40877b3e9",
					},
					{
						binding: "VPC_NET_B",
						tunnel_id: "0299295b-b3ac-7760-8246-bca40877b3e0",
					},
				],
			}),
			"utf-8"
		);

		await runWrangler("types --include-runtime=false");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				VPC_NET: Fetcher;
				VPC_NET_B: Fetcher;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
				}
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.json file.
			"
		`);
	});

	it("should generate types for VPC networks bindings with network_id", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./index.ts",
			`export default { async fetch(request, env) { return await env.VPC_MESH.fetch(request); } };`
		);
		fs.writeFileSync(
			"./wrangler.json",
			JSON.stringify({
				compatibility_date: "2022-01-12",
				name: "test-vpc-networks-mesh",
				main: "./index.ts",
				vpc_networks: [
					{
						binding: "VPC_MESH",
						network_id: "cf1:network",
					},
				],
			}),
			"utf-8"
		);

		await runWrangler("types --include-runtime=false");
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				VPC_MESH: Fetcher;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
				}
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.json file.
			"
		`);
	});

	describe("declarative Durable Object `exports`", () => {
		it("populates `durableNamespaces` from live `exports` entries (including unbound + `expecting-transfer`) and excludes tombstones", async ({
			expect,
		}) => {
			// `UnboundDO` and `IncomingDO` are reachable only through `ctx.exports`.
			fs.writeFileSync(
				"./index.ts",
				`import { DurableObject } from "cloudflare:workers";
export class BoundDO extends DurableObject {}
export class UnboundDO extends DurableObject {}
export class IncomingDO extends DurableObject {}
export default { async fetch() { return new Response("ok"); } };`
			);
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					compatibility_date: "2026-01-01",
					name: "test-exports-types",
					main: "./index.ts",
					durable_objects: {
						bindings: [{ name: "BOUND_DO", class_name: "BoundDO" }],
					},
					exports: {
						BoundDO: { type: "durable-object", storage: "sqlite" },
						UnboundDO: { type: "durable-object", storage: "sqlite" },
						IncomingDO: {
							type: "durable-object",
							state: "expecting-transfer",
							storage: "sqlite",
							transfer_from: "source-worker",
						},
						// Tombstones must not appear in `durableNamespaces`.
						OldGone: { type: "durable-object", state: "deleted" },
						LegacyName: {
							type: "durable-object",
							state: "renamed",
							renamed_to: "BoundDO",
						},
					},
				}),
				"utf-8"
			);

			await runWrangler("types --include-runtime=false");

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Generating project types...

				interface __BaseEnv_Env {
					BOUND_DO: DurableObjectNamespace<import("./index").BoundDO>;
				}
				declare namespace Cloudflare {
					interface GlobalProps {
						mainModule: typeof import("./index");
						durableNamespaces: "BoundDO" | "UnboundDO" | "IncomingDO";
					}
					interface Env extends __BaseEnv_Env {}
				}
				interface Env extends __BaseEnv_Env {}

				────────────────────────────────────────────────────────────
				✨ Types written to worker-configuration.d.ts

				📣 Remember to rerun 'wrangler types' after you change your wrangler.jsonc file.
				"
			`);
		});
	});
});

describe("generate types - API", () => {
	const std = mockConsoleMethods();
	runInTempDir();

	beforeEach(() => {
		for (const configPath of [
			"./wrangler.jsonc",
			"./wrangler.json",
			"./wrangler.toml",
		]) {
			if (fs.existsSync(configPath)) {
				fs.unlinkSync(configPath);
			}
		}

		vi.spyOn(generateRuntime, "generateRuntimeTypes").mockImplementation(
			async () => ({
				runtimeHeader: "// Runtime types generated with workerd@",
				runtimeTypes: "<runtime types go here>",
			})
		);
	});

	it("supports opting out of main module inference through the API", async ({
		expect,
	}) => {
		fs.writeFileSync("index.ts", "export default {};");
		fs.writeFileSync(
			"wrangler.jsonc",
			JSON.stringify({ main: "index.ts", vars: { VALUE: "hello" } })
		);
		const defaultResult = await experimental_generateTypes({
			includeRuntime: false,
		});
		expect(defaultResult.env).toContain(
			'mainModule: typeof import("./index");'
		);

		const result = await experimental_generateTypes({
			includeMainModule: false,
		});
		expect(result.env).not.toContain("mainModule:");
		expect(result.env).toContain('VALUE: "hello";');
		expect(result.runtime).toBe("<runtime types go here>");
		expect(result.content).toContain(
			"wrangler types --include-main-module=false"
		);
	});

	it("returns combined and split `env` output", async ({ expect }) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				vars: {
					myVar: "hello",
				},
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});

		expect(generated.path).toBe("worker-configuration.d.ts");
		expect(generated.runtime).toBeNull();
		expect(generated.env).toContain('myVar: "hello";');
		expect(generated.content).toContain("/* eslint-disable */");
		expect(generated.content).toContain(
			"interface Env extends __BaseEnv_Env {}"
		);
		expect(fs.existsSync("./worker-configuration.d.ts")).toBe(false);
	});

	it("includes default module rules without explicit configuration", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});

		for (const declaration of [
			'declare module "*.txt"',
			'declare module "*.html"',
			'declare module "*.sql"',
			'declare module "*.bin"',
			'declare module "*.wasm"',
			'declare module "*.wasm?module"',
		]) {
			expect(generated.content).toContain(declaration);
		}
	});

	it("includes default module rules when generating per-environment types", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				env: {
					staging: {
						vars: { ENVIRONMENT: "staging" },
					},
				},
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});

		expect(generated.content).toContain('declare module "*.html"');
	});

	it("includes module rules introduced by a named environment", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				env: {
					staging: {
						rules: [{ type: "Data", globs: ["**/*.asset"] }],
					},
				},
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});
		fs.writeFileSync("./generated.d.ts", generated.content, "utf-8");
		fs.writeFileSync(
			"./consumer.ts",
			dedent`
				import asset from "./message.asset";

				asset.byteLength;
			`,
			"utf-8"
		);

		const diagnostics = getPreEmitDiagnostics(
			createProgram(["./generated.d.ts", "./consumer.ts"], {
				noEmit: true,
				types: [],
			})
		).map((diagnostic) =>
			flattenDiagnosticMessageText(diagnostic.messageText, "\n")
		);

		expect(diagnostics).toEqual([]);
	});

	it("unions module types when an environment override suppresses a default rule", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				env: {
					staging: {
						rules: [
							{
								type: "Text",
								globs: ["**/*.other"],
								fallthrough: false,
							},
							{
								type: "Data",
								globs: ["assets/value.txt"],
							},
						],
					},
				},
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});
		fs.writeFileSync("./generated.d.ts", generated.content, "utf-8");
		fs.writeFileSync(
			"./consumer.ts",
			dedent`
				import value from "./assets/value.txt";

				type Equal<Left, Right> =
					(<Item>() => Item extends Left ? 1 : 2) extends
					(<Item>() => Item extends Right ? 1 : 2) ? true : false;
				type Assert<Item extends true> = Item;
				type Value = Assert<Equal<typeof value, ArrayBuffer | string>>;
			`,
			"utf-8"
		);

		const diagnostics = getPreEmitDiagnostics(
			createProgram(["./generated.d.ts", "./consumer.ts"], {
				noEmit: true,
				types: [],
			})
		).map((diagnostic) =>
			flattenDiagnosticMessageText(diagnostic.messageText, "\n")
		);

		expect(diagnostics).toEqual([]);
	});

	it("unions broader environment matches into scoped module declarations", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				rules: [{ type: "Data", globs: ["**/*.asset"] }],
				env: {
					staging: {
						rules: [{ type: "Text", globs: ["text/**/*.asset"] }],
					},
				},
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});
		fs.writeFileSync("./generated.d.ts", generated.content, "utf-8");
		fs.writeFileSync(
			"./consumer.ts",
			dedent`
				import value from "text/message.asset";

				type Equal<Left, Right> =
					(<Item>() => Item extends Left ? 1 : 2) extends
					(<Item>() => Item extends Right ? 1 : 2) ? true : false;
				type Assert<Item extends true> = Item;
				type Value = Assert<Equal<typeof value, ArrayBuffer | string>>;
			`,
			"utf-8"
		);

		const diagnostics = getPreEmitDiagnostics(
			createProgram(["./generated.d.ts", "./consumer.ts"], {
				noEmit: true,
				types: [],
			})
		).map((diagnostic) =>
			flattenDiagnosticMessageText(diagnostic.messageText, "\n")
		);

		expect(diagnostics).toEqual([]);
	});

	it("unions broader scoped rules into narrower environment declarations", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				rules: [{ type: "Data", globs: ["assets/**/*.asset"] }],
				env: {
					staging: {
						rules: [{ type: "Text", globs: ["assets/text/**/*.asset"] }],
					},
				},
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});
		fs.writeFileSync("./generated.d.ts", generated.content, "utf-8");
		fs.writeFileSync(
			"./consumer.ts",
			dedent`
				import value from "assets/text/message.asset";

				type Equal<Left, Right> =
					(<Item>() => Item extends Left ? 1 : 2) extends
					(<Item>() => Item extends Right ? 1 : 2) ? true : false;
				type Assert<Item extends true> = Item;
				type Value = Assert<Equal<typeof value, ArrayBuffer | string>>;
			`,
			"utf-8"
		);

		const diagnostics = getPreEmitDiagnostics(
			createProgram(["./generated.d.ts", "./consumer.ts"], {
				noEmit: true,
				types: [],
			})
		).map((diagnostic) =>
			flattenDiagnosticMessageText(diagnostic.messageText, "\n")
		);

		expect(diagnostics).toEqual([]);
	});

	it("uses broader scoped rules instead of recursive fallbacks for exact environment declarations", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				rules: [
					{ type: "Data", globs: ["assets/**/*.asset"] },
					{ type: "Text", globs: ["**/*.asset"] },
				],
				env: {
					staging: {
						rules: [
							{
								type: "CompiledWasm",
								globs: ["assets/special.asset"],
							},
						],
					},
				},
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});
		fs.writeFileSync("./generated.d.ts", generated.content, "utf-8");
		fs.writeFileSync(
			"./consumer.ts",
			dedent`
				import value from "assets/special.asset";

				type Equal<Left, Right> =
					(<Item>() => Item extends Left ? 1 : 2) extends
					(<Item>() => Item extends Right ? 1 : 2) ? true : false;
				type Assert<Item extends true> = Item;
				type Value = Assert<Equal<typeof value, ArrayBuffer | WebAssembly.Module>>;
			`,
			"utf-8"
		);

		const diagnostics = getPreEmitDiagnostics(
			createProgram(["./generated.d.ts", "./consumer.ts"], {
				noEmit: true,
				types: [],
			})
		).map((diagnostic) =>
			flattenDiagnosticMessageText(diagnostic.messageText, "\n")
		);

		expect(diagnostics).toEqual([]);
	});

	it("keeps recursive types after non-representable scoped rules", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				rules: [
					{
						type: "Text",
						globs: ["folder/*/nested/*.asset"],
					},
					{ type: "Data", globs: ["**/*.asset"] },
				],
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});
		fs.writeFileSync("./generated.d.ts", generated.content, "utf-8");
		fs.writeFileSync(
			"./consumer.ts",
			dedent`
				import value from "./other/message.asset";

				type Equal<Left, Right> =
					(<Item>() => Item extends Left ? 1 : 2) extends
					(<Item>() => Item extends Right ? 1 : 2) ? true : false;
				type Assert<Item extends true> = Item;
				type Value = Assert<Equal<typeof value, string | ArrayBuffer>>;
			`,
			"utf-8"
		);

		const diagnostics = getPreEmitDiagnostics(
			createProgram(["./generated.d.ts", "./consumer.ts"], {
				noEmit: true,
				types: [],
			})
		).map((diagnostic) =>
			flattenDiagnosticMessageText(diagnostic.messageText, "\n")
		);

		expect(diagnostics).toEqual([]);
	});

	it("uses direct-import glob semantics for exact environment declarations", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				find_additional_modules: false,
				no_bundle: true,
				rules: [
					{
						type: "Text",
						globs: ["folder/*/nested/*.asset"],
					},
					{ type: "Data", globs: ["**/*.asset"] },
				],
				env: {
					staging: {
						rules: [
							{
								type: "CompiledWasm",
								globs: [
									"folder/one/two/nested/message.asset",
									"other/message.asset",
								],
							},
						],
					},
				},
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});
		fs.writeFileSync("./generated.d.ts", generated.content, "utf-8");
		fs.writeFileSync(
			"./consumer.ts",
			dedent`
				import inside from "folder/one/two/nested/message.asset";
				import outside from "other/message.asset";

				type Equal<Left, Right> =
					(<Item>() => Item extends Left ? 1 : 2) extends
					(<Item>() => Item extends Right ? 1 : 2) ? true : false;
				type Assert<Item extends true> = Item;
				type Inside = Assert<Equal<typeof inside, string | WebAssembly.Module>>;
				type Outside = Assert<Equal<typeof outside, ArrayBuffer | WebAssembly.Module>>;
			`,
			"utf-8"
		);

		const diagnostics = getPreEmitDiagnostics(
			createProgram(["./generated.d.ts", "./consumer.ts"], {
				noEmit: true,
				types: [],
			})
		).map((diagnostic) =>
			flattenDiagnosticMessageText(diagnostic.messageText, "\n")
		);

		expect(diagnostics).toEqual([]);
	});

	it("uses discovery glob semantics for exact environment declarations", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				rules: [
					{
						type: "CompiledWasm",
						globs: ["folder/one/two/nested/message.asset"],
					},
				],
				env: {
					staging: {
						no_bundle: true,
						rules: [
							{
								type: "Text",
								globs: ["folder/*/nested/*.asset"],
							},
							{ type: "Data", globs: ["**/*.asset"] },
						],
					},
				},
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});
		fs.writeFileSync("./generated.d.ts", generated.content, "utf-8");
		fs.writeFileSync(
			"./consumer.ts",
			dedent`
				import value from "folder/one/two/nested/message.asset";

				type Equal<Left, Right> =
					(<Item>() => Item extends Left ? 1 : 2) extends
					(<Item>() => Item extends Right ? 1 : 2) ? true : false;
				type Assert<Item extends true> = Item;
				type Value = Assert<Equal<typeof value, WebAssembly.Module | ArrayBuffer>>;
			`,
			"utf-8"
		);

		const diagnostics = getPreEmitDiagnostics(
			createProgram(["./generated.d.ts", "./consumer.ts"], {
				noEmit: true,
				types: [],
			})
		).map((diagnostic) =>
			flattenDiagnosticMessageText(diagnostic.messageText, "\n")
		);

		expect(diagnostics).toEqual([]);
	});

	it("defaults module discovery on for unbundled module rules", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				no_bundle: true,
				rules: [
					{
						type: "Text",
						globs: ["folder/*/nested/*.asset"],
					},
					{
						type: "Data",
						globs: ["folder/one/two/nested/message.asset"],
					},
				],
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});
		fs.writeFileSync("./generated.d.ts", generated.content, "utf-8");
		fs.writeFileSync(
			"./consumer.ts",
			dedent`
				import value from "folder/one/two/nested/message.asset";

				type Equal<Left, Right> =
					(<Item>() => Item extends Left ? 1 : 2) extends
					(<Item>() => Item extends Right ? 1 : 2) ? true : false;
				type Assert<Item extends true> = Item;
				type Value = Assert<Equal<typeof value, ArrayBuffer>>;
			`,
			"utf-8"
		);

		const diagnostics = getPreEmitDiagnostics(
			createProgram(["./generated.d.ts", "./consumer.ts"], {
				noEmit: true,
				types: [],
			})
		).map((diagnostic) =>
			flattenDiagnosticMessageText(diagnostic.messageText, "\n")
		);

		expect(diagnostics).toEqual([]);
	});

	it("gives configured rules precedence over overlapping default rules", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				rules: [
					{
						type: "Data",
						globs: ["**/*.txt"],
						fallthrough: true,
					},
				],
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});

		expect(generated.content).toContain(dedent`
			declare module "*.txt" {
				const value: ArrayBuffer;
				export default value;
			}
		`);
		expect(generated.content.match(/declare module "\*\.txt"/g)).toHaveLength(
			1
		);
	});

	it("preserves representable directory scopes for same-extension rules", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				rules: [
					{
						type: "Text",
						globs: ["text/**/*.asset"],
						fallthrough: true,
					},
					{
						type: "Data",
						globs: ["binary/**/*.asset"],
						fallthrough: true,
					},
				],
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});
		fs.writeFileSync("./generated.d.ts", generated.content, "utf-8");
		fs.writeFileSync(
			"./consumer.ts",
			dedent`
				import text from "text/message.asset";
				import binary from "binary/message.asset";

				text.toUpperCase();
				binary.byteLength;
			`,
			"utf-8"
		);

		const diagnostics = getPreEmitDiagnostics(
			createProgram(["./generated.d.ts", "./consumer.ts"], {
				noEmit: true,
				types: [],
			})
		).map((diagnostic) =>
			flattenDiagnosticMessageText(diagnostic.messageText, "\n")
		);

		expect(diagnostics).toEqual([]);
	});

	it("uses a safe union when relative imports cannot preserve directory scope", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				rules: [
					{
						type: "Text",
						globs: ["text/**/*.asset"],
						fallthrough: true,
					},
					{
						type: "Data",
						globs: ["binary/**/*.asset"],
						fallthrough: true,
					},
				],
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});
		fs.writeFileSync("./generated.d.ts", generated.content, "utf-8");
		fs.writeFileSync(
			"./consumer.ts",
			dedent`
				import text from "./text/message.asset";
				import binary from "./binary/message.asset";

				type Equal<Left, Right> =
					(<Value>() => Value extends Left ? 1 : 2) extends
					(<Value>() => Value extends Right ? 1 : 2) ? true : false;
				type Assert<Value extends true> = Value;
				type TextFallback = Assert<Equal<typeof text, string | ArrayBuffer>>;
				type BinaryFallback = Assert<Equal<typeof binary, string | ArrayBuffer>>;
			`,
			"utf-8"
		);

		const diagnostics = getPreEmitDiagnostics(
			createProgram(["./generated.d.ts", "./consumer.ts"], {
				noEmit: true,
				types: [],
			})
		).map((diagnostic) =>
			flattenDiagnosticMessageText(diagnostic.messageText, "\n")
		);

		expect(diagnostics).toEqual([]);
	});

	it("uses a safe union when an exact rule overlaps a default rule", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				rules: [
					{
						type: "Text",
						globs: ["text/message.bin"],
						fallthrough: true,
					},
				],
			}),
			"utf-8"
		);

		const generated = await experimental_generateTypes({
			includeRuntime: false,
		});
		fs.writeFileSync("./generated.d.ts", generated.content, "utf-8");
		fs.writeFileSync(
			"./consumer.ts",
			dedent`
				import value from "./text/message.bin";

				type Equal<Left, Right> =
					(<Item>() => Item extends Left ? 1 : 2) extends
					(<Item>() => Item extends Right ? 1 : 2) ? true : false;
				type Assert<Item extends true> = Item;
				type ValueFallback = Assert<Equal<typeof value, string | ArrayBuffer>>;
			`,
			"utf-8"
		);

		const diagnostics = getPreEmitDiagnostics(
			createProgram(["./generated.d.ts", "./consumer.ts"], {
				noEmit: true,
				types: [],
			})
		).map((diagnostic) =>
			flattenDiagnosticMessageText(diagnostic.messageText, "\n")
		);

		expect(diagnostics).toEqual([]);
	});

	it("includes effective module rules in the generated types hash", async ({
		expect,
	}) => {
		function writeConfig(fallthrough: boolean) {
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					compatibility_date: "2026-01-01",
					rules: [
						{
							type: "Text",
							globs: ["**/*.custom"],
							fallthrough,
						},
					],
				}),
				"utf-8"
			);
		}

		writeConfig(false);
		const withoutDefaultTextRules = await experimental_generateTypes({
			includeRuntime: false,
		});

		writeConfig(true);
		const withDefaultTextRules = await experimental_generateTypes({
			includeRuntime: false,
		});

		const hashPattern = /hash: (?<hash>[a-zA-Z0-9]+)\)/;
		const hashWithoutDefaults =
			withoutDefaultTextRules.content.match(hashPattern)?.groups?.hash;
		const hashWithDefaults =
			withDefaultTextRules.content.match(hashPattern)?.groups?.hash;

		expect(hashWithoutDefaults).toBeDefined();
		expect(hashWithDefaults).toBeDefined();
		expect(hashWithoutDefaults).not.toBe(hashWithDefaults);
	});

	it("does not log warnings while resolving effective module rules", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				rules: [
					{
						type: "Text",
						globs: ["**/*.custom"],
					},
				],
			}),
			"utf-8"
		);

		await experimental_generateTypes({ includeRuntime: false });

		expect(std.warn).toBe("");
	});

	it.for([
		{ name: "simple", environmentConfig: {} },
		{
			name: "per-environment",
			environmentConfig: {
				env: {
					staging: {
						vars: { ENVIRONMENT: "staging" },
					},
				},
			},
		},
	])(
		"generates valid service-worker types for $name output",
		async ({ environmentConfig }, { expect }) => {
			fs.writeFileSync(
				"./index.ts",
				'addEventListener("fetch", (event) => event.respondWith(new Response()));'
			);
			fs.writeFileSync(
				"./wrangler.jsonc",
				JSON.stringify({
					compatibility_date: "2026-01-01",
					main: "./index.ts",
					vars: { TEST_VALUE: "value" },
					...environmentConfig,
				}),
				"utf-8"
			);

			const generated = await experimental_generateTypes({
				includeRuntime: false,
			});
			expect(generated.content).not.toContain("export {};\ndeclare global {");
			expect(generated.content).toContain('declare module "*.txt"');
			fs.writeFileSync("./generated.d.ts", generated.content, "utf-8");
			fs.writeFileSync(
				"./consumer.ts",
				'import text from "./message.txt";\ntext.toUpperCase();\nTEST_VALUE.toUpperCase();',
				"utf-8"
			);

			const diagnostics = getPreEmitDiagnostics(
				createProgram(["./generated.d.ts", "./consumer.ts"], {
					noEmit: true,
					types: [],
				})
			).map((diagnostic) =>
				flattenDiagnosticMessageText(diagnostic.messageText, "\n")
			);

			expect(diagnostics).toEqual([]);
		}
	);

	it("returns `runtime` output when `env` types are excluded", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
			}),
			"utf-8"
		);

		const result = await experimental_generateTypes({
			includeEnv: false,
			includeRuntime: true,
		});

		expect(result.env).toBeNull();
		expect(result.runtime).toBe("<runtime types go here>");
		expect(result.content).toContain("// Begin runtime types");
		expect(result.content).toContain("<runtime types go here>");
	});

	it("supports `strictVars=false` and custom env interface/path", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				vars: {
					myVar: "hello",
				},
			}),
			"utf-8"
		);

		const result = await experimental_generateTypes({
			envInterface: "CustomEnv",
			includeRuntime: false,
			path: "./types/custom-worker.d.ts",
			strictVars: false,
		});

		expect(result.path).toBe("./types/custom-worker.d.ts");
		expect(result.content).toContain(
			"interface CustomEnv extends __BaseEnv_CustomEnv {}"
		);
		expect(result.env).toContain("myVar: string;");
		expect(fs.existsSync("./types/custom-worker.d.ts")).toBe(false);
	});

	it("builds `env` header command from API options, not process args", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				vars: {
					myVar: "hello",
				},
			}),
			"utf-8"
		);

		const previousArgv = process.argv;
		process.argv = ["node", "vitest", "run"];

		try {
			const result = await experimental_generateTypes({
				envInterface: "CustomEnv",
				includeRuntime: false,
				path: "./types/custom-worker.d.ts",
				strictVars: false,
			});

			expect(result.content).toMatch(
				/\/\/ Generated by Wrangler by running `wrangler types --include-runtime=false --strict-vars=false --env-interface=CustomEnv \.\/types\/custom-worker\.d\.ts` \(hash: [a-f0-9]{32}\)/
			);
		} finally {
			process.argv = previousArgv;
		}
	});

	it("supports multi-config service resolution", async ({ expect }) => {
		fs.mkdirSync("./primary", { recursive: true });
		fs.mkdirSync("./secondary", { recursive: true });

		// Primary worker
		fs.writeFileSync(
			"./primary/wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				main: "./index.ts",
				name: "primary",
				services: [
					{
						binding: "SECONDARY",
						service: "secondary",
					},
				],
			}),
			"utf-8"
		);
		fs.writeFileSync(
			"./primary/index.ts",
			"export default { async fetch() { return new Response('ok'); } };",
			"utf-8"
		);

		// Secondary worker
		fs.writeFileSync(
			"./secondary/wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				main: "./worker.ts",
				name: "secondary",
			}),
			"utf-8"
		);
		fs.writeFileSync(
			"./secondary/worker.ts",
			"export default { async fetch() { return new Response('ok'); } };",
			"utf-8"
		);

		const result = await experimental_generateTypes({
			config: ["./primary/wrangler.jsonc", "./secondary/wrangler.jsonc"],
			includeRuntime: false,
			path: "./primary/worker-configuration.d.ts",
		});

		expect(result.env).toContain(
			'SECONDARY: Service<typeof import("../secondary/worker").default>;'
		);
	});

	it("validates API options", async ({ expect }) => {
		await expect(experimental_generateTypes({})).rejects.toThrow(
			"No config file detected. This command requires a Wrangler configuration file."
		);

		await expect(
			experimental_generateTypes({
				includeEnv: false,
				includeRuntime: false,
			})
		).rejects.toThrow(
			"At least one of includeEnv or includeRuntime must be enabled."
		);

		await expect(
			experimental_generateTypes({
				path: "worker-configuration.txt",
			})
		).rejects.toThrow(
			"The provided output path 'worker-configuration.txt' does not point to a declaration file - please use the '.d.ts' extension"
		);

		await expect(
			experimental_generateTypes({
				envInterface: "123Bad",
			})
		).rejects.toThrow(
			/The provided env-interface value .* does not satisfy the validation regex/
		);
	});

	it("matches CLI output for `env` only generation", async ({ expect }) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				vars: {
					myVar: "hello",
				},
			}),
			"utf-8"
		);

		// Manual process arguments controlling required to control codegen header output
		const previousArgv = process.argv;
		process.argv = ["node", "wrangler", "types", "--include-runtime=false"];

		try {
			await runWrangler("types --include-runtime=false");

			const cliOutput = fs.readFileSync("./worker-configuration.d.ts", "utf-8");

			process.argv = ["node", "wrangler", "types", "--include-runtime=false"];
			const apiOutput = await experimental_generateTypes({
				includeRuntime: false,
			});

			expect(apiOutput.content).toBe(cliOutput);
		} finally {
			process.argv = previousArgv;
		}
	});

	it("matches CLI output for `runtime` + `env` generation", async ({
		expect,
	}) => {
		fs.writeFileSync(
			"./wrangler.jsonc",
			JSON.stringify({
				compatibility_date: "2026-01-01",
				vars: {
					myVar: "hello",
				},
			}),
			"utf-8"
		);

		// Manual process arguments controlling required to control codegen header output
		const previousArgv = process.argv;
		process.argv = ["node", "wrangler", "types", "custom-types.d.ts"];

		try {
			await runWrangler("types custom-types.d.ts");

			const cliOutput = fs.readFileSync("./custom-types.d.ts", "utf-8");

			process.argv = ["node", "wrangler", "types", "custom-types.d.ts"];
			const apiOutput = await experimental_generateTypes({
				path: "custom-types.d.ts",
			});

			expect(apiOutput.content).toBe(cliOutput);
		} finally {
			process.argv = previousArgv;
		}
	});
});

describe("pipeline schema type generation", () => {
	const std = mockConsoleMethods();
	const originalColumns = process.stdout.columns;
	runInTempDir();
	mockAccountId();
	mockApiToken();

	beforeAll(() => {
		process.stdout.columns = 60;
	});

	afterAll(() => {
		process.stdout.columns = originalColumns;
	});

	beforeEach(() => {
		vi.spyOn(generateRuntime, "generateRuntimeTypes").mockImplementation(
			async () => ({
				runtimeHeader: "// Runtime types generated with workerd@",
				runtimeTypes: "<runtime types go here>",
			})
		);
	});

	it("should generate typed pipeline bindings when API returns schema", async ({
		expect,
	}) => {
		msw.use(
			http.get(
				"*/accounts/:accountId/pipelines/v1/streams/:streamId",
				({ params }) => {
					const { streamId } = params;
					if (streamId === "analytics-stream-id") {
						return HttpResponse.json(
							createFetchResult({
								id: "analytics-stream-id",
								name: "analytics_stream",
								version: 1,
								created_at: "2026-02-02T02:57:23.583Z",
								modified_at: "2026-02-02T02:57:23.583Z",
								format: { type: "json" },
								schema: {
									fields: [
										{
											name: "session_duration_ms",
											type: "int64",
											required: true,
										},
										{
											name: "message_count",
											type: "int32",
											required: true,
										},
										{
											name: "had_cf_auth",
											type: "bool",
											required: true,
										},
										{
											name: "workflow_step_types",
											type: "list",
											items: { type: "string" },
											required: false,
										},
										{
											name: "timestamp",
											type: "timestamp",
											required: true,
										},
									],
								},
								http: { enabled: false, authentication: false, cors: {} },
								worker_binding: { enabled: true },
							})
						);
					}
					return HttpResponse.json(
						{ success: false, errors: [], messages: [], result: null },
						{ status: 404 }
					);
				}
			)
		);

		fs.writeFileSync(
			"./wrangler.json",
			JSON.stringify({
				name: "test-worker",
				main: "./index.ts",
				compatibility_date: "2024-01-01",
				pipelines: [{ binding: "ANALYTICS", stream: "analytics-stream-id" }],
			})
		);
		fs.writeFileSync("./index.ts", "export default { fetch() {} }");

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				ANALYTICS: import("cloudflare:pipelines").Pipeline<Cloudflare.AnalyticsStreamRecord>;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
				}
				type AnalyticsStreamRecord = { session_duration_ms: number; message_count: number; had_cf_auth: boolean; workflow_step_types?: Array<string>; timestamp: string | number };
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.json file.
			"
		`);
	});

	it("should fall back to generic type when API returns unstructured stream", async ({
		expect,
	}) => {
		msw.use(
			http.get("*/accounts/:accountId/pipelines/v1/streams/:streamId", () => {
				return HttpResponse.json(
					createFetchResult({
						id: "unstructured-stream-id",
						name: "unstructured_stream",
						version: 1,
						format: { type: "json", unstructured: true },
						schema: null,
						http: { enabled: false, authentication: false },
						worker_binding: { enabled: true },
					})
				);
			})
		);

		fs.writeFileSync(
			"./wrangler.json",
			JSON.stringify({
				name: "test-worker",
				main: "./index.ts",
				compatibility_date: "2024-01-01",
				pipelines: [{ binding: "LOGS", stream: "unstructured-stream-id" }],
			})
		);
		fs.writeFileSync("./index.ts", "export default { fetch() {} }");

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				LOGS: import("cloudflare:pipelines").Pipeline<import("cloudflare:pipelines").PipelineRecord>;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
				}
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.json file.
			"
		`);
	});

	it("should fall back to generic type when API call fails", async ({
		expect,
	}) => {
		msw.use(
			http.get("*/accounts/:accountId/pipelines/v1/streams/:streamId", () => {
				return HttpResponse.json(
					{
						success: false,
						errors: [{ message: "Stream not found" }],
						messages: [],
						result: null,
					},
					{ status: 404 }
				);
			})
		);

		fs.writeFileSync(
			"./wrangler.json",
			JSON.stringify({
				name: "test-worker",
				main: "./index.ts",
				compatibility_date: "2024-01-01",
				pipelines: [{ binding: "MISSING", stream: "non-existent-stream" }],
			})
		);
		fs.writeFileSync("./index.ts", "export default { fetch() {} }");

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				MISSING: import("cloudflare:pipelines").Pipeline<import("cloudflare:pipelines").PipelineRecord>;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
				}
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.json file.
			"
		`);
	});

	it("should handle multiple pipelines with different schemas", async ({
		expect,
	}) => {
		msw.use(
			http.get(
				"*/accounts/:accountId/pipelines/v1/streams/:streamId",
				({ params }) => {
					const { streamId } = params;
					if (streamId === "events-stream") {
						return HttpResponse.json(
							createFetchResult({
								id: "events-stream",
								name: "events",
								version: 1,
								schema: {
									fields: [
										{ name: "event_type", type: "string", required: true },
										{ name: "payload", type: "json", required: false },
									],
								},
								http: { enabled: false, authentication: false },
								worker_binding: { enabled: true },
							})
						);
					}
					if (streamId === "metrics-stream") {
						return HttpResponse.json(
							createFetchResult({
								id: "metrics-stream",
								name: "metrics",
								version: 1,
								schema: {
									fields: [
										{ name: "metric_name", type: "string", required: true },
										{ name: "value", type: "float64", required: true },
										{
											name: "tags",
											type: "list",
											items: { type: "string" },
											required: false,
										},
									],
								},
								http: { enabled: false, authentication: false },
								worker_binding: { enabled: true },
							})
						);
					}
					return HttpResponse.json(
						{ success: false, errors: [], messages: [], result: null },
						{ status: 404 }
					);
				}
			)
		);

		fs.writeFileSync(
			"./wrangler.json",
			JSON.stringify({
				name: "test-worker",
				main: "./index.ts",
				compatibility_date: "2024-01-01",
				pipelines: [
					{ binding: "EVENTS", stream: "events-stream" },
					{ binding: "METRICS", stream: "metrics-stream" },
				],
			})
		);
		fs.writeFileSync("./index.ts", "export default { fetch() {} }");

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				EVENTS: import("cloudflare:pipelines").Pipeline<Cloudflare.EventsRecord>;
				METRICS: import("cloudflare:pipelines").Pipeline<Cloudflare.MetricsRecord>;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
				}
				type EventsRecord = { event_type: string; payload?: Record<string, unknown> };
				type MetricsRecord = { metric_name: string; value: number; tags?: Array<string> };
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.json file.
			"
		`);
	});

	it("should handle nested struct types in schema", async ({ expect }) => {
		msw.use(
			http.get("*/accounts/:accountId/pipelines/v1/streams/:streamId", () => {
				return HttpResponse.json(
					createFetchResult({
						id: "nested-stream",
						name: "nested",
						version: 1,
						schema: {
							fields: [
								{ name: "user_id", type: "string", required: true },
								{
									name: "metadata",
									type: "struct",
									required: false,
									fields: [
										{ name: "source", type: "string", required: false },
										{ name: "priority", type: "int32", required: true },
									],
								},
							],
						},
						http: { enabled: false, authentication: false },
						worker_binding: { enabled: true },
					})
				);
			})
		);

		fs.writeFileSync(
			"./wrangler.json",
			JSON.stringify({
				name: "test-worker",
				main: "./index.ts",
				compatibility_date: "2024-01-01",
				pipelines: [{ binding: "NESTED", stream: "nested-stream" }],
			})
		);
		fs.writeFileSync("./index.ts", "export default { fetch() {} }");

		await runWrangler("types --include-runtime=false");

		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			interface __BaseEnv_Env {
				NESTED: import("cloudflare:pipelines").Pipeline<Cloudflare.NestedRecord>;
			}
			declare namespace Cloudflare {
				interface GlobalProps {
					mainModule: typeof import("./index");
				}
				type NestedRecord = { user_id: string; metadata?: { source?: string; priority: number } };
				interface Env extends __BaseEnv_Env {}
			}
			interface Env extends __BaseEnv_Env {}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.json file.
			"
		`);
	});

	it("should generate pipeline types without Cloudflare namespace prefix for service-worker format", async ({
		expect,
	}) => {
		msw.use(
			http.get("*/accounts/:accountId/pipelines/v1/streams/:streamId", () => {
				return HttpResponse.json(
					createFetchResult({
						id: "events-stream",
						name: "events",
						version: 1,
						schema: {
							fields: [
								{ name: "event_type", type: "string", required: true },
								{ name: "timestamp", type: "timestamp", required: true },
							],
						},
						http: { enabled: false, authentication: false },
						worker_binding: { enabled: true },
					})
				);
			})
		);

		// Service worker format uses addEventListener instead of export default
		fs.writeFileSync(
			"./index.js",
			`addEventListener("fetch", (event) => { event.respondWith(new Response("Hello")); });`
		);
		fs.writeFileSync(
			"./wrangler.json",
			JSON.stringify({
				name: "test-worker",
				main: "./index.js",
				compatibility_date: "2024-01-01",
				pipelines: [{ binding: "EVENTS", stream: "events-stream" }],
			})
		);

		await runWrangler("types --include-runtime=false");

		// For service-worker format, the type should NOT have the Cloudflare prefix
		// since the type definition is at the top level, not inside a namespace
		expect(std.out).toMatchInlineSnapshot(`
			"
			 ⛅️ wrangler x.x.x
			──────────────────
			Generating project types...

			type EventsRecord = { event_type: string; timestamp: string | number };
			export {};
			declare global {
				const EVENTS: import("cloudflare:pipelines").Pipeline<EventsRecord>;
			}

			────────────────────────────────────────────────────────────
			✨ Types written to worker-configuration.d.ts

			📣 Remember to rerun 'wrangler types' after you change your wrangler.json file.
			"
		`);
	});
});
