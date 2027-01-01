import { stripVTControlCharacters } from "node:util";
import { printBindings } from "@cloudflare/workers-utils";
import { describe, test } from "vitest";
import type { Binding, PrintBindingsOptions } from "@cloudflare/workers-utils";

function captureBindings(
	bindings: Record<string, Binding>,
	options: Omit<PrintBindingsOptions, "log"> = {}
) {
	const output: string[] = [];
	printBindings(bindings, {
		...options,
		log: (message) => output.push(message),
	});
	return stripVTControlCharacters(output.join("\n"));
}

describe("printBindings", () => {
	test("prints a bindings table through the caller's logger", ({ expect }) => {
		const output = captureBindings({
			KV: { type: "kv_namespace", id: "test-kv-id" },
			SERVICE: { type: "service", service: "api-worker" },
		});

		expect(output).toContain(
			"Your Worker has access to the following bindings:"
		);
		expect(output).toContain("env.KV (test-kv-id)");
		expect(output).toContain("env.SERVICE (api-worker)");
	});

	test("distinguishes secrets from hidden environment variables", ({
		expect,
	}) => {
		const output = captureBindings({
			API_TOKEN: { type: "secret_text", value: "test-token" },
			// eslint-disable-next-line @typescript-eslint/no-deprecated -- Wrangler still marks --var values as hidden plain_text
			CLI_VAR: { type: "plain_text", value: "test-override", hidden: true },
		});

		expect(output).toMatch(/env\.API_TOKEN \("\(hidden\)"\)\s+Secret\b/);
		expect(output).toMatch(
			/env\.CLI_VAR \("\(hidden\)"\)\s+Environment Variable\b/
		);
		expect(output).not.toContain("test-token");
		expect(output).not.toContain("test-override");
	});

	test("shows the scope of global rate limit bindings", ({ expect }) => {
		const output = captureBindings({
			LOCAL_RL: {
				type: "ratelimit",
				namespace_id: "1001",
				simple: { limit: 100, period: 60 },
			},
			GLOBAL_RL: {
				type: "ratelimit",
				namespace_id: "1002",
				simple: { limit: 10, period: 10 },
				scope: "global",
			},
		});

		expect(output).toContain("env.LOCAL_RL (100 requests/60s)");
		expect(output).toContain("env.GLOBAL_RL (10 requests/10s, global)");
	});

	test("accepts the structural subset of a Miniflare worker registry", ({
		expect,
	}) => {
		const output = captureBindings(
			{
				SERVICE: { type: "service", service: "api-worker" },
			},
			{
				local: true,
				registry: {
					"api-worker": { debugPortAddress: "127.0.0.1:9229" },
				},
			}
		);

		expect(output).toContain("local [connected]");
	});

	test("labels RealtimeKit bindings as remote when `remote: true` is set", ({
		expect,
	}) => {
		const output = captureBindings(
			{
				RTK: {
					type: "realtimekit",
					app_id: "2da1c5c6-8e8f-4119-b89e-18558e051486",
					remote: true,
				},
			},
			{ local: true }
		);

		expect(output).toMatch(
			/env\.RTK \(2da1c5c6-8e8f-4119-b89e-18558e051486\)\s+RealtimeKit\s+remote/
		);
	});

	test("labels RealtimeKit bindings as unsupported without `remote: true`", ({
		expect,
	}) => {
		const output = captureBindings(
			{
				RTK: {
					type: "realtimekit",
					app_id: "2da1c5c6-8e8f-4119-b89e-18558e051486",
				},
			},
			{ local: true }
		);

		expect(output).toMatch(
			/env\.RTK \(2da1c5c6-8e8f-4119-b89e-18558e051486\)\s+RealtimeKit\s+not supported/
		);
	});

	test("labels OTLP bindings as remote when `remote: true` is set", ({
		expect,
	}) => {
		const output = captureBindings(
			{ OTLP: { type: "otlp", remote: true } },
			{ local: true }
		);

		expect(output).toMatch(/env\.OTLP\s+OTLP\s+remote/);
	});

	test("labels OTLP bindings as unsupported without `remote: true`", ({
		expect,
	}) => {
		const output = captureBindings({ OTLP: { type: "otlp" } }, { local: true });

		expect(output).toMatch(/env\.OTLP\s+OTLP\s+not supported/);
	});

	test.for([undefined, true])(
		"labels K2 bindings as remote in local development with remote=%s",
		(remote, { expect }) => {
			const output = captureBindings(
				{
					ORDERS: {
						type: "k2",
						stream: "0123456789abcdef0123456789abcdef",
						...(remote === undefined ? {} : { remote }),
					},
				},
				{ local: true }
			);

			expect(output).toMatch(
				/env\.ORDERS \(0123456789abcdef0123456789abcdef\)\s+K2 Stream\s+remote/
			);
		}
	);

	test("labels K2 bindings as unsupported when remote bindings are disabled", ({
		expect,
	}) => {
		const output = captureBindings(
			{
				ORDERS: { type: "k2", stream: "0123456789abcdef0123456789abcdef" },
			},
			{ local: true, remoteBindingsDisabled: true }
		);

		expect(output).toMatch(/K2 Stream\s+not supported/);
	});

	test("prints OIDC token bindings with their audience and alg", ({
		expect,
	}) => {
		const output = captureBindings({
			API_TOKEN: { type: "oidc_token", audience: "https://api.example.com" },
			RSA_TOKEN: {
				type: "oidc_token",
				audience: "api://token-exchange",
				alg: "RS256",
			},
		});

		expect(output).toMatch(
			/env\.API_TOKEN \(https:\/\/api\.example\.com\)\s+OIDC Token/
		);
		expect(output).toMatch(
			/env\.RSA_TOKEN \(api:\/\/token-exchange, RS256\)\s+OIDC Token/
		);
	});

	test("prints federated credential bindings with their provider and target", ({
		expect,
	}) => {
		const output = captureBindings({
			ORDERS_AWS: {
				type: "federated_credential",
				provider: "aws",
				role_arn: "arn:aws:iam::123456789012:role/orders-worker",
				region: "eu-west-1",
			},
			VERTEX: {
				type: "federated_credential",
				provider: "gcp",
				workload_identity_provider:
					"projects/1/locations/global/workloadIdentityPools/workers/providers/cloudflare",
				service_account: "vertex@my-project.iam.gserviceaccount.com",
			},
			ORDERS_RUN: {
				type: "federated_credential",
				provider: "gcp",
				workload_identity_provider:
					"projects/1/locations/global/workloadIdentityPools/workers/providers/cloudflare",
				service_account: "orders@my-project.iam.gserviceaccount.com",
				target_url: "https://orders-123456789012.us-central1.run.app",
			},
			CLAUDE: {
				type: "federated_credential",
				provider: "anthropic",
				organization_id: "6b1f7c2e-8d3a-4f5b-9c0d-1e2f3a4b5c6d",
				federation_rule_id: "fdrl_01AbCdEfGh",
			},
			GRAPH: {
				type: "federated_credential",
				provider: "azure",
				tenant_id: "cc96b2d2-d808-4ff0-a6c0-cdeecde33a9c",
				client_id: "0f5b2c1d-3e4a-4b6c-8d7e-9f0a1b2c3d4e",
			},
		});

		expect(output).toMatch(
			/env\.ORDERS_AWS \(aws, arn:aws:iam::123456789012:role\/orders-worker\)\s+Federated Credential/
		);
		expect(output).toMatch(
			/env\.VERTEX \(gcp, vertex@my-project\.iam\.gserviceaccount\.com\)\s+Federated Credential/
		);
		expect(output).toMatch(
			/env\.ORDERS_RUN \(gcp, https:\/\/orders-123456789012\.us-central1\.run\.app\)\s+Federated Credential/
		);
		expect(output).toMatch(
			/env\.CLAUDE \(anthropic, fdrl_01AbCdEfGh\)\s+Federated Credential/
		);
		expect(output).toMatch(
			/env\.GRAPH \(azure, 0f5b2c1d-3e4a-4b6c-8d7e-9f0a1b2c3d4e\)\s+Federated Credential/
		);
	});

	test("labels federated credential bindings as unsupported in local development by default", ({
		expect,
	}) => {
		const output = captureBindings(
			{
				ORDERS_AWS: {
					type: "federated_credential",
					provider: "aws",
					role_arn: "arn:aws:iam::123456789012:role/orders-worker",
					region: "eu-west-1",
				},
			},
			{ local: true }
		);

		expect(output).toMatch(/Federated Credential\s+not supported/);
	});

	test.for([
		{ label: "explicit remote", disabled: false, mode: "remote" },
		{
			label: "explicit remote, remote disabled",
			disabled: true,
			mode: "not supported",
		},
	])(
		"labels federated credential bindings as $mode in local development for $label",
		({ disabled, mode }, { expect }) => {
			const output = captureBindings(
				{
					ORDERS_AWS: {
						type: "federated_credential",
						provider: "aws",
						role_arn: "arn:aws:iam::123456789012:role/orders-worker",
						region: "eu-west-1",
						remote: true,
					},
				},
				{ local: true, remoteBindingsDisabled: disabled }
			);

			expect(output).toMatch(new RegExp(`Federated Credential\\s+${mode}`));
		}
	);

	test.for([
		{
			label: "default",
			remote: undefined,
			disabled: false,
			mode: "not supported",
		},
		{
			label: "explicit local",
			remote: false,
			disabled: false,
			mode: "not supported",
		},
		{ label: "explicit remote", remote: true, disabled: false, mode: "remote" },
		{
			label: "default, remote disabled",
			remote: undefined,
			disabled: true,
			mode: "not supported",
		},
		{
			label: "explicit remote, remote disabled",
			remote: true,
			disabled: true,
			mode: "not supported",
		},
	])(
		"labels OIDC token bindings as $mode in local development for $label",
		({ remote, disabled, mode }, { expect }) => {
			const output = captureBindings(
				{
					API_TOKEN: {
						type: "oidc_token",
						audience: "https://api.example.com",
						...(remote === undefined ? {} : { remote }),
					},
				},
				{ local: true, remoteBindingsDisabled: disabled }
			);

			expect(output).toMatch(new RegExp(`OIDC Token\\s+${mode}`));
		}
	);

	test.for([
		{ label: "default", remote: undefined, disabled: false, mode: "local" },
		{ label: "explicit local", remote: false, disabled: false, mode: "local" },
		{ label: "explicit remote", remote: true, disabled: false, mode: "remote" },
		{
			label: "default, remote disabled",
			remote: undefined,
			disabled: true,
			mode: "local",
		},
		{
			label: "explicit remote, remote disabled",
			remote: true,
			disabled: true,
			mode: "local",
		},
	])(
		"labels Artifacts bindings as $mode for $label",
		({ remote, disabled, mode }, { expect }) => {
			const output = captureBindings(
				{
					REPOS: {
						type: "artifacts",
						namespace: "review",
						...(remote === undefined ? {} : { remote }),
					},
				},
				{ local: true, remoteBindingsDisabled: disabled }
			);
			expect(output).toMatch(
				new RegExp(`env\\.REPOS \\(review\\)\\s+Artifacts\\s+${mode}`)
			);
		}
	);

	test("says containers are disabled instead of listing them", ({ expect }) => {
		const output = captureBindings(
			{},
			{
				containers: [
					{
						class_name: "Sandbox",
						scheduling_policy: "durable_object",
						images: { sandbox: { dockerfile: "./container/Dockerfile" } },
					},
				],
				containersDisabled: true,
			}
		);

		expect(output).toContain("Containers are disabled locally.");
		expect(output).not.toContain("Sandbox");
	});

	test.for([{ class_name: "Sandbox" }, { name: "Sandbox" }])(
		"prints Durable Object-managed containers using their configured identity %j",
		(identity, { expect }) => {
			const output = captureBindings(
				{},
				{
					containers: [
						{
							...identity,
							scheduling_policy: "durable_object",
							images: {
								sandbox: { dockerfile: "./container/Dockerfile" },
							},
						},
					],
				}
			);

			expect(output).toContain(
				"The following containers are available:\n- Sandbox (durable_object)"
			);
			expect(output).not.toContain("undefined");
		}
	);
});
