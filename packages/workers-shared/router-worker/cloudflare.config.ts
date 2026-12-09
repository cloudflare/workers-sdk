import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => {
	const staging = mode === "staging";
	const fedProd = mode === "fed-prod";
	const grant = staging
		? "workers-router-worker-staging"
		: "workers-router-worker";

	return {
		accountId: fedProd
			? "fca6c231dc1d1780777997c5bce5a5e3"
			: "0f1b8aa119a907021f659042f95ea9ba",
		complianceRegion: fedProd ? "fedramp-high" : undefined,
		worker: {
			name: staging
				? "router-worker-staging"
				: fedProd
					? "router-worker-fed-prod"
					: "router-worker",
			compatibilityDate: "2024-07-31",
			compatibilityFlags: [
				"nodejs_compat",
				"nodejs_compat_v2",
				"enable_ctx_exports",
			],
			entrypoint: "src/worker.ts",
			workersDev: false,
			env: {
				VERSION_METADATA: bindings.versionMetadata(),
				CONFIG: { type: "unsafe:param", param: "routerConfig" },
				EYEBALL_CONFIG: !staging &&
					!fedProd && {
						type: "unsafe:param",
						param: "eyeballRouterConfig",
						optional: true,
					},
				ASSET_WORKER: { type: "unsafe:internal_assets", fetcherApi: "fetcher" },
				USER_WORKER: { type: "unsafe:origin" },
				[grant]: { type: "unsafe:internal_capability_grants" },
			},
			unsafe: {
				metadata: {
					build_options: {
						stable_id: "cloudflare/cf_router_worker",
						networks: fedProd ? ["cf"] : ["cf", "jdc"],
					},
				},
			},
		},
	};
});
