import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => {
	const staging = mode === "staging";
	const fedProd = mode === "fed-prod";
	const grant = staging
		? "workers-asset-worker-staging"
		: "workers-asset-worker";

	return {
		accountId: fedProd
			? "fca6c231dc1d1780777997c5bce5a5e3"
			: "0f1b8aa119a907021f659042f95ea9ba",
		complianceRegion: fedProd ? "fedramp-high" : undefined,
		worker: {
			name: staging
				? "asset-worker-staging"
				: fedProd
					? "asset-worker-fed-prod"
					: "asset-worker",
			compatibilityDate: "2024-07-31",
			compatibilityFlags: [
				"nodejs_compat",
				"nodejs_compat_v2",
				"enable_ctx_exports",
				...(staging || fedProd ? ["enable_version_api"] : []),
			],
			entrypoint: "src/worker.ts",
			workersDev: false,
			env: {
				ENVIRONMENT: bindings.text(
					staging ? "staging" : fedProd ? "fed-prod" : "production"
				),
				VERSION_METADATA: bindings.versionMetadata(),
				CONFIG: { type: "unsafe:param", param: "assetConfig" },
				ASSETS_MANIFEST: {
					type: "unsafe:param",
					param: "assetManifest",
					data_ref: true,
				},
				ASSETS_KV_NAMESPACE: { type: "unsafe:internal_assets" },
				[grant]: { type: "unsafe:internal_capability_grants" },
				ACCOUNT_COHORT_QUERIER: {
					type: "unsafe:service",
					service: staging
						? "account-services-staging"
						: "account-services-production",
					entrypoint: "AccountCohortQuerier",
					cross_account_grant: grant,
				},
			},
			unsafe: {
				metadata: {
					build_options: {
						stable_id: "cloudflare/cf_asset_worker",
						networks: fedProd ? ["cf"] : ["cf", "jdc"],
					},
				},
			},
		},
	};
});
