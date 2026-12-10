/* eslint-disable */

declare namespace Cloudflare {
	interface Env {
		ENGINE: DurableObjectNamespace<import("../src/index").Engine>;
		/** The Node.js `process.platform` of the machine running Vitest. */
		HOST_PLATFORM: string;
		USER_WORKFLOW: import("cloudflare:workers").WorkflowEntrypoint;
	}
}

declare module "workerd:unsafe" {
	const unsafe: {
		abortAllDurableObjects(): Promise<void>;
	};
	export default unsafe;
}
