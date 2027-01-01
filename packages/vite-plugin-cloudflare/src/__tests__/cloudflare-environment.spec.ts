import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { CoreHeaders, Miniflare, Response } from "miniflare";
import { esmExternalRequirePlugin, resolveConfig } from "vite";
import { onTestFinished, test, vi } from "vitest";
import {
	CloudflareDevEnvironment,
	createCloudflareEnvironmentOptions,
} from "../cloudflare-environment";
import { nodeBuiltinsRE } from "../nodejs-compat";
import { GET_EXPORT_TYPES_PATH, UNKNOWN_HOST } from "../shared";
import { isRolldown } from "../utils";
import type { ResolvedWorkerConfig } from "../plugin-config";
import type { UserConfig } from "vite";

test.for([
	{
		label: "keeps main in the Worker's resolve order",
		mainFields: ["browser", "module", "main"],
		override: false,
	},
	{
		label: "keeps an empty optimizer override",
		mainFields: [],
		override: true,
	},
	{
		label: "keeps a nonempty optimizer override",
		mainFields: ["main"],
		override: true,
	},
])("$label", async ({ mainFields, override }, { expect }) => {
	const optimizeDeps = isRolldown
		? { rolldownOptions: { resolve: { mainFields } } }
		: { esbuildOptions: { mainFields } };
	const config = await resolveConfig(
		{
			root: fileURLToPath(new URL("./fixtures", import.meta.url)),
			logLevel: "silent",
			plugins: [
				cloudflare({
					inspectorPort: false,
					persistState: false,
					viteEnvironment: { name: "worker" },
				}),
			],
			environments: {
				worker: {
					resolve: {
						mainFields: override ? ["module", "browser"] : mainFields,
					},
					optimizeDeps: override ? optimizeDeps : undefined,
				},
			},
		},
		"serve"
	);

	expect(config.environments.worker?.optimizeDeps).toHaveProperty(
		isRolldown
			? "rolldownOptions.resolve.mainFields"
			: "esbuildOptions.mainFields",
		mainFields
	);
	if (isRolldown) {
		expect(
			config.environments.worker?.optimizeDeps.rolldownOptions?.resolve
				?.aliasFields
		).toEqual(override ? undefined : [["browser"]]);
	} else if (override) {
		expect(config.environments.worker?.optimizeDeps).not.toHaveProperty(
			"esbuildOptions.plugins"
		);
	}
});

test("only enables browser mappings for Workers that opt in, including child environments", async ({
	expect,
}) => {
	const config = await resolveConfig(
		{
			root: fileURLToPath(new URL("./fixtures", import.meta.url)),
			logLevel: "silent",
			plugins: [
				cloudflare({
					inspectorPort: false,
					persistState: false,
					viteEnvironment: { name: "parent", childEnvironments: ["child"] },
				}),
				{
					name: "child-browser-mappings",
					configEnvironment(name) {
						if (name === "child") {
							return { resolve: { mainFields: ["module", "main", "browser"] } };
						}
					},
				},
			],
		},
		"serve"
	);

	const parent = config.environments.parent?.optimizeDeps;
	const child = config.environments.child?.optimizeDeps;
	if (isRolldown) {
		expect(parent?.rolldownOptions?.resolve?.aliasFields).toBeUndefined();
		expect(child?.rolldownOptions?.resolve?.aliasFields).toEqual([["browser"]]);
	} else {
		expect(parent).not.toHaveProperty("esbuildOptions.plugins");
		expect(child).toHaveProperty(
			"esbuildOptions.plugins.0.name",
			"cloudflare:browser-mappings"
		);
	}
});

test
	.runIf(isRolldown)
	.for([{ aliasFields: [] }, { aliasFields: [["custom"]] }])(
	"preserves explicit optimizer aliasFields $aliasFields",
	async ({ aliasFields }, { expect }) => {
		const config = await resolveConfig(
			{
				root: fileURLToPath(new URL("./fixtures", import.meta.url)),
				logLevel: "silent",
				plugins: [cloudflare({ inspectorPort: false, persistState: false })],
				environments: {
					ssr: {
						resolve: { mainFields: ["module", "browser"] },
						optimizeDeps: { rolldownOptions: { resolve: { aliasFields } } },
					},
				},
			},
			"serve"
		);
		expect(
			config.environments.ssr?.optimizeDeps.rolldownOptions?.resolve
				?.aliasFields
		).toEqual(aliasFields);
	}
);

test("surfaces the response body when fetching Worker export types fails", async ({
	expect,
}) => {
	const config = await resolveConfig(
		{
			configFile: false,
			environments: { auxiliary_worker: {} },
			logLevel: "silent",
		},
		"serve"
	);
	const environment = new CloudflareDevEnvironment("auxiliary_worker", config);
	const miniflare = new Miniflare({
		workers: [
			{
				config: {
					name: "test-worker",
					compatibilityDate: "2024-12-30",
					manifest: {
						mainModule: "index.mjs",
						modules: {
							"index.mjs": {
								type: "esm",
								contents: "export default {}",
							},
						},
					},
					env: {},
					exports: {},
				},
			},
		],
	});

	onTestFinished(async () => {
		await miniflare.dispose();
	});

	const dispatchFetch = vi.spyOn(miniflare, "dispatchFetch").mockResolvedValue(
		new Response("Error: Network connection lost.", {
			status: 500,
			statusText: "Internal Server Error",
		})
	);
	const workerConfig = {
		name: "auxiliary-worker",
	} as ResolvedWorkerConfig;

	await expect(
		environment.fetchWorkerExportTypes(miniflare, workerConfig)
	).rejects.toThrow(
		'Failed to fetch export types for Worker "auxiliary-worker" (500 Internal Server Error): Error: Network connection lost.'
	);
	expect(dispatchFetch).toHaveBeenCalledWith(
		new URL(GET_EXPORT_TYPES_PATH, UNKNOWN_HOST),
		{ headers: { [CoreHeaders.ROUTE_OVERRIDE]: "auxiliary-worker" } }
	);
});

function getWorkerSourcemap(
	userConfig: UserConfig,
	observability?: ResolvedWorkerConfig["observability"]
) {
	const options = createCloudflareEnvironmentOptions({
		workerConfig: {
			entrypoint: "./src/index.ts",
			observability,
		} as ResolvedWorkerConfig,
		userConfig,
		mode: "production",
		environmentName: "worker",
		isParentEnvironment: true,
		hasNodeJsCompat: false,
	});

	return options.build?.sourcemap;
}

test.for([
	{ label: "by default", userConfig: {}, expected: false },
	{
		label: "by default when observability is enabled",
		userConfig: {},
		observability: { enabled: true },
		expected: true,
	},
	{
		label: "by default when only logs are enabled",
		userConfig: {},
		observability: { logs: { enabled: true } },
		expected: true,
	},
	{
		label: "by default when observability is disabled",
		userConfig: {},
		observability: { enabled: false },
		expected: false,
	},
	{
		label: "from the environment's `build.sourcemap`",
		userConfig: { environments: { worker: { build: { sourcemap: false } } } },
		observability: { enabled: true },
		expected: false,
	},
	{
		label: "from the top-level `build.sourcemap`",
		userConfig: { build: { sourcemap: "hidden" as const } },
		expected: "hidden",
	},
	{
		label: "prefers the environment's `build.sourcemap` over the top level",
		userConfig: {
			build: { sourcemap: true },
			environments: { worker: { build: { sourcemap: false } } },
		},
		expected: false,
	},
])(
	"resolves the Worker environment's `build.sourcemap` $label",
	({ userConfig, observability, expected }, { expect }) => {
		expect(getWorkerSourcemap(userConfig, observability)).toBe(expected);
	}
);

function getWorkerCssTarget(userConfig: UserConfig) {
	const options = createCloudflareEnvironmentOptions({
		workerConfig: {
			entrypoint: "./src/index.ts",
		} as ResolvedWorkerConfig,
		userConfig,
		mode: "production",
		environmentName: "worker",
		isParentEnvironment: true,
		hasNodeJsCompat: false,
	});

	return options.build?.cssTarget;
}

test.for([
	{ label: "by default", userConfig: {}, expected: "es2024" },
	{
		label: "from the environment's `build.cssTarget`",
		userConfig: {
			environments: { worker: { build: { cssTarget: ["chrome123"] } } },
		},
		expected: undefined,
	},
	{
		label: "from the top-level `build.cssTarget`",
		userConfig: { build: { cssTarget: ["chrome123", "safari17.5"] } },
		expected: undefined,
	},
])(
	"resolves the Worker environment's `build.cssTarget` $label",
	({ userConfig, expected }, { expect }) => {
		expect(getWorkerCssTarget(userConfig)).toBe(expected);
	}
);

test("converts `require` calls to excluded dependencies in child environments", ({
	expect,
}) => {
	const options = createCloudflareEnvironmentOptions({
		workerConfig: {
			entrypoint: "./src/index.ts",
		} as ResolvedWorkerConfig,
		userConfig: {
			environments: {
				child: { optimizeDeps: { exclude: ["excluded-dep"] } },
			},
		},
		mode: "development",
		environmentName: "child",
		isParentEnvironment: false,
		hasNodeJsCompat: false,
	});

	expect(options.optimizeDeps?.rolldownOptions?.plugins).toEqual([
		esmExternalRequirePlugin({
			external: [nodeBuiltinsRE, "excluded-dep"],
			skipDuplicateCheck: true,
		}),
	]);
});
