import http from "node:http";
import { createRequire } from "node:module";
import type { Dispatcher } from "undici";

const startupProxy = preserveStartupProxy();

/**
 * Node 22 installs its startup proxy in the legacy slot. Undo the overwrite
 * when Miniflare first loads Undici 8, without changing Undici 8's own global.
 * If Undici was already loaded, its default and a caller's plain Agent are
 * indistinguishable, so leave both dispatcher slots alone.
 */
function preserveStartupProxy() {
	const legacyKey = Symbol.for("undici.globalDispatcher.1");
	const globalKey = Symbol.for("undici.globalDispatcher.2");
	const legacy = Object.getOwnPropertyDescriptor(globalThis, legacyKey);
	const legacyDispatcher: unknown = legacy?.value;
	if (
		Object.hasOwn(globalThis, globalKey) ||
		!legacy ||
		legacyDispatcher?.constructor.name !== "EnvHttpProxyAgent"
	) {
		return;
	}

	const agent: http.Agent & { options?: { proxyEnv?: NodeJS.ProcessEnv } } =
		http.globalAgent;
	const env = agent.options?.proxyEnv;
	const httpProxy = env?.http_proxy ?? env?.HTTP_PROXY ?? "";
	const httpsProxy = env?.https_proxy ?? env?.HTTPS_PROXY ?? "";
	if (!(httpProxy || httpsProxy)) {
		return;
	}

	const require = createRequire(__filename);
	try {
		const { getGlobalDispatcher } =
			require("undici") as typeof import("undici");
		return {
			dispatcher: getGlobalDispatcher(),
			options: { httpProxy, httpsProxy },
		};
	} finally {
		Object.defineProperty(globalThis, legacyKey, legacy);
	}
}

/** Return proxy options only for the Undici default observed during import. */
export function getStartupProxyOptions(dispatcher: Dispatcher) {
	return startupProxy?.dispatcher === dispatcher
		? startupProxy.options
		: undefined;
}
