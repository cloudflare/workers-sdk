import { describe, it } from "vitest";
import { buildMiniflareBindingOptions } from "../../dev/miniflare";
import { mockConsoleMethods } from "../helpers/mock-console";
import type { Binding } from "@cloudflare/workers-utils";
import type { RemoteProxyConnectionString } from "miniflare";

const remoteProxyConnectionString = new URL(
	"http://localhost:52222/"
) as RemoteProxyConnectionString;

function buildOidcTokenOptions(
	binding: Extract<Binding, { type: "oidc_token" }>,
	connectionString?: RemoteProxyConnectionString
) {
	const { bindingOptions } = buildMiniflareBindingOptions(
		{
			name: "test-worker",
			complianceRegion: undefined,
			bindings: { TOKEN: binding },
			queueConsumers: undefined,
			migrations: undefined,
			exports: undefined,
			tails: [],
			streamingTails: [],
			enableContainers: false,
		},
		connectionString
	);
	return bindingOptions.oidcTokens;
}

// There's no local signer. With `remote: true`, the binding is proxied to a remote dev session of
// the deployed Worker, which signs real tokens with the subject worker:<script tag>:dev.
describe("oidc_token bindings in local dev", () => {
	const std = mockConsoleMethods();

	it("proxies a remote binding to the remote session", ({ expect }) => {
		expect(
			buildOidcTokenOptions(
				{
					type: "oidc_token",
					audience: "sts.amazonaws.com",
					alg: "RS256",
					remote: true,
				},
				remoteProxyConnectionString
			)
		).toEqual({
			TOKEN: {
				audience: "sts.amazonaws.com",
				alg: "RS256",
				remoteProxyConnectionString,
			},
		});
		expect(std.warn).toBe("");
	});

	it("warns, and has no remote session, without `remote: true`", ({
		expect,
	}) => {
		expect(
			buildOidcTokenOptions(
				{ type: "oidc_token", audience: "sts.amazonaws.com" },
				remoteProxyConnectionString
			)
		).toEqual({
			TOKEN: {
				audience: "sts.amazonaws.com",
				alg: undefined,
				remoteProxyConnectionString: undefined,
			},
		});
		expect(std.warn).toContain(
			"OIDC Token bindings do not support local development"
		);
	});

	it("refuses `remote: false`", ({ expect }) => {
		expect(() =>
			buildOidcTokenOptions({
				type: "oidc_token",
				audience: "sts.amazonaws.com",
				remote: false,
			})
		).toThrow("OIDC Token bindings do not support local development");
	});
});
