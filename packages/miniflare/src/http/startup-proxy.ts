import http from "node:http";
import { isDeepStrictEqual } from "node:util";
import { Agent } from "undici";
import type { Dispatcher } from "undici";

let defaultAgent: Agent | undefined;

/**
 * Recover Node's proxy settings when Undici supplies its own direct default.
 * Node configures its HTTP agent independently of Undici and normalises both
 * startup opt-ins there. Undici cannot identify whether a plain Agent was
 * explicitly installed, so only substitute an unconfigured Agent. If Undici
 * changes its internals, prefer the existing dispatcher.
 */
export function getStartupProxyOptions(dispatcher: Dispatcher) {
	const agent: http.Agent & { options?: { proxyEnv?: NodeJS.ProcessEnv } } =
		http.globalAgent;
	const env = agent.options?.proxyEnv;
	const httpProxy = env?.http_proxy ?? env?.HTTP_PROXY ?? "";
	const httpsProxy = env?.https_proxy ?? env?.HTTPS_PROXY ?? "";
	if (
		!(httpProxy || httpsProxy) ||
		!(dispatcher instanceof Agent) ||
		Object.getPrototypeOf(dispatcher) !== Agent.prototype ||
		dispatcher.closed ||
		dispatcher.destroyed ||
		dispatcher.dispatch !== Agent.prototype.dispatch ||
		dispatcher.eventNames().length > 0
	) {
		return;
	}

	defaultAgent ??= new Agent();
	const symbols = Object.getOwnPropertySymbols(defaultAgent);
	const options = symbols.find((symbol) => symbol.description === "options");
	const factory = symbols.find((symbol) => symbol.description === "factory");
	if (
		options === undefined ||
		factory === undefined ||
		!Object.hasOwn(dispatcher, options) ||
		!Object.hasOwn(dispatcher, factory) ||
		Reflect.get(dispatcher, factory) !== Reflect.get(defaultAgent, factory) ||
		!isDeepStrictEqual(
			Reflect.get(dispatcher, options),
			Reflect.get(defaultAgent, options)
		)
	) {
		return;
	}

	return {
		httpProxy,
		httpsProxy,
		noProxy: env?.no_proxy ?? env?.NO_PROXY ?? "",
	};
}
