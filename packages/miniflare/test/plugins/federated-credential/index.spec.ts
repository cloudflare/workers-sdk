import { newWebSocketRpcSession, RpcTarget } from "capnweb";
import {
	FEDERATED_CREDENTIAL_PLUGIN,
	Miniflare,
	ProxyNodeBinding,
} from "miniflare";
import { describe, test } from "vitest";
import { singleModuleManifest, useDispose, useServer } from "../../test-shared";
import type { RemoteProxyConnectionString } from "miniflare";

function workerOptions(bindings = true) {
	return {
		config: {
			env: bindings
				? {
						ORDERS_AWS: {
							type: "federated-credential",
							provider: "aws",
							roleArn: "arn:aws:iam::123456789012:role/orders-worker",
							region: "eu-west-1",
							dev: { remote: true },
						},
					}
				: {},
		},
	} as unknown as Parameters<typeof FEDERATED_CREDENTIAL_PLUGIN.getBindings>[0];
}

// There's no local signer: every federated credential binding goes to the remote proxy.
describe("federated credential plugin", () => {
	test("creates a service binding to the remote proxy", async ({ expect }) => {
		const bindings = await FEDERATED_CREDENTIAL_PLUGIN.getBindings(
			workerOptions(),
			{} as Parameters<typeof FEDERATED_CREDENTIAL_PLUGIN.getBindings>[1],
			0
		);

		expect(bindings).toEqual([
			expect.objectContaining({
				name: "ORDERS_AWS",
				service: expect.objectContaining({
					name: "federated-credential:remote",
				}),
			}),
		]);
	});

	test("creates Node proxy bindings", async ({ expect }) => {
		const bindings = await FEDERATED_CREDENTIAL_PLUGIN.getNodeBindings(
			workerOptions(),
			{} as Parameters<typeof FEDERATED_CREDENTIAL_PLUGIN.getNodeBindings>[1]
		);

		expect(Object.keys(bindings)).toEqual(["ORDERS_AWS"]);
		expect(bindings.ORDERS_AWS).toBeInstanceOf(ProxyNodeBinding);
	});

	test("creates the remote service only when configured", async ({
		expect,
	}) => {
		const services = await FEDERATED_CREDENTIAL_PLUGIN.getServices({
			options: workerOptions(),
		} as Parameters<typeof FEDERATED_CREDENTIAL_PLUGIN.getServices>[0]);
		const emptyServices = await FEDERATED_CREDENTIAL_PLUGIN.getServices({
			options: workerOptions(false),
		} as Parameters<typeof FEDERATED_CREDENTIAL_PLUGIN.getServices>[0]);

		expect(services).toEqual([
			expect.objectContaining({ name: "federated-credential:remote" }),
		]);
		expect(emptyServices).toEqual([]);
	});
});

const FETCH_SCRIPT = /* javascript */ `
	export default {
		async fetch(request, env) {
			try {
				const response = await env.ORDERS_AWS.fetch(
					"https://dynamodb.eu-west-1.amazonaws.com/",
					{
						method: "POST",
						headers: { "x-amz-target": "DynamoDB_20120810.ListTables" },
						body: "{}",
					}
				);
				return new Response(await response.text());
			} catch (error) {
				return new Response(String(error?.message ?? error), { status: 500 });
			}
		},
	};
`;

// What the AWS SDK's request handler does with the binding.
const HANDLE_SCRIPT = /* javascript */ `
	export default {
		async fetch(request, env) {
			const { response } = await env.ORDERS_AWS.handle({
				method: "GET",
				protocol: "https:",
				hostname: "s3.eu-west-1.amazonaws.com",
				path: "/orders/1",
				headers: {},
			});
			return new Response(response.body, { status: response.statusCode });
		},
	};
`;

function makeMiniflare(
	script: string,
	remote: boolean,
	proxyUrl?: URL
): Miniflare {
	return new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-01-01",
					manifest: singleModuleManifest(script),
					env: {
						ORDERS_AWS: {
							type: "federated-credential",
							provider: "aws",
							roleArn: "arn:aws:iam::123456789012:role/orders-worker",
							region: "eu-west-1",
							dev: { remote },
						},
					},
				},
				dev: {
					remoteProxyConnectionString: proxyUrl as
						| RemoteProxyConnectionString
						| undefined,
				},
			},
		],
	});
}

describe("federated credential binding", () => {
	test("sends a request to the remote proxy with the provider's URL", async ({
		expect,
	}) => {
		const requests: Record<string, unknown>[] = [];
		const { http: proxyUrl } = await useServer((req, res) => {
			requests.push({
				method: req.method,
				binding: req.headers["mf-binding"],
				url: req.headers["mf-url"],
				target: req.headers["mf-header-x-amz-target"],
			});
			res.end(JSON.stringify({ TableNames: ["orders"] }));
		});
		const mf = makeMiniflare(FETCH_SCRIPT, true, proxyUrl);
		useDispose(mf);

		const response = await mf.dispatchFetch("http://localhost/");

		expect(await response.json()).toEqual({ TableNames: ["orders"] });
		expect(requests).toEqual([
			{
				method: "POST",
				binding: "ORDERS_AWS",
				url: "https://dynamodb.eu-west-1.amazonaws.com/",
				target: "DynamoDB_20120810.ListTables",
			},
		]);
	});

	test("calls the AWS SDK handler over RPC, with a streamed body", async ({
		expect,
	}) => {
		const handled: unknown[] = [];
		class AwsCredentialBinding extends RpcTarget {
			handle(request: unknown) {
				handled.push(request);
				return {
					response: {
						statusCode: 200,
						headers: {},
						body: new Blob(["an order"]).stream(),
					},
				};
			}
		}
		const { http: proxyUrl } = await useServer(
			(req, res) => {
				res.statusCode = 500;
				res.end("expected a WebSocket request");
			},
			(socket) => {
				newWebSocketRpcSession(
					socket as unknown as WebSocket,
					new AwsCredentialBinding()
				);
			}
		);
		const mf = makeMiniflare(HANDLE_SCRIPT, true, proxyUrl);
		useDispose(mf);

		const response = await mf.dispatchFetch("http://localhost/");

		expect(await response.text()).toBe("an order");
		expect(handled).toEqual([
			{
				method: "GET",
				protocol: "https:",
				hostname: "s3.eu-west-1.amazonaws.com",
				path: "/orders/1",
				headers: {},
			},
		]);
	});

	test("fails without `remote: true`", async ({ expect }) => {
		const { http: proxyUrl } = await useServer((req, res) => res.end("ok"));
		const mf = makeMiniflare(FETCH_SCRIPT, false, proxyUrl);
		useDispose(mf);

		const response = await mf.dispatchFetch("http://localhost/");

		expect(response.status).toBe(500);
		expect(await response.text()).toContain(
			"Binding ORDERS_AWS needs to be run remotely"
		);
	});
});
