import assert from "node:assert";
import path from "node:path";
import { describe, test } from "vitest";
import { convertV4MiniflareOptions } from "../../src/config/v4-convert";
import type { RemoteProxyConnectionString } from "../../src/plugins/shared";

describe("convertV4MiniflareOptions", () => {
	test.for([undefined, "", "legacy-registry"])(
		"preserves v4 registry opt-in semantics: %s",
		(unsafeDevRegistryPath, { expect }) => {
			const converted = convertV4MiniflareOptions({
				script: "export default {};",
				modules: true,
				unsafeDevRegistryPath,
			});

			expect(converted.enableDevRegistry).toBe(Boolean(unsafeDevRegistryPath));
			expect(converted.unsafeDevRegistryPath).toBe(unsafeDevRegistryPath);
		}
	);

	test.for([undefined, "database-id"])(
		"preserves remote Hyperdrive IDs, falling back to the binding name when absent: %s",
		(id, { expect }) => {
			const converted = convertV4MiniflareOptions({
				script: "export default {};",
				modules: true,
				hyperdrives: {
					DB: {
						id,
						remoteProxyConnectionString: new URL(
							"http://127.0.0.1:8787"
						) as RemoteProxyConnectionString,
					},
				},
			});
			expect(converted.workers[0].config.env?.DB).toEqual({
				type: "hyperdrive",
				id: id ?? "DB",
				dev: { remote: true },
			});
		}
	);

	test("Artifacts uses a remote proxy only when given a connection string", ({
		expect,
	}) => {
		const remoteProxyConnectionString = new URL(
			"http://127.0.0.1:8787"
		) as RemoteProxyConnectionString;
		const converted = convertV4MiniflareOptions({
			name: "worker",
			script: "export default {};",
			artifacts: {
				// Wrangler passes a connection string only for `remote: true`.
				REMOTE: { namespace: "remote", remoteProxyConnectionString },
				LOCAL: { namespace: "local" },
			},
		});
		const env = converted.workers[0].config.env;
		expect(env?.REMOTE).toEqual({
			type: "artifacts",
			namespace: "remote",
			dev: { remote: true },
		});
		expect(env?.LOCAL).toEqual({
			type: "artifacts",
			namespace: "local",
			dev: { remote: false },
		});
		expect(converted.workers[0].dev?.remoteProxyConnectionString).toBe(
			remoteProxyConnectionString
		);
	});
	test("carries events on Workflow exports and legacy bindings", ({
		expect,
	}) => {
		const events = [
			{
				type: "cf.artifacts.repo.created" as const,
				filter: { repoName: "demo" },
			},
		];
		const converted = convertV4MiniflareOptions({
			name: "worker",
			script: "export default {};",
			workflowExports: {
				OnCreate: { name: "on-create", events, stepLimit: 2 },
			},
			workflows: {
				LEGACY: { name: "legacy", className: "Legacy", events, stepLimit: 3 },
			},
		});
		expect(converted.workers[0].config.exports).toMatchObject({
			OnCreate: {
				type: "workflow",
				name: "on-create",
				events,
				limits: { steps: 2 },
			},
		});
		expect(converted.workers[0].config.env).toMatchObject({
			LEGACY: {
				type: "workflow",
				unsafeConfig: { events, limits: { steps: 3 } },
			},
		});
	});
	test("preserves opaque K2 stream IDs through v4 parsing and conversion", ({
		expect,
	}) => {
		const stream = "stream-v2:orders";
		const remoteProxyConnectionString = new URL(
			"http://127.0.0.1:8787"
		) as RemoteProxyConnectionString;
		const converted = convertV4MiniflareOptions({
			name: "producer",
			script: "export default {};",
			modules: true,
			k2: { ORDERS: { stream, remoteProxyConnectionString } },
		});

		expect(converted.workers[0].config.env?.ORDERS).toEqual({
			type: "k2",
			id: stream,
			dev: { remote: true },
		});
		expect(converted.workers[0].dev?.remoteProxyConnectionString).toEqual(
			remoteProxyConnectionString
		);
	});

	test("converts RealtimeKit app IDs to remote bindings", ({ expect }) => {
		const remoteProxyConnectionString = new URL(
			"http://127.0.0.1:8787"
		) as RemoteProxyConnectionString;
		const converted = convertV4MiniflareOptions({
			name: "realtimekit",
			script: "export default {};",
			modules: true,
			realtimekit: {
				RTK: {
					app_id: "2da1c5c6-8e8f-4119-b89e-18558e051486",
					remoteProxyConnectionString,
				},
			},
		});

		expect(converted.workers[0].config.env?.RTK).toEqual({
			type: "realtime-kit",
			id: "2da1c5c6-8e8f-4119-b89e-18558e051486",
			dev: { remote: true },
		});
		expect(converted.workers[0].dev?.remoteProxyConnectionString).toEqual(
			remoteProxyConnectionString
		);
	});

	test("converts the OTLP binding to a remote binding", ({ expect }) => {
		const remoteProxyConnectionString = new URL(
			"http://127.0.0.1:8787"
		) as RemoteProxyConnectionString;
		const converted = convertV4MiniflareOptions({
			name: "otlp",
			script: "export default {};",
			modules: true,
			otlp: { binding: "OTLP", remoteProxyConnectionString },
		});

		expect(converted.workers[0].config.env?.OTLP).toEqual({
			type: "otlp",
			dev: { remote: true },
		});
		expect(converted.workers[0].dev?.remoteProxyConnectionString).toEqual(
			remoteProxyConnectionString
		);
	});

	test("converts local and remote Analytics Engine datasets", ({ expect }) => {
		const remoteProxyConnectionString = new URL(
			"http://127.0.0.1:8787"
		) as RemoteProxyConnectionString;
		const converted = convertV4MiniflareOptions({
			name: "writer",
			script: "export default {};",
			modules: true,
			analyticsEngineDatasets: {
				LOCAL: { dataset: "local" },
				REMOTE: { dataset: "remote", remoteProxyConnectionString },
			},
		});

		expect(converted.workers[0].config.env?.LOCAL).toEqual({
			type: "analytics-engine-dataset",
			name: "local",
			dev: { remote: false },
		});
		expect(converted.workers[0].config.env?.REMOTE).toEqual({
			type: "analytics-engine-dataset",
			name: "remote",
			dev: { remote: true },
		});
		expect(converted.workers[0].dev?.remoteProxyConnectionString).toEqual(
			remoteProxyConnectionString
		);
	});

	test("converts local, external, and unbound durable objects", ({
		expect,
	}) => {
		const converted = convertV4MiniflareOptions({
			name: "worker",
			compatibilityDate: "2026-01-01",
			script: "export default {};",
			durableObjects: {
				LOCAL: {
					className: "LocalObject",
					useSQLite: true,
					unsafeUniqueKey: "local-key",
					unsafePreventEviction: true,
				},
				SELF_EXPLICIT: {
					className: "SelfExplicitObject",
					scriptName: "worker",
				},
				EXTERNAL: {
					className: "ExternalObject",
					scriptName: "external-worker",
				},
			},
			additionalUnboundDurableObjects: [
				{ className: "UnboundObject", useSQLite: false },
			],
		});

		expect(converted.workers[0].config.env).toMatchObject({
			LOCAL: {
				type: "durable-object",
				worker: "worker",
				exportName: "LocalObject",
			},
			EXTERNAL: {
				type: "durable-object",
				worker: "external-worker",
				exportName: "ExternalObject",
			},
			SELF_EXPLICIT: {
				type: "durable-object",
				worker: "worker",
				exportName: "SelfExplicitObject",
			},
		});
		expect(converted.workers[0].config.exports).toMatchObject({
			LocalObject: {
				type: "durable-object",
				storage: "sqlite",
				unsafeUniqueKey: "local-key",
				unsafePreventEviction: true,
			},
			SelfExplicitObject: {
				type: "durable-object",
				storage: "legacy-kv",
			},
			UnboundObject: {
				type: "durable-object",
				storage: "legacy-kv",
			},
		});
		expect(converted.workers[0].config.exports).not.toHaveProperty(
			"ExternalObject"
		);
	});

	test("converts workflow exports to config exports", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			name: "worker",
			compatibilityDate: "2026-01-01",
			script: "export default {};",
			workflowExports: {
				GreetingWorkflow: { name: "greeting" },
				BatchWorkflow: { name: "batch", stepLimit: 10 },
			},
		});

		expect(converted.workers[0].config.exports).toMatchObject({
			GreetingWorkflow: { type: "workflow", name: "greeting" },
			BatchWorkflow: {
				type: "workflow",
				name: "batch",
				limits: { steps: 10 },
			},
		});
	});

	test("nests Access local development configuration in the Worker config", ({
		expect,
	}) => {
		const converted = convertV4MiniflareOptions({
			name: "worker",
			script: "export default {};",
			access: {
				aud: "my-app-aud-tag",
				identity: { email: "user@example.com" },
			},
		});

		expect(converted.workers[0].config.access).toEqual({
			dev: {
				aud: "my-app-aud-tag",
				identity: { email: "user@example.com" },
			},
		});
		expect(converted.workers[0].dev).not.toHaveProperty("access");
	});

	test("nests Images URL transformations in the Worker config", ({
		expect,
	}) => {
		const converted = convertV4MiniflareOptions({
			name: "worker",
			script: "export default {};",
			images: { binding: "IMAGES" },
			imageUrlTransformations: {
				enabled: true,
				allowedOrigins: ["*.example.com"],
			},
		});

		expect(converted.workers[0].config.images).toEqual({
			urlTransformations: { enabled: true, allowedOrigins: ["*.example.com"] },
		});
		expect(converted.workers[0].config.env?.IMAGES).toMatchObject({
			type: "images",
		});
	});

	test("converts module source and representative bindings", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			rootPath: __dirname,
			name: "worker",
			script: "export default {};",
			modules: true,
			bindings: { TEXT: "value", JSON: { nested: true } },
			kvNamespaces: ["KV"],
			d1Databases: { DB: "database" },
			r2Buckets: {
				R2: {
					id: "bucket",
					s3Credentials: {
						accessKeyId: "access-key",
						secretAccessKey: "secret-key",
					},
				},
			},
			queueProducers: { QUEUE: { queueName: "queue" } },
			queueConsumers: { queue: { maxBatchSize: 10 } },
			serviceBindings: { SERVICE: "other-worker" },
			assets: { directory: "./public", binding: "ASSETS" },
			browserRendering: { binding: "BROWSER", headful: true },
			analyticsSql: { binding: "ANALYTICS" },
			oidcTokens: {
				TOKEN: { audience: "sts.amazonaws.com" },
				RSA_TOKEN: { audience: "api://token-exchange", alg: "RS256" },
			},
			federatedCredentials: {
				ORDERS_AWS: {
					provider: "aws",
					role_arn: "arn:aws:iam::123456789012:role/orders-worker",
					region: "eu-west-1",
				},
				ORDERS_RUN: {
					provider: "gcp",
					workload_identity_provider:
						"projects/123/locations/global/workloadIdentityPools/workers/providers/cloudflare",
					service_account: "orders@my-project.iam.gserviceaccount.com",
					target_url: "https://orders-123.us-central1.run.app",
					audience: "https://example.com/run",
				},
			},
			workflows: {
				WORKFLOW: {
					name: "workflow",
					className: "Workflow",
					stepLimit: 5,
				},
				SELF_EXPLICIT_WORKFLOW: {
					name: "self-explicit-workflow",
					className: "SelfExplicitWorkflow",
					scriptName: "worker",
				},
			},
		});

		expect(converted.workers[0].config).toMatchObject({
			name: "worker",
			compatibilityDate: "2000-01-01",
			manifest: {
				mainModule: "script-0.mjs",
				modules: {
					"script-0.mjs": {
						type: "esm",
						contents: "export default {};",
					},
				},
			},
			assets: { directory: "./public" },
			env: {
				TEXT: { type: "text", value: "value" },
				JSON: { type: "json", value: { nested: true } },
				KV: { type: "kv", id: "KV" },
				DB: { type: "d1", id: "database" },
				R2: {
					type: "r2",
					name: "bucket",
					dev: {
						experimentalS3Credentials: {
							accessKeyId: "access-key",
							secretAccessKey: "secret-key",
						},
					},
				},
				QUEUE: { type: "queue", name: "queue" },
				SERVICE: { type: "worker", worker: "other-worker" },
				ANALYTICS: { type: "analytics-sql", dev: { remote: false } },
				TOKEN: {
					type: "oidc-token",
					audience: "sts.amazonaws.com",
					dev: { remote: false },
				},
				RSA_TOKEN: {
					type: "oidc-token",
					audience: "api://token-exchange",
					alg: "RS256",
					dev: { remote: false },
				},
				ORDERS_AWS: {
					type: "federated-credential",
					provider: "aws",
					roleArn: "arn:aws:iam::123456789012:role/orders-worker",
					region: "eu-west-1",
					dev: { remote: false },
				},
				ORDERS_RUN: {
					type: "federated-credential",
					provider: "gcp",
					workloadIdentityProvider:
						"projects/123/locations/global/workloadIdentityPools/workers/providers/cloudflare",
					serviceAccount: "orders@my-project.iam.gserviceaccount.com",
					targetUrl: "https://orders-123.us-central1.run.app",
					audience: "https://example.com/run",
					dev: { remote: false },
				},
				ASSETS: { type: "assets" },
				BROWSER: { type: "browser", headful: true },
				WORKFLOW: {
					type: "workflow",
					name: "workflow",
					worker: "worker",
					exportName: "Workflow",
					unsafeConfig: { limits: { steps: 5 } },
				},
				SELF_EXPLICIT_WORKFLOW: {
					type: "workflow",
					name: "self-explicit-workflow",
					worker: "worker",
					exportName: "SelfExplicitWorkflow",
				},
			},
			triggers: [{ type: "queue", name: "queue", maxBatchSize: 10 }],
		});
	});

	test("nests remote binding configuration under dev", ({ expect }) => {
		const remoteProxyConnectionString = new URL(
			"http://localhost:1234"
		) as unknown as RemoteProxyConnectionString;
		const converted = convertV4MiniflareOptions({
			script: "export default {};",
			kvNamespaces: {
				KV: { id: "namespace", remoteProxyConnectionString },
			},
		});

		expect(converted.workers[0].config.env?.KV).toEqual({
			type: "kv",
			id: "namespace",
			dev: { remote: true },
		});
		expect(converted.workers[0].dev?.remoteProxyConnectionString).toBe(
			remoteProxyConnectionString
		);
	});

	test("treats empty versionMetadata binding as absent", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			script: "export default {};",
			versionMetadata: "",
		});

		expect(Object.hasOwn(converted.workers[0].config.env ?? {}, "")).toBe(
			false
		);
	});

	test("converts multiple workers", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			rootPath: __dirname,
			workers: [
				{ name: "a", script: "export default {};", modules: true },
				{ name: "ba", script: "addEventListener('fetch', () => {});" },
			],
		});

		expect(converted.workers).toHaveLength(2);
		expect(converted.workers[0].config.manifest).toBeDefined();
		expect(converted.workers[1].legacy?.serviceWorkerScript).toBe(
			"addEventListener('fetch', () => {});"
		);
	});

	test("converts cron triggers in exact input order", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			script: "export default {};",
			cronTriggers: ["*/5 * * * *", " 0 17 * * SUN "],
		});

		expect(converted.workers[0].config.triggers).toEqual([
			{ type: "scheduled", schedule: "*/5 * * * *" },
			{ type: "scheduled", schedule: " 0 17 * * SUN " },
		]);
	});

	test.for([
		{ label: "missing", cronTriggers: undefined },
		{ label: "empty", cronTriggers: [] as string[] },
	])(
		"converts $label cron triggers to no scheduled entries",
		({ cronTriggers }, { expect }) => {
			const converted = convertV4MiniflareOptions({
				script: "export default {};",
				cronTriggers,
			});

			expect(converted.workers[0].config.triggers).toBeUndefined();
		}
	);

	test("resolves worker rootPath relative to shared rootPath", ({ expect }) => {
		const sharedRootPath = path.join(__dirname, "project");
		const workerRootPath = path.join(sharedRootPath, "workers", "api");
		const converted = convertV4MiniflareOptions({
			rootPath: sharedRootPath,
			workers: [
				{
					name: "api",
					rootPath: "workers/api",
					script: "export default {};",
					modules: true,
					modulesRoot: "src",
					sitePath: "public",
				},
			],
		});

		expect(converted.workers[0].dev?.rootPath).toBe(workerRootPath);
		expect(converted.workers[0].config.manifest?.modulesRoot).toBe(
			path.join(workerRootPath, "src")
		);
		expect(converted.workers[0].legacy?.sitePath).toBe(
			path.join(workerRootPath, "public")
		);
	});

	test("resolves relative rootPath to cwd", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			rootPath: "project",
			script: "export default {};",
			modules: true,
		});

		expect(converted.workers[0].dev?.rootPath).toBe(
			path.join(process.cwd(), "project")
		);
		expect(converted.workers[0].config.manifest?.modulesRoot).toBe(
			path.join(process.cwd(), "project")
		);
	});

	test("resolves relative rootPath to cwd when workers is undefined", ({
		expect,
	}) => {
		const converted = convertV4MiniflareOptions({
			rootPath: "project",
			script: "export default {};",
			modules: true,
			workers: undefined,
		});

		expect(converted.workers[0].dev?.rootPath).toBe(
			path.join(process.cwd(), "project")
		);
	});

	test("converts pipeline array bindings", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			script: "export default {};",
			pipelines: ["PIPELINE"],
		});

		expect(converted.workers[0].config.env?.PIPELINE).toEqual({
			type: "pipeline",
			streamId: "PIPELINE",
		});
	});

	test("prefers explicit workers over top-level source options", ({
		expect,
	}) => {
		const converted = convertV4MiniflareOptions({
			rootPath: __dirname,
			script: "",
			modules: true,
			workers: [
				{
					name: "worker",
					rootPath: __dirname,
					script: "export default {};",
					modules: true,
					bindings: { TEXT: "value" },
				},
			],
		});

		expect(converted.workers).toHaveLength(1);
		expect(converted.workers[0].config.env?.TEXT).toEqual({
			type: "text",
			value: "value",
		});
	});

	test("keeps bindings from valid explicit workers", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			script: "",
			modules: true,
			workers: [
				{
					name: "worker",
					script: "export default {};",
					modules: true,
					bindings: { FOO: "bar" },
					hyperdrives: {
						HYPERDRIVE: "postgres://postgres:local@127.0.0.1:5432/app",
					},
				},
			],
		});

		expect(converted.workers).toHaveLength(1);
		expect(converted.workers[0].config.env).toHaveProperty("FOO");
		expect(converted.workers[0].config.env).toHaveProperty("HYPERDRIVE");
	});

	test("throws for invalid Hyperdrive options in explicit workers", ({
		expect,
	}) => {
		expect(() =>
			convertV4MiniflareOptions({
				script: "",
				modules: true,
				workers: [
					{
						script: "export default {};",
						modules: true,
						hyperdrives: {
							HYPERDRIVE: "postgres://postgres@127.0.0.1:5432/app",
						},
					},
				],
			})
		).toThrow("You must provide a password");
	});

	test("preserves service-worker source paths separately from rootPath", ({
		expect,
	}) => {
		const converted = convertV4MiniflareOptions({
			scriptPath: __filename,
		});

		expect(converted.workers[0].dev?.rootPath).toBe(process.cwd());
		expect(converted.workers[0].legacy?.serviceWorkerScriptPath).toBe(
			__filename
		);
		expect(converted.workers[0].legacy?.serviceWorkerScript).toContain(
			"preserves service-worker source paths separately from rootPath"
		);
	});

	test("uses rootPath for module source paths", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			rootPath: __dirname,
			modules: [
				{
					type: "ESModule",
					path: "v4-convert.spec.ts",
				},
			],
		});

		expect(converted.workers[0].dev?.rootPath).toBe(__dirname);
		expect(converted.workers[0].config.manifest?.modulesRoot).toBe(__dirname);
		expect(converted.workers[0].config.manifest).toMatchObject({
			mainModule: "v4-convert.spec.ts",
			modules: {
				"v4-convert.spec.ts": {
					type: "esm",
				},
			},
		});
		expect(
			converted.workers[0].config.manifest?.modules["v4-convert.spec.ts"]
				?.contents
		).toContain("uses rootPath for module source paths");
	});

	test("uses rootPath for relative module source paths with separate modulesRoot", ({
		expect,
	}) => {
		const converted = convertV4MiniflareOptions({
			rootPath: __dirname,
			modulesRoot: "dist",
			modules: [
				{
					type: "ESModule",
					path: "v4-convert.spec.ts",
				},
			],
		});

		expect(converted.workers[0].config.manifest?.modulesRoot).toBe(
			path.join(__dirname, "dist")
		);
		expect(converted.workers[0].config.manifest).toMatchObject({
			mainModule: "../v4-convert.spec.ts",
			modules: {
				"../v4-convert.spec.ts": {
					type: "esm",
				},
			},
		});
		expect(
			converted.workers[0].config.manifest?.modules["../v4-convert.spec.ts"]
				?.contents
		).toContain(
			"uses rootPath for relative module source paths with separate modulesRoot"
		);
	});

	test("derives module names from resolved module paths", ({ expect }) => {
		const rootPath = path.join(__dirname, "project");
		const converted = convertV4MiniflareOptions({
			rootPath,
			modulesRoot: "src",
			modules: [
				{
					type: "ESModule",
					path: "src/index.ts",
					contents: `import "./dep.ts";`,
				},
				{
					type: "ESModule",
					path: path.join(rootPath, "src", "dep.ts"),
					contents: "export default {};",
				},
			],
		});

		expect(converted.workers[0].config.manifest).toMatchObject({
			mainModule: "index.ts",
			modulesRoot: path.join(rootPath, "src"),
			modules: {
				"index.ts": { type: "esm" },
				"dep.ts": { type: "esm" },
			},
		});
	});

	test("defaults missing modulesRoot to cwd", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			script: "export default {};",
			modules: true,
		});

		expect(converted.workers[0].config.manifest?.modulesRoot).toBe(
			process.cwd()
		);
	});

	test("uses rootPath for v4 Workers Sites paths", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			rootPath: __dirname,
			script: "export default {};",
			modules: true,
			sitePath: "public",
		});

		expect(converted.workers[0].legacy?.sitePath).toBe(
			path.join(__dirname, "public")
		);
	});

	test("keeps v4 rootPath separate from modulesRoot", ({ expect }) => {
		const rootPath = path.join(__dirname, "project");
		const modulesRoot = path.join(rootPath, ".wrangler/tmp/dev");
		const converted = convertV4MiniflareOptions({
			rootPath,
			modulesRoot,
			modules: [
				{
					type: "ESModule",
					path: path.join(modulesRoot, "index.js"),
					contents: "export default {};",
				},
			],
			textBlobBindings: { TEXT: "data/message.txt" },
		});

		expect(converted.workers[0].dev?.rootPath).toBe(rootPath);
		expect(converted.workers[0].config.manifest?.modulesRoot).toBe(modulesRoot);
		expect(converted.workers[0].legacy?.textBlobBindings).toEqual({
			TEXT: "data/message.txt",
		});
	});

	test("throws for v4 module auto-collection options", ({ expect }) => {
		expect(() =>
			convertV4MiniflareOptions({
				script: "export default {};",
				modules: true,
				modulesRules: [{ type: "Text", include: ["**/*.txt"] }],
			})
		).toThrowErrorMatchingInlineSnapshot(
			`[TypeError: Cannot convert v4 Miniflare option "modulesRules" to v5 options without losing behavior.]`
		);
	});

	test("throws for unsupported service designators", ({ expect }) => {
		expect(() =>
			convertV4MiniflareOptions({
				script: "export default {};",
				outboundService: { network: { allow: ["example.com"] } },
			})
		).toThrowErrorMatchingInlineSnapshot(
			`[TypeError: Cannot convert v4 Miniflare option "outboundService" to v5 options without losing behavior.]`
		);

		expect(() =>
			convertV4MiniflareOptions({
				script: "export default {};",
				tails: [async () => new Response()],
			})
		).toThrowErrorMatchingInlineSnapshot(
			`[TypeError: Cannot convert v4 Miniflare option "tails" to v5 options without losing behavior.]`
		);

		expect(() =>
			convertV4MiniflareOptions({
				script: "export default {};",
				tails: [
					{
						name: "tail-worker",
						remoteProxyConnectionString: new URL(
							"http://localhost:1234"
						) as unknown as RemoteProxyConnectionString,
					},
				],
			})
		).toThrowErrorMatchingInlineSnapshot(
			`[TypeError: Cannot convert v4 Miniflare option "tails[].remoteProxyConnectionString" to v5 options without losing behavior.]`
		);
	});

	test("converts tails and streaming tails to separate tail consumer lists", ({
		expect,
	}) => {
		const converted = convertV4MiniflareOptions({
			script: "export default {};",
			tails: [
				"tail-worker",
				{ name: "named-tail-worker", entrypoint: "Tail", props: { id: 1 } },
			],
			streamingTails: ["streaming-tail-worker"],
		});

		expect(converted.workers[0].config.tailConsumers).toEqual([
			{ worker: "tail-worker" },
			{ worker: "named-tail-worker", entrypoint: "Tail", props: { id: 1 } },
		]);
		expect(converted.workers[0].config.experimental).toEqual({
			streamingTailConsumers: [{ worker: "streaming-tail-worker" }],
		});
	});

	test("omits tail consumer lists without tails", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			script: "export default {};",
			tails: [],
		});

		expect(converted.workers[0].config).not.toHaveProperty("tailConsumers");
		expect(converted.workers[0].config).not.toHaveProperty("experimental");
	});

	test("preserves supported asset options", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			script: "export default {};",
			assets: {
				directory: "./public",
				binding: "ASSETS",
				routerConfig: {
					has_user_worker: true,
					invoke_user_worker_ahead_of_assets: true,
				},
				assetConfig: {
					html_handling: "auto-trailing-slash",
					not_found_handling: "single-page-application",
					base_path: "/subpath",
				},
			},
		});

		expect(converted.workers[0].config.assets).toEqual({
			directory: "./public",
			basePath: "/subpath",
			htmlHandling: "auto-trailing-slash",
			notFoundHandling: "single-page-application",
			runWorkerFirst: true,
		});
		expect(converted.workers[0].config.env?.ASSETS).toEqual({ type: "assets" });
	});

	test("preserves static routing asset options", ({ expect }) => {
		const converted = convertV4MiniflareOptions({
			script: "export default {};",
			assets: {
				directory: "./public",
				run_worker_first: ["/api/*", "!/api/asset"],
				routerConfig: {
					static_routing: {
						user_worker: ["/api/*"],
						asset_worker: ["/api/asset"],
					},
				},
			},
		});

		expect(converted.workers[0].config.assets?.runWorkerFirst).toEqual([
			"/api/*",
			"!/api/asset",
		]);
	});

	test("drops the placeholder script of an assets-only Worker", ({
		expect,
	}) => {
		const converted = convertV4MiniflareOptions({
			workers: [
				{
					name: "modules",
					modules: true,
					script: "export default {};",
					assets: {
						directory: "./public",
						routerConfig: { has_user_worker: false },
					},
				},
				{
					name: "service-worker",
					script: "addEventListener('fetch', () => {});",
					assets: {
						directory: "./public",
						routerConfig: { has_user_worker: false },
					},
				},
				{
					// The placeholder isn't read
					name: "script-path",
					scriptPath: "./does-not-exist.mjs",
					modules: true,
					assets: {
						directory: "./public",
						routerConfig: { has_user_worker: false },
					},
				},
			],
		});

		for (const worker of converted.workers) {
			expect(worker.config.manifest).toBeUndefined();
			expect(worker.legacy?.serviceWorkerScript).toBeUndefined();
			expect(worker.config.assets).toEqual({ directory: "./public" });
		}
	});

	test("keeps the script of a Worker with assets unless has_user_worker is false", ({
		expect,
	}) => {
		const converted = convertV4MiniflareOptions({
			workers: [
				{
					name: "unset",
					modules: true,
					script: "export default {};",
					assets: { directory: "./public" },
				},
				{
					name: "user-worker",
					modules: true,
					script: "export default {};",
					assets: {
						directory: "./public",
						routerConfig: { has_user_worker: true },
					},
				},
			],
		});

		for (const worker of converted.workers) {
			const manifest = worker.config.manifest;
			assert(manifest !== undefined);
			expect(manifest.modules[manifest.mainModule]).toEqual({
				type: "esm",
				contents: "export default {};",
			});
		}
	});
});
