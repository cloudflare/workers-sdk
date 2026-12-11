import { OIDC_TOKEN_PLUGIN, ProxyNodeBinding } from "miniflare";
import { describe, test } from "vitest";

function workerOptions(bindings = true) {
	return {
		config: {
			env: bindings
				? {
						TOKEN: {
							type: "oidc-token",
							audience: "sts.amazonaws.com",
							dev: { remote: true },
						},
					}
				: {},
		},
	} as unknown as Parameters<typeof OIDC_TOKEN_PLUGIN.getBindings>[0];
}

// There's no local signer: every OIDC token binding goes to the remote proxy.
describe("OIDC token plugin", () => {
	test("creates a service binding to the remote proxy", async ({ expect }) => {
		const bindings = await OIDC_TOKEN_PLUGIN.getBindings(
			workerOptions(),
			{} as Parameters<typeof OIDC_TOKEN_PLUGIN.getBindings>[1],
			0
		);

		expect(bindings).toEqual([
			expect.objectContaining({
				name: "TOKEN",
				service: expect.objectContaining({ name: "oidc-token:remote" }),
			}),
		]);
	});

	test("creates Node proxy bindings", async ({ expect }) => {
		const bindings = await OIDC_TOKEN_PLUGIN.getNodeBindings(
			workerOptions(),
			{} as Parameters<typeof OIDC_TOKEN_PLUGIN.getNodeBindings>[1]
		);

		expect(Object.keys(bindings)).toEqual(["TOKEN"]);
		expect(bindings.TOKEN).toBeInstanceOf(ProxyNodeBinding);
	});

	test("creates the remote service only when configured", async ({
		expect,
	}) => {
		const services = await OIDC_TOKEN_PLUGIN.getServices({
			options: workerOptions(),
		} as Parameters<typeof OIDC_TOKEN_PLUGIN.getServices>[0]);
		const emptyServices = await OIDC_TOKEN_PLUGIN.getServices({
			options: workerOptions(false),
		} as Parameters<typeof OIDC_TOKEN_PLUGIN.getServices>[0]);

		expect(services).toEqual([
			expect.objectContaining({ name: "oidc-token:remote" }),
		]);
		expect(emptyServices).toEqual([]);
	});
});
