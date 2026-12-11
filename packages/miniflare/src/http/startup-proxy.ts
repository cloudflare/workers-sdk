import http from "node:http";
import { createRequire } from "node:module";
import type { Dispatcher } from "undici";

const startup = getStartupDispatcher();

/**
 * Preserve Node 22's legacy startup proxy if Miniflare loads Undici first.
 * If Undici was already loaded, leave both dispatcher slots alone.
 */
function getStartupDispatcher() {
	const legacyKey = Symbol.for("undici.globalDispatcher.1");
	const globalKey = Symbol.for("undici.globalDispatcher.2");
	const legacy = Object.getOwnPropertyDescriptor(globalThis, legacyKey);
	const legacyDispatcher: unknown = legacy?.value;
	if (Object.hasOwn(globalThis, globalKey)) {
		return;
	}

	const agent: http.Agent & { options?: { proxyEnv?: NodeJS.ProcessEnv } } =
		http.globalAgent;
	const startupProxy =
		legacyDispatcher?.constructor.name === "EnvHttpProxyAgent"
			? legacy
			: undefined;
	const env = startupProxy ? (agent.options?.proxyEnv ?? process.env) : {};
	const httpProxy = env.http_proxy ?? env.HTTP_PROXY ?? "";
	const httpsProxy = env.https_proxy ?? env.HTTPS_PROXY ?? "";

	const require = createRequire(__filename);
	try {
		const { getGlobalDispatcher } =
			require("undici") as typeof import("undici");
		return {
			dispatcher: getGlobalDispatcher(),
			proxyOptions:
				startupProxy && (httpProxy || httpsProxy)
					? { httpProxy, httpsProxy }
					: undefined,
		};
	} finally {
		if (startupProxy) {
			Object.defineProperty(globalThis, legacyKey, startupProxy);
		}
	}
}

/** Return proxy options only for the Undici default observed during import. */
export function getStartupProxyOptions(dispatcher: Dispatcher) {
	return startup?.dispatcher === dispatcher ? startup.proxyOptions : undefined;
}
