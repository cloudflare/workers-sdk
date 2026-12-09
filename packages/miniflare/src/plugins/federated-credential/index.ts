import {
	buildRemoteProxyProps,
	getEnvBindingsOfType,
	getRemoteProxyConnectionString,
	ProxyNodeBinding,
	remoteProxyClientWorker,
} from "../shared";
import type { Plugin } from "../shared";

export const FEDERATED_CREDENTIAL_PLUGIN_NAME = "federated-credential";

const FEDERATED_CREDENTIAL_REMOTE_SERVICE_NAME = "federated-credential:remote";

/**
 * Federated credential bindings exchange the Worker's OIDC token, and there's no local signer:
 * with `remote: true`, `fetch()` (and the AWS binding's `handle()`) is proxied to a remote dev
 * session of the deployed Worker, which gets real credentials for the subject
 * `worker:<script tag>:dev`. Without it, calls fail, as for other remote-only bindings.
 */
export const FEDERATED_CREDENTIAL_PLUGIN: Plugin = {
	bindingTypeDescription: "Federated Credential",
	async getBindings(options) {
		return getEnvBindingsOfType(options.config, "federated-credential").map(
			([name, binding]) => ({
				name,
				service: {
					name: FEDERATED_CREDENTIAL_REMOTE_SERVICE_NAME,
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
			getEnvBindingsOfType(options.config, "federated-credential").map(
				([name]) => [name, new ProxyNodeBinding()]
			)
		);
	},
	async getServices({ options }) {
		if (
			getEnvBindingsOfType(options.config, "federated-credential").length === 0
		) {
			return [];
		}

		return [
			{
				name: FEDERATED_CREDENTIAL_REMOTE_SERVICE_NAME,
				worker: remoteProxyClientWorker(),
			},
		];
	},
};
