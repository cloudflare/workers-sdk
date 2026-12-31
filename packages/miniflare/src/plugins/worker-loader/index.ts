import { getEnvBindingsOfType } from "../shared";
import type { Worker_Binding } from "../../runtime";
import type { Plugin } from "../shared";

export const WORKER_LOADER_PLUGIN_NAME = "worker-loader";

export const WORKER_LOADER_PLUGIN: Plugin = {
	getBindings(options) {
		const memoryMb = options.dev?.unsafeLoaderMemoryMb;
		return getEnvBindingsOfType(
			options.config,
			"worker-loader"
		).map<Worker_Binding>(([name]) => ({
			name,
			// Leave `limits` out entirely when unset: workerd only applies
			// `WORKERD_ISOLATE_MEMORY_MB` to loaders without a `limits` block.
			workerLoader: {
				limits: memoryMb === undefined ? undefined : { memoryMb },
			},
		}));
	},
	getNodeBindings() {
		return {};
	},
	async getServices() {
		return [];
	},
};
