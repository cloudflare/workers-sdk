import BROWSER_RENDERING_WORKER from "worker:browser-rendering/binding";
import {
	buildRemoteProxyProps,
	getEnvBindingsOfType,
	getRemoteProxyConnectionString,
	getUserBindingServiceName,
	ProxyNodeBinding,
	remoteProxyClientWorker,
	SERVICE_INTERNAL_EPHEMERAL_DO_STORAGE,
	WORKER_BINDING_SERVICE_LOOPBACK,
} from "../shared";
import type { Service } from "../../runtime";
import type { Plugin } from "../shared";

export const BROWSER_RENDERING_PLUGIN_NAME = "browser-rendering";
const BROWSER_RENDERING_REMOTE_SERVICE_NAME = `${BROWSER_RENDERING_PLUGIN_NAME}:remote`;

export const BROWSER_RENDERING_PLUGIN: Plugin = {
	bindingTypeDescription: "Browser Rendering",
	async getBindings(options) {
		return getEnvBindingsOfType(options.config, "browser").map(
			([name, binding]) => {
				const remoteProxyConnectionString = getRemoteProxyConnectionString(
					binding,
					options.dev
				);
				return {
					name,
					service: remoteProxyConnectionString
						? {
								name: BROWSER_RENDERING_REMOTE_SERVICE_NAME,
								props: buildRemoteProxyProps(remoteProxyConnectionString, name),
							}
						: {
								name: getUserBindingServiceName(
									BROWSER_RENDERING_PLUGIN_NAME,
									"service"
								),
							},
				};
			}
		);
	},
	getNodeBindings(options) {
		return Object.fromEntries(
			getEnvBindingsOfType(options.config, "browser").map(([name]) => [
				name,
				new ProxyNodeBinding(),
			])
		);
	},
	async getServices({ options }) {
		const services: Service[] = [];

		for (const [, binding] of getEnvBindingsOfType(options.config, "browser")) {
			const remoteProxyConnectionString = getRemoteProxyConnectionString(
				binding,
				options.dev
			);

			if (remoteProxyConnectionString) {
				services.push({
					name: BROWSER_RENDERING_REMOTE_SERVICE_NAME,
					worker: remoteProxyClientWorker(),
				});
				continue;
			}

			services.push({
				name: getUserBindingServiceName(
					BROWSER_RENDERING_PLUGIN_NAME,
					"service"
				),
				worker: {
					compatibilityDate: "2025-05-01",
					compatibilityFlags: ["nodejs_compat"],
					modules: [
						{
							name: "index.worker.js",
							esModule: BROWSER_RENDERING_WORKER(),
						},
					],
					bindings: [
						WORKER_BINDING_SERVICE_LOOPBACK,
						{
							name: "BrowserSession",
							durableObjectNamespace: {
								className: "BrowserSession",
							},
						},
					],
					durableObjectNamespaces: [
						{
							className: "BrowserSession",
							uniqueKey: "miniflare-BrowserSession",
						},
					],
					durableObjectStorage: {
						localDisk: SERVICE_INTERNAL_EPHEMERAL_DO_STORAGE,
					},
				},
			});
		}

		return services;
	},
};
