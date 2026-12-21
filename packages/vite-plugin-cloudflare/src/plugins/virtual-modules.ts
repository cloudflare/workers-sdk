import assert from "node:assert";
import { getInitialWorkerNameToExportTypesMap } from "../export-types";
import { assertHasNodeJsCompat } from "../nodejs-compat";
import {
	VIRTUAL_EXPORT_TYPES,
	VIRTUAL_WORKER_ENTRY,
	virtualPrefix,
} from "../shared";
import { createPlugin } from "../utils";

export const VIRTUAL_USER_ENTRY = `${virtualPrefix}user-entry`;
export const VIRTUAL_CLIENT_FALLBACK_ENTRY = `${virtualPrefix}client-fallback-entry`;
export const VIRTUAL_NODEJS_GLOBAL_INJECT_PREFIX = `${virtualPrefix}nodejs-global-inject/`;

const virtualCloudflareResolveRE = /^virtual:cloudflare\//;
// eslint-disable-next-line no-control-regex -- Vite virtual module convention uses \0 prefix
const virtualCloudflareLoadRE = /^\0virtual:cloudflare\//;

/**
 * Plugin to provide virtual modules
 */
export const virtualModulesPlugin = createPlugin("virtual-modules", (ctx) => {
	return {
		applyToEnvironment(environment) {
			return (
				!ctx.isChildEnvironment(environment.name) &&
				ctx.getWorkerConfig(environment.name) !== undefined
			);
		},
		resolveId: {
			filter: { id: virtualCloudflareResolveRE },
			async handler(source) {
				// Fallback for when filter is not applied
				// TODO: remove when we drop support for Vite 6
				if (!virtualCloudflareResolveRE.test(source)) {
					return;
				}

				if (source === VIRTUAL_USER_ENTRY) {
					const workerConfig = ctx.getWorkerConfig(this.environment.name);
					assert(workerConfig, "Expected `workerConfig` to be defined");
					const main = await this.resolve(workerConfig.main);

					if (!main) {
						throw new Error(
							`Failed to resolve main entry file "${workerConfig.main}" for environment "${this.environment.name}"`
						);
					}

					return main;
				}

				return `\0${source}`;
			},
		},
		load: {
			filter: { id: virtualCloudflareLoadRE },
			handler(id) {
				if (id === `\0${VIRTUAL_WORKER_ENTRY}`) {
					const nodeJsCompat = ctx.getNodeJsCompat(this.environment.name);

					return `
${nodeJsCompat ? nodeJsCompat.injectGlobalCode() : ""}
import { getExportTypes } from "${VIRTUAL_EXPORT_TYPES}";
import * as mod from "${VIRTUAL_USER_ENTRY}";
export * from "${VIRTUAL_USER_ENTRY}";
export default mod.default ?? {};
if (import.meta.hot) {
	import.meta.hot.accept((module) => {
		const exportTypes = getExportTypes(module);
		import.meta.hot.send("vite-plugin-cloudflare:worker-export-types", exportTypes);
	});
}
					`;
				}

				if (id === `\0${VIRTUAL_EXPORT_TYPES}`) {
					const config = ctx.resolvedPluginConfig;
					const worker = ctx.getWorkerConfig(this.environment.name);
					return `
import {
	WorkerEntrypoint,
	DurableObject,
	WorkflowEntrypoint,
} from "cloudflare:workers";

const baseClasses = new Map([
	["WorkerEntrypoint", WorkerEntrypoint],
	["DurableObject", DurableObject],
	["WorkflowEntrypoint", WorkflowEntrypoint],
]);
const configured = ${JSON.stringify(config.type === "workers" && worker ? getInitialWorkerNameToExportTypesMap(config).get(worker.name) : undefined)};

export function getExportTypes(module) {
	const exportTypes = {};

	for (const [key, value] of Object.entries(module)) {
		if (key === "default") {
			continue;
		}

		let exportType;

		if (typeof value === "function") {
			for (const [type, baseClass] of baseClasses) {
				if (baseClass.prototype.isPrototypeOf(value.prototype)) {
					exportType = type;
					break;
				}
			}

			// This deliberately differs from production, where every other exported function is a Durable Object class.
			// Counting a helper function (e.g. TanStack Start's createServerEntry) would restart Miniflare at every startup, because the config doesn't declare it.
			if (!exportType && /^\\s*class\\b/.test(Function.prototype.toString.call(value))) {
				exportType = "DurableObject";
			}

			if (!exportType) {
				for (
					let prototype = value.prototype;
					prototype !== Object.prototype && prototype === Object(prototype);
					prototype = Object.getPrototypeOf(prototype)
				) {
					const names = Object.getOwnPropertyNames(prototype);
					if (names.some((name) => name !== "constructor")) {
						exportType = "DurableObject";
						break;
					}
				}
			}
		} else if (typeof value === "object" && value !== null) {
			exportType = "WorkerEntrypoint";
		}

		exportTypes[key] = exportType ?? (configured?.[key] === "DurableObject" ? "DurableObject" : undefined);
	}

	return exportTypes;
}
					`;
				}

				if (id.startsWith(`\0${VIRTUAL_NODEJS_GLOBAL_INJECT_PREFIX}`)) {
					const nodeJsCompat = ctx.getNodeJsCompat(this.environment.name);
					assertHasNodeJsCompat(nodeJsCompat);

					return nodeJsCompat.getGlobalVirtualModule(id.slice(1));
				}
			},
		},
	};
});

const virtualClientFallbackResolveRE =
	/^virtual:cloudflare\/client-fallback-entry$/;
/* eslint-disable no-control-regex -- Vite virtual module convention uses \0 prefix */
const virtualClientFallbackLoadRE =
	/^\0virtual:cloudflare\/client-fallback-entry$/;
/* eslint-enable no-control-regex */

/**
 * Plugin to provide a virtual fallback entry file for the `client` environment.
 * This is used as the entry file for the client build when only the `public` directory is present.
 */
export const virtualClientFallbackPlugin = createPlugin(
	"virtual-client-fallback",
	() => {
		return {
			applyToEnvironment(environment) {
				return environment.name === "client";
			},
			resolveId: {
				filter: { id: virtualClientFallbackResolveRE },
				handler(source) {
					// Fallback for when filter is not applied
					// TODO: remove when we drop support for Vite 6
					if (!virtualClientFallbackResolveRE.test(source)) {
						return;
					}

					return `\0${VIRTUAL_CLIENT_FALLBACK_ENTRY}`;
				},
			},
			load: {
				filter: { id: virtualClientFallbackLoadRE },
				handler(id) {
					// Fallback for when filter is not applied
					// TODO: remove when we drop support for Vite 6
					if (!virtualClientFallbackLoadRE.test(id)) {
						return;
					}

					return "";
				},
			},
		};
	}
);
