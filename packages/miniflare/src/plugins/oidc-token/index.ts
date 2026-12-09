import {
	buildRemoteProxyProps,
	getEnvBindingsOfType,
	getRemoteProxyConnectionString,
	ProxyNodeBinding,
	remoteProxyClientWorker,
} from "../shared";
import type { Plugin } from "../shared";

export const OIDC_TOKEN_PLUGIN_NAME = "oidc-token";

const OIDC_TOKEN_REMOTE_SERVICE_NAME = "oidc-token:remote";

/**
 * OIDC token bindings have no local signer: with `remote: true`, `getToken()` is proxied to a
 * remote dev session of the deployed Worker, which signs real tokens with the subject
 * `worker:<script tag>:dev`. Without it, calls fail, as for other remote-only bindings.
 */
export const OIDC_TOKEN_PLUGIN: Plugin = {
	bindingTypeDescription: "OIDC Token",
	async getBindings(options) {
		return getEnvBindingsOfType(options.config, "oidc-token").map(
			([name, binding]) => ({
				name,
				service: {
					name: OIDC_TOKEN_REMOTE_SERVICE_NAME,
					props: buildRemoteProxyProps(
						getRemoteProxyConnectionString(binding, options.dev),
						name
					),
				},
			})
		);
	},
	getNodeBindings(options) {
		return Object.fromEntries(
			getEnvBindingsOfType(options.config, "oidc-token").map(([name]) => [
				name,
				new ProxyNodeBinding(),
			])
		);
	},
	async getServices({ options }) {
		if (getEnvBindingsOfType(options.config, "oidc-token").length === 0) {
			return [];
		}

		return [
			{
				name: OIDC_TOKEN_REMOTE_SERVICE_NAME,
				worker: remoteProxyClientWorker(),
			},
		];
	},
};
