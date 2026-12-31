import path from "node:path";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { beforeAll, test, vi } from "vitest";
import { singleModuleManifest, useDispose } from "../../test-shared";
import type { RemoteProxyConnectionString } from "miniflare";

// Regression test for https://github.com/cloudflare/workers-sdk/issues/15644:
// nested RPC namespaces (e.g. `env.AI_SEARCH.items.list()`) must work through
// remote bindings, not just top-level methods.
const PROXY_SERVER_WORKER_PATH = path.resolve(
	__dirname,
	"../../../../remote-bindings/templates/remoteBindings/ProxyServerWorker.ts"
);
const COMPAT_DATE = "2025-01-01";

let proxyServerBundle: string;
beforeAll(async () => {
	const result = await build({
		entryPoints: [PROXY_SERVER_WORKER_PATH],
		bundle: true,
		format: "esm",
		target: "esnext",
		platform: "browser",
		conditions: ["workerd", "worker", "browser"],
		external: ["cloudflare:*"],
		write: false,
	});
	proxyServerBundle = result.outputFiles[0].text;
});

// Stands in for the real AI Search binding: top-level methods plus getters
// returning RPC targets.
const AI_SEARCH_SCRIPT = /* javascript */ `
	import { RpcTarget, WorkerEntrypoint } from "cloudflare:workers";
	class Items extends RpcTarget {
		constructor(prefix) { super(); this.prefix = prefix; }
		get label() { return this.prefix; }
		get name() { return "items"; }
		list() { return [this.prefix + "item-1"]; }
	}
	class Jobs extends RpcTarget {
		create() { return { id: "job-1" }; }
	}
	class Instance extends RpcTarget {
		constructor(id) { super(); this.id = id; }
		get items() { return new Items(this.id + ":"); }
	}
	export default class extends WorkerEntrypoint {
		stats() { return { ok: true }; }
		getConfig() {
			return {
				catch: "recover",
				finally: "finish",
				options: { apply: false, bind: 0, call: "batch", catch: "backoff", finally: "cleanup" },
			};
		}
		get failing() { throw new Error("cannot read"); }
		get items() { return new Items(""); }
		get jobs() { return new Jobs(); }
		get(id) { return new Instance(id); }
	}
`;

const USER_SCRIPT = /* javascript */ `
	export default {
		async fetch(request, env) {
			return Response.json({
				stats: await env.AI_SEARCH.stats(),
				items: await env.AI_SEARCH.items.list(),
				job: await env.AI_SEARCH.jobs.create(),
				nested: await env.AI_SEARCH.get("abc").items.list(),
			});
		},
	};
`;

test("remote AI Search bindings support nested RPC namespaces", async ({
	expect,
}) => {
	const edge = new Miniflare({
		workers: [
			{
				config: {
					name: "proxy-server",
					compatibilityDate: COMPAT_DATE,
					manifest: {
						mainModule: "ProxyServerWorker.js",
						modules: {
							"ProxyServerWorker.js": {
								type: "esm",
								contents: proxyServerBundle,
							},
						},
					},
					env: { AI_SEARCH: { type: "worker", worker: "ai-search" } },
				},
			},
			{
				config: {
					name: "ai-search",
					compatibilityDate: COMPAT_DATE,
					manifest: singleModuleManifest(AI_SEARCH_SCRIPT),
				},
			},
		],
	});
	useDispose(edge);
	const edgeUrl = await edge.ready;

	const local = new Miniflare({
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: COMPAT_DATE,
					manifest: singleModuleManifest(USER_SCRIPT),
					env: {
						AI_SEARCH: {
							type: "ai-search",
							name: "my-instance",
							dev: { remote: true },
						},
					},
				},
				dev: {
					remoteProxyConnectionString:
						edgeUrl as unknown as RemoteProxyConnectionString,
				},
			},
		],
	});
	useDispose(local);

	const response = await local.dispatchFetch("http://localhost/");
	expect(await response.json()).toEqual({
		stats: { ok: true },
		items: ["item-1"],
		job: { id: "job-1" },
		nested: ["abc:item-1"],
	});

	// getPlatformProxy path: bindings accessed from Node.js
	const env = await local.getBindings<Record<string, any>>();
	expect(await env.AI_SEARCH.stats()).toEqual({ ok: true });
	expect(await env.AI_SEARCH.items.list()).toEqual(["item-1"]);
	expect(await env.AI_SEARCH.jobs.create()).toEqual({ id: "job-1" });
	expect(JSON.stringify({ stats: env.AI_SEARCH.stats })).toBe("{}");
	expect(await env.AI_SEARCH.get("abc").items.list()).toEqual(["abc:item-1"]);
	expect(await env.AI_SEARCH.get("abc").items.label).toBe("abc:");
	expect(await env.AI_SEARCH.get("abc").items.label.length).toBe(4);
	expect(await env.AI_SEARCH.get("abc").items.list().length).toBe(1);
	expect(await env.AI_SEARCH.get("abc").items.name).toBe("items");
	const config = env.AI_SEARCH.getConfig();
	expect(await config.options.apply).toBe(false);
	expect(await config.options.bind).toBe(0);
	expect(await config.options.call).toBe("batch");
	expect(await config.options.catch).toBe("backoff");
	expect(await config.options.finally).toBe("cleanup");
	expect(await config.catch).toBe("recover");
	expect(await config.finally).toBe("finish");
	const onConfigSettled = vi.fn();
	expect(await config.finally(onConfigSettled)).toEqual(await config);
	expect(onConfigSettled).toHaveBeenCalledOnce();
	const boundGet = env.AI_SEARCH.get.bind(env.AI_SEARCH, "def");
	expect(await boundGet().items.label).toBe("def:");
	expect(await env.AI_SEARCH.stats.call(env.AI_SEARCH)).toEqual({ ok: true });
	expect(await env.AI_SEARCH.stats.apply(env.AI_SEARCH, [])).toEqual({
		ok: true,
	});
	const onSettled = vi.fn();
	expect(await env.AI_SEARCH.items.label.finally(onSettled)).toBe("");
	expect(onSettled).toHaveBeenCalledOnce();
	expect(
		await env.AI_SEARCH.failing.catch((error: Error) => error.message)
	).toContain("cannot read");
	const items = await env.AI_SEARCH.get("abc").items;
	expect(await items.list()).toEqual(["abc:item-1"]);
});
