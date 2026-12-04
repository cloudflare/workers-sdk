/**
 * Shared state between test servers and the Vitest plugin's setup file.
 *
 * Vitest loads the setup file and the test file's imports through separate
 * module graphs, so they can get separate copies of this module. The state is
 * kept on `globalThis`, under a `Symbol.for()` key, so both find the same one.
 */
import type { GetUsageOptions, TestServerUsage } from "./test-server";

/** A started test server, as the Vitest plugin sees it. */
export interface TrackedServer {
	/** True while the server runs with usage tracking on. */
	isTracking(): boolean;
	clearUsage(): Promise<void>;
	getUsage(options?: GetUsageOptions): Promise<TestServerUsage>;
}

interface UsageTracking {
	/**
	 * Set by the `trackUsage()` Vitest plugin, which records the usage of
	 * every test: servers track usage unless they opt out.
	 */
	recording: boolean;
	/** How long to wait for usage to settle, as the plugin was configured. */
	settle: GetUsageOptions;
	/** Listening servers that track usage. */
	servers: Set<TrackedServer>;
	/**
	 * Usage of servers that stopped tracking during the current test, by
	 * closing or by an update, and are no longer in `servers`, until the
	 * plugin records the test's usage.
	 */
	handedOver: TestServerUsage[];
}

const KEY = Symbol.for("@cloudflare/test-server/usage-tracking");

export function usageTracking(): UsageTracking {
	const scope = globalThis as { [KEY]?: UsageTracking };
	scope[KEY] ??= {
		recording: false,
		settle: {},
		servers: new Set(),
		handedOver: [],
	};
	return scope[KEY];
}
