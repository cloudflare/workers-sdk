interface UnsafeEval {
	eval(code: string, name?: string): unknown;
	newFunction(
		script: string,
		name?: string,
		...args: string[]
	): (...args: unknown[]) => unknown;
	newAsyncFunction(
		script: string,
		name?: string,
		...args: string[]
	): (...args: unknown[]) => unknown;
}

// eslint-disable-next-line no-var -- TypeScript ambient globals must use `var` declarations.
declare var __vitest_browser_runner__: {
	commands: {
		triggerCommand(command: string, args: unknown[]): Promise<string>;
	};
};

namespace Cloudflare {
	interface Env extends Record<string, unknown> {
		__VITEST_POOL_WORKERS_LOADER: WorkerLoader;
		__VITEST_POOL_WORKERS_RUNNER_OBJECT: DurableObjectNamespace<
			import("./index").__VITEST_POOL_WORKERS_RUNNER_DURABLE_OBJECT__
		>;
		__VITEST_POOL_WORKERS_LOOPBACK_SERVICE: Fetcher;
		__VITEST_POOL_WORKERS_UNSAFE_EVAL: UnsafeEval;
		__VITEST_POOL_WORKERS_VITEST_MAJOR_VERSION: string;
	}
	interface GlobalProps {
		mainModule: typeof import("./index");
		durableNamespaces: "__VITEST_POOL_WORKERS_RUNNER_DURABLE_OBJECT__";
	}
}

interface DurableObjectDesignator {
	className: string;
	scriptName?: string;
	unsafeUniqueKey?: string;
}

interface SerializedOptions {
	// Defined in `src/pool/index.ts`
	main?: string;
	durableObjectBindingDesignators?: Map<
		string /* bound name */,
		DurableObjectDesignator
	>;
	selfName?: string;
}

declare module "__VITEST_POOL_WORKERS_USER_OBJECT" {}
declare module "__VITEST_POOL_WORKERS_DEFINES" {
	const defines: Record<string, unknown>;
	export default defines;
}

declare module "node:vm" {
	export function _setUnsafeEval(newUnsafeEval: UnsafeEval): void;
}

declare module "cloudflare:mock-agent" {
	import { MockAgent } from "undici";
	import type { Dispatcher } from "undici";

	export { MockAgent };
	export function setDispatcher(
		callback: (
			opts: Dispatcher.DispatchOptions,
			handler: Dispatcher.DispatchHandlers
		) => void
	): void;
	export function isMockActive(agent: MockAgent): boolean;
	export function resetMockAgent(agent: MockAgent): void;
}

declare module "workerd:unsafe" {
	export interface DurableObjectEvictionOptions {
		webSockets?: "close" | "hibernate";
	}

	function abortAllDurableObjects(): Promise<void>;
	function deleteAllDurableObjects(): Promise<void>;
	function evict(
		stub: DurableObjectStub,
		options?: DurableObjectEvictionOptions
	): Promise<void>;
	function evictAllDurableObjects(
		options?: DurableObjectEvictionOptions
	): Promise<void>;

	export default {
		abortAllDurableObjects,
		deleteAllDurableObjects,
		evict,
		evictAllDurableObjects,
	};
}
