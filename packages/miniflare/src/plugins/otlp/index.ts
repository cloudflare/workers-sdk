import {
	buildRemoteProxyProps,
	getEnvBindingsOfType,
	getRemoteProxyConnectionString,
	ProxyNodeBinding,
	remoteProxyClientWorker,
} from "../shared";
import type { Plugin } from "../shared";

export const OTLP_PLUGIN_NAME = "otlp";
const OTLP_REMOTE_SERVICE_NAME = `${OTLP_PLUGIN_NAME}:remote`;

export const OTLP_PLUGIN: Plugin = {
	bindingTypeDescription: "OTLP",
	async getBindings(options) {
		return getEnvBindingsOfType(options.config, "otlp").map(
			([name, binding]) => ({
				name,
				service: {
					name: OTLP_REMOTE_SERVICE_NAME,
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
			getEnvBindingsOfType(options.config, "otlp").map(([name]) => [
				name,
				new ProxyNodeBinding(),
			])
		);
	},
	async getServices({ options }) {
		if (getEnvBindingsOfType(options.config, "otlp").length === 0) {
			return [];
		}

		return [
			{
				name: OTLP_REMOTE_SERVICE_NAME,
				worker: remoteProxyClientWorker(),
			},
		];
	},
};
