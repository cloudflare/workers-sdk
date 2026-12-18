import { describe, it } from "vitest";
import { buildMiniflareBindingOptions } from "../../dev/miniflare";
import { mockConsoleMethods } from "../helpers/mock-console";
import type { Binding } from "@cloudflare/workers-utils";
import type { RemoteProxyConnectionString } from "miniflare";

const remoteProxyConnectionString = new URL(
	"http://localhost:52222/"
) as RemoteProxyConnectionString;

const credential = {
	type: "federated_credential",
	provider: "aws",
	role_arn: "arn:aws:iam::123456789012:role/orders-worker",
	region: "eu-west-1",
} satisfies Extract<Binding, { type: "federated_credential" }>;

function buildFederatedCredentialOptions(
	binding: Extract<Binding, { type: "federated_credential" }>,
	connectionString?: RemoteProxyConnectionString
) {
	const { bindingOptions } = buildMiniflareBindingOptions(
		{
			name: "test-worker",
			complianceRegion: undefined,
			bindings: { ORDERS_AWS: binding },
			queueConsumers: undefined,
			migrations: undefined,
			exports: undefined,
			tails: [],
			streamingTails: [],
			enableContainers: false,
		},
		connectionString
	);
	return bindingOptions.federatedCredentials;
}

// The binding exchanges the Worker's OIDC token, and there's no local signer. With `remote: true`,
// it's proxied to a remote dev session of the deployed Worker, which gets real credentials for the
// subject worker:<script tag>:dev.
describe("federated_credential bindings in local dev", () => {
	const std = mockConsoleMethods();

	it("proxies a remote binding to the remote session", ({ expect }) => {
		expect(
			buildFederatedCredentialOptions(
				{ ...credential, audience: "https://example.com/aws", remote: true },
				remoteProxyConnectionString
			)
		).toEqual({
			ORDERS_AWS: {
				provider: "aws",
				role_arn: "arn:aws:iam::123456789012:role/orders-worker",
				region: "eu-west-1",
				audience: "https://example.com/aws",
				remoteProxyConnectionString,
			},
		});
		expect(std.warn).toBe("");
	});

	it("warns, and has no remote session, without `remote: true`", ({
		expect,
	}) => {
		expect(
			buildFederatedCredentialOptions(credential, remoteProxyConnectionString)
		).toEqual({
			ORDERS_AWS: {
				provider: "aws",
				role_arn: "arn:aws:iam::123456789012:role/orders-worker",
				region: "eu-west-1",
				remoteProxyConnectionString: undefined,
			},
		});
		expect(std.warn).toContain(
			"Federated Credential bindings do not support local development"
		);
	});

	it("refuses `remote: false`", ({ expect }) => {
		expect(() =>
			buildFederatedCredentialOptions({ ...credential, remote: false })
		).toThrow("Federated Credential bindings do not support local development");
	});
});
