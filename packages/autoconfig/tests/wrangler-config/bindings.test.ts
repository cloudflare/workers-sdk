import { describe, it } from "vitest";
import { renderCloudflareConfig } from "../../src/cloudflare-config/render";
import { convertBindings } from "../../src/wrangler-config/bindings";
import { convertWranglerConfig } from "../../src/wrangler-config/convert";
import type { MigrationFollowUp } from "../../src/wrangler-config/types";
import type { RawConfig } from "@cloudflare/workers-utils/config";

describe("Wrangler binding conversion", () => {
	it("converts supported bindings and reports manual work", ({ expect }) => {
		const imports = new Set<string>();
		const followUps: MigrationFollowUp[] = [];
		const bindings = convertBindings(
			{
				ai: { binding: "AI", remote: true },
				analytics: { binding: "ANALYTICS" },
				assets: { binding: "ASSETS" },
				d1_databases: [
					{
						binding: "DB",
						database_id: "database-id",
						database_name: "database",
						preview_database_id: "preview-id",
						remote: true,
					},
				],
				dispatch_namespaces: [
					{
						binding: "DISPATCH",
						namespace: "namespace",
						outbound: {
							environment: "staging",
							service: "outbound",
						},
					},
				],
				durable_objects: {
					bindings: [{ class_name: "Counter", name: "COUNTER" }],
				},
				kv_namespaces: [{ binding: "CACHE", id: "namespace-id" }],
				name: "worker",
				queues: {
					producers: [
						{
							binding: "QUEUE",
							delivery_delay: 5,
							queue: "jobs",
						},
					],
				},
				secrets: { required: ["API_TOKEN"] },
				send_email: [
					{
						allowed_destination_addresses: [],
						name: "EMAIL",
					},
				],
				services: [
					{
						binding: "SERVICE",
						environment: "staging",
						service: "backend",
					},
				],
				unsafe: {
					bindings: [{ name: "UNSAFE", type: "example", value: true }],
				},
				vars: { JSON: { enabled: true }, TEXT: "value" },
				version_metadata: { binding: "VERSION" },
				workflows: [{ binding: "WORKFLOW", name: "workflow" }],
			},
			"",
			imports,
			(followUp) => followUps.push(followUp)
		);

		expect({
			bindings,
			followUps,
			imports: [...imports],
		}).toMatchSnapshot();
	});

	it("converts string-valued JSON without turning it into text", ({
		expect,
	}) => {
		const bindings = convertBindings(
			{ json_vars: { JSON_STRING: "hello" }, vars: { TEXT: "hello" } },
			"",
			new Set(),
			() => {}
		);
		expect(bindings?.properties).toEqual([
			{
				key: "TEXT",
				value: { kind: "call", callee: "bindings.text", args: ["hello"] },
			},
			{
				key: "JSON_STRING",
				value: { kind: "call", callee: "bindings.json", args: ["hello"] },
			},
		]);
	});

	it("reports invalid and duplicate binding names", ({ expect }) => {
		const followUps: MigrationFollowUp[] = [];
		convertBindings(
			{
				kv_namespaces: [
					{ binding: "", id: "invalid" },
					{ binding: "DUPLICATE", id: "first" },
				],
				vars: { DUPLICATE: "second" },
			},
			"",
			new Set(),
			(followUp) => followUps.push(followUp)
		);

		expect(followUps.map(({ code }) => code)).toEqual([
			"invalid-binding",
			"binding-name-collision",
		]);
	});

	it("reports non-string values in json_vars without dropping valid bindings", ({
		expect,
	}) => {
		const followUps: MigrationFollowUp[] = [];
		const bindings = convertBindings(
			{ json_vars: { LIMIT: 1, MODE: "test" } },
			"env.staging",
			new Set(),
			(followUp) => followUps.push(followUp)
		);

		expect(bindings?.properties.map(({ key }) => key)).toEqual(["MODE"]);
		expect(followUps).toMatchObject([
			{ code: "invalid-binding", sourcePath: "env.staging.json_vars.LIMIT" },
		]);
	});

	it("converts a federated credential with its provider's options", ({
		expect,
	}) => {
		const imports = new Set<string>();
		const bindings = convertBindings(
			{
				federated_credentials: [
					{
						binding: "ORDERS_RUN",
						provider: "gcp",
						workload_identity_provider:
							"projects/123/locations/global/workloadIdentityPools/workers/providers/cloudflare",
						service_account: "orders@my-project.iam.gserviceaccount.com",
						target_url: "https://orders-123.us-central1.run.app",
						audience: "https://example.com/orders",
					},
				],
			},
			"",
			imports,
			() => {}
		);

		expect({ bindings, imports: [...imports] }).toMatchSnapshot();
	});

	it("reports federated credentials with an unsupported provider", ({
		expect,
	}) => {
		const followUps: MigrationFollowUp[] = [];
		const bindings = convertBindings(
			{
				federated_credentials: [
					{ binding: "AZURE", provider: "azure" },
					{ binding: "INHERITED", provider: "constructor" },
				],
			},
			"",
			new Set(),
			(followUp) => followUps.push(followUp)
		);

		expect(bindings).toBeUndefined();
		expect(followUps.map(({ code, sourcePath }) => [code, sourcePath])).toEqual(
			[
				["invalid-binding", "federated_credentials.0"],
				["invalid-binding", "federated_credentials.1"],
			]
		);
	});

	it("converts a Hyperdrive local connection string", ({ expect }) => {
		const followUps: MigrationFollowUp[] = [];
		const bindings = convertBindings(
			{
				hyperdrive: [
					{
						binding: "DATABASE",
						id: "hyperdrive-id",
						localConnectionString: "postgres://localhost/database",
					},
				],
			},
			"",
			new Set(),
			(followUp) => followUps.push(followUp)
		);

		expect(bindings).toEqual({
			kind: "object",
			properties: [
				{
					key: "DATABASE",
					value: {
						args: [
							{
								kind: "object",
								properties: [
									{ key: "id", value: "hyperdrive-id" },
									{
										key: "dev",
										value: {
											kind: "object",
											properties: [
												{
													key: "connectionString",
													value: "postgres://localhost/database",
												},
											],
										},
									},
								],
							},
						],
						callee: "bindings.hyperdrive",
						kind: "call",
					},
				},
			],
		});
		expect(followUps).toEqual([]);
	});

	it("converts R2 local S3 credentials with remote development", ({
		expect,
	}) => {
		const followUps: MigrationFollowUp[] = [];
		const bindings = convertBindings(
			{
				r2_buckets: [
					{
						binding: "BUCKET",
						bucket_name: "bucket-name",
						local_dev: {
							experimental_s3_credentials: {
								accessKeyId: "access-key-id",
								secretAccessKey: "secret-access-key",
							},
						},
						remote: true,
					},
				],
			},
			"",
			new Set(),
			(followUp) => followUps.push(followUp)
		);

		expect(bindings).toEqual({
			kind: "object",
			properties: [
				{
					key: "BUCKET",
					value: {
						args: [
							{
								kind: "object",
								properties: [
									{ key: "name", value: "bucket-name" },
									{
										key: "dev",
										value: {
											kind: "object",
											properties: [
												{ key: "remote", value: true },
												{
													key: "experimentalS3Credentials",
													value: {
														kind: "object",
														properties: [
															{
																key: "accessKeyId",
																value: "access-key-id",
															},
															{
																key: "secretAccessKey",
																value: "secret-access-key",
															},
														],
													},
												},
											],
										},
									},
								],
							},
						],
						callee: "bindings.r2",
						kind: "call",
					},
				},
			],
		});
		expect(followUps).toEqual([]);
	});

	it("reports only differing R2 preview bucket names", ({ expect }) => {
		const followUps: MigrationFollowUp[] = [];
		const bindings = convertBindings(
			{
				r2_buckets: [
					{
						binding: "SAME",
						bucket_name: "same-bucket",
						preview_bucket_name: "same-bucket",
					},
					{
						binding: "DIFFERENT",
						bucket_name: "production-bucket",
						preview_bucket_name: "preview-bucket",
					},
					{
						binding: "ABSENT",
						bucket_name: "bucket-without-preview",
					},
				],
			},
			"",
			new Set(),
			(followUp) => followUps.push(followUp)
		);

		expect(bindings?.properties.map(({ key }) => key)).toEqual([
			"SAME",
			"DIFFERENT",
			"ABSENT",
		]);
		expect(followUps).toHaveLength(1);
		expect(followUps[0]).toMatchObject({
			code: "unsupported-binding-options",
			message: `The options \`preview_bucket_name\` at \`r2_buckets.1\` require manual migration.`,
			sourcePath: "r2_buckets.1",
		});
	});

	it("reports bindings to the Worker's own exports as non-blocking", ({
		expect,
	}) => {
		const followUps: MigrationFollowUp[] = [];
		const inline: boolean[] = [];
		const bindings = convertBindings(
			{
				compatibility_date: "2026-01-01",
				durable_objects: {
					bindings: [
						{ class_name: "Counter", name: "COUNTER" },
						{ class_name: "Counter", name: "NAMED", script_name: "app" },
						{ class_name: "Counter", name: "OTHER", script_name: "other" },
					],
				},
				name: "app",
				services: [
					{ binding: "SELF", service: "app" },
					{
						binding: "API",
						entrypoint: "Api",
						props: { tenant: "a" },
						service: "app",
					},
					{ binding: "BACKEND", service: "backend" },
				],
				workflows: [
					{ binding: "JOBS", class_name: "Jobs", name: "jobs" },
					{
						binding: "REMOTE",
						class_name: "Remote",
						name: "remote",
						script_name: "other",
					},
				],
			},
			"",
			new Set(),
			(followUp, options) => {
				followUps.push(followUp);
				inline.push(options?.inline ?? false);
			}
		);

		const selfBindings = followUps.filter(
			({ code }) => code === "self-binding"
		);
		expect(
			selfBindings.map(({ blocking, sourcePath }) => ({ blocking, sourcePath }))
		).toEqual([
			{ blocking: false, sourcePath: "services.0" },
			{ blocking: false, sourcePath: "services.1" },
			{ blocking: false, sourcePath: "durable_objects.bindings[0]" },
			{ blocking: false, sourcePath: "durable_objects.bindings[1]" },
			{ blocking: false, sourcePath: "workflows.0" },
		]);
		expect(selfBindings.map(({ message }) => message)).toEqual([
			"`SELF` binds to this Worker's default export. Use `exports.default` from `cloudflare:workers` (or `ctx.exports.default`) instead: it's typed, and in a Preview it stays inside the Preview. Then remove `SELF` from `worker.env`.",
			"`API` binds to `Api`, which this Worker exports. Use `exports.Api` from `cloudflare:workers` (or `ctx.exports.Api`) instead: it's typed, and in a Preview it stays inside the Preview. To pass `props`, call `exports.Api({ props })`. Then remove `API` from `worker.env`.",
			"`COUNTER` binds to `Counter`, which this Worker exports. Use `exports.Counter` from `cloudflare:workers` (or `ctx.exports.Counter`) instead: it's typed, and in a Preview it stays inside the Preview. Then remove `COUNTER` from `worker.env`.",
			"`NAMED` binds to `Counter`, which this Worker exports. Use `exports.Counter` from `cloudflare:workers` (or `ctx.exports.Counter`) instead: it's typed, and in a Preview it stays inside the Preview. Then remove `NAMED` from `worker.env`.",
			"`JOBS` binds to `Jobs`, which this Worker exports. Use `exports.Jobs` from `cloudflare:workers` (or `ctx.exports.Jobs`) instead: it's typed. Then remove `JOBS` from `worker.env`.",
		]);
		expect(inline).toEqual(followUps.map(() => true));

		const counter = bindings?.properties.find(({ key }) => key === "COUNTER");
		expect(counter?.value).toMatchObject({
			args: [
				{
					properties: [
						{
							comments: [
								{ blocking: false, message: selfBindings[2]?.message },
							],
							key: "worker",
							value: "app",
						},
						{ key: "exportName", value: "Counter" },
					],
				},
			],
		});
	});

	it("explains what ctx.exports needs only when it is off", ({ expect }) => {
		// Returns what the follow-up says after its removal instruction.
		const requirement = (source: Record<string, unknown>) => {
			const followUps: MigrationFollowUp[] = [];
			convertBindings(
				{
					durable_objects: {
						bindings: [{ class_name: "Counter", name: "COUNTER" }],
					},
					name: "app",
					...source,
				},
				"",
				new Set(),
				(followUp) => followUps.push(followUp)
			);
			return followUps[0]?.message
				.split("Then remove `COUNTER` from `worker.env`.")[1]
				?.trim();
		};
		const needsDateOrFlag =
			"`exports` needs a `compatibilityDate` of `2025-11-17` or later, or the `enable_ctx_exports` compatibility flag.";

		expect(requirement({ compatibility_date: "2025-11-17" })).toBe("");
		expect(
			requirement({
				compatibility_date: "2024-01-01",
				compatibility_flags: ["enable_ctx_exports"],
			})
		).toBe("");
		expect(requirement({ compatibility_date: "2025-11-16" })).toBe(
			needsDateOrFlag
		);
		expect(requirement({})).toBe(needsDateOrFlag);
		expect(
			requirement({
				compatibility_date: "2026-01-01",
				compatibility_flags: ["disable_ctx_exports"],
			})
		).toBe(
			"`exports` is off because of the `disable_ctx_exports` compatibility flag. Remove it."
		);
		expect(
			requirement({
				compatibility_date: "2024-01-01",
				compatibility_flags: ["disable_ctx_exports"],
			})
		).toBe(
			"`exports` is off because of the `disable_ctx_exports` compatibility flag. Remove it, then set a `compatibilityDate` of `2025-11-17` or later, or the `enable_ctx_exports` compatibility flag."
		);
	});

	it("reports only the Workflow that each class exports", ({ expect }) => {
		const followUps: MigrationFollowUp[] = [];
		convertBindings(
			{
				compatibility_date: "2026-01-01",
				exports: { Declared: { name: "declared", type: "workflow" } },
				name: "app",
				workflows: [
					{ binding: "FIRST", class_name: "Runner", name: "first" },
					{ binding: "SECOND", class_name: "Runner", name: "second" },
					// `OTHER` comes first, so only the `exports` entry picks `declared`.
					{ binding: "OTHER", class_name: "Declared", name: "other" },
					{ binding: "DECLARED", class_name: "Declared", name: "declared" },
				],
			},
			"",
			new Set(),
			(followUp) => followUps.push(followUp)
		);

		expect(
			followUps
				.filter(({ code }) => code === "self-binding")
				.map(({ sourcePath }) => sourcePath)
		).toEqual(["workflows.0", "workflows.3"]);
	});

	it("blocks on a Preview Durable Object binding that had no script_name", ({
		expect,
	}) => {
		const followUps: MigrationFollowUp[] = [];
		convertBindings(
			{
				compatibility_date: "2026-01-01",
				durable_objects: {
					bindings: [
						{ class_name: "Counter", name: "COUNTER" },
						{ class_name: "Counter", name: "NAMED", script_name: "app" },
					],
				},
				name: "app",
			},
			"env.staging.previews",
			new Set(),
			(followUp) => followUps.push(followUp)
		);

		expect(
			followUps.map(({ blocking, code, docsUrl, message, sourcePath }) => ({
				blocking,
				code,
				docsUrl,
				message,
				sourcePath,
			}))
		).toEqual([
			{
				blocking: true,
				code: "preview-durable-object-namespace",
				docsUrl:
					"https://developers.cloudflare.com/workers/previews/resources/#use-cf-configuration",
				message:
					"`COUNTER` had no `script_name`, so each Wrangler Preview had its own `Counter` namespace. The migrated binding names `app`, so Previews now call the deployed Worker's `Counter` objects, which run the deployed code and use the deployed data. To give each Preview its own namespace again, use `exports.Counter` from `cloudflare:workers` (or `ctx.exports.Counter`) instead, then remove `COUNTER` from `worker.env`.",
				sourcePath: "env.staging.previews.durable_objects.bindings[0]",
			},
			{
				blocking: false,
				code: "self-binding",
				docsUrl:
					"https://developers.cloudflare.com/workers/runtime-apis/context/#exports",
				message:
					"`NAMED` binds to `Counter`, which this Worker exports. Use `exports.Counter` from `cloudflare:workers` (or `ctx.exports.Counter`) instead: it's typed, and in a Preview it stays inside the Preview. Then remove `NAMED` from `worker.env`.",
				sourcePath: "env.staging.previews.durable_objects.bindings[1]",
			},
		]);
	});

	it("keeps remote development on an OIDC token binding", ({ expect }) => {
		const converted = convertWranglerConfig(
			{
				compatibility_date: "2026-09-23",
				name: "orders",
				oidc_tokens: [
					{
						binding: "AWS_TOKEN",
						audience: "sts.amazonaws.com",
						alg: "RS256",
						remote: true,
					},
				],
			} satisfies RawConfig,
			"wrangler",
			[]
		);

		expect(converted.followUps).toEqual([]);
		expect(renderCloudflareConfig(converted)).toMatchInlineSnapshot(`
			"import { bindings, defineConfig } from "cf/config";

			export default defineConfig({
				worker: {
					name: "orders",
					compatibilityDate: "2026-09-23",
					env: {
						AWS_TOKEN: bindings.oidcToken({
							audience: "sts.amazonaws.com",
							alg: "RS256",
							dev: {
								remote: true,
							},
						}),
					},
				},
			});
			"
		`);
	});

	it("keeps remote development on a federated credential binding", ({
		expect,
	}) => {
		const converted = convertWranglerConfig(
			{
				compatibility_date: "2026-09-23",
				name: "orders",
				federated_credentials: [
					{
						binding: "ORDERS_AWS",
						provider: "aws",
						role_arn: "arn:aws:iam::123456789012:role/orders-worker",
						region: "eu-west-1",
						remote: true,
					},
				],
			} satisfies RawConfig,
			"wrangler",
			[]
		);

		expect(converted.followUps).toEqual([]);
		expect(renderCloudflareConfig(converted)).toMatchInlineSnapshot(`
			"import { bindings, defineConfig } from "cf/config";

			export default defineConfig({
				worker: {
					name: "orders",
					compatibilityDate: "2026-09-23",
					env: {
						ORDERS_AWS: bindings.federatedCredential({
							provider: "aws",
							roleArn: "arn:aws:iam::123456789012:role/orders-worker",
							region: "eu-west-1",
							dev: {
								remote: true,
							},
						}),
					},
				},
			});
			"
		`);
	});

	it("does not report a self-binding that was not migrated", ({ expect }) => {
		const followUps: MigrationFollowUp[] = [];
		convertBindings(
			{
				durable_objects: {
					bindings: [
						{ class_name: "Counter", name: "" },
						{ name: "MISSING_CLASS" },
					],
				},
				name: "app",
				services: [{ binding: "SELF", service: "app" }],
				vars: { SELF: "value" },
			},
			"",
			new Set(),
			(followUp) => followUps.push(followUp)
		);

		expect(followUps.map(({ code }) => code)).toEqual([
			"binding-name-collision",
			"invalid-binding",
			"durable-object-missing-class",
		]);
	});
});
