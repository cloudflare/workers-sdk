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
				worker: override ? { optimizeDeps } : { resolve: { mainFields } },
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
});

test("appends main to the Worker's resolve order for the optimizer when it is missing", async ({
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
					viteEnvironment: { name: "worker" },
				}),
			],
			environments: {
				worker: { resolve: { mainFields: ["browser", "module"] } },
			},
		},
		"serve"
	);

	expect(config.environments.worker?.optimizeDeps).toHaveProperty(
		isRolldown
			? "rolldownOptions.resolve.mainFields"
			: "esbuildOptions.mainFields",
		["browser", "module", "main"]
	);
});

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
	workerConfig: Partial<ResolvedWorkerConfig> = {}
) {
	const options = createCloudflareEnvironmentOptions({
		workerConfig: {
			main: "./src/index.ts",
			...workerConfig,
		} as ResolvedWorkerConfig,
		userConfig,
		mode: "production",
		environmentName: "worker",
		isEntryWorker: true,
		isParentEnvironment: true,
		hasNodeJsCompat: false,
	});

	return options.build?.sourcemap;
}

test.for([
	{ label: "by default", userConfig: {}, workerConfig: {}, expected: false },
	{
		label: "by default when observability is enabled",
		userConfig: {},
		workerConfig: { observability: { enabled: true } },
		expected: true,
	},
	{
		label: "by default when only logs are enabled",
		userConfig: {},
		workerConfig: { observability: { logs: { enabled: true } } },
		expected: true,
	},
	{
		label: "by default when observability is disabled",
		userConfig: {},
		workerConfig: { observability: { enabled: false } },
		expected: false,
	},
	{
		label: "preferring `upload_source_maps` over observability",
		userConfig: {},
		workerConfig: {
			upload_source_maps: false,
			observability: { enabled: true },
		},
		expected: false,
	},
	{
		label: "from the environment's `build.sourcemap`",
		userConfig: { environments: { worker: { build: { sourcemap: false } } } },
		workerConfig: {},
		expected: false,
	},
	{
		label: "from the top-level `build.sourcemap`",
		userConfig: { build: { sourcemap: "hidden" as const } },
		workerConfig: {},
		expected: "hidden",
	},
	{
		label: "from `upload_source_maps`",
		userConfig: {},
		workerConfig: { upload_source_maps: false },
		expected: false,
	},
	{
		label: "preferring `build.sourcemap` over `upload_source_maps`",
		userConfig: { build: { sourcemap: true } },
		workerConfig: { upload_source_maps: false },
		expected: true,
	},
])(
	"resolves the Worker environment's `build.sourcemap` $label",
	({ userConfig, workerConfig, expected }, { expect }) => {
		expect(getWorkerSourcemap(userConfig, workerConfig)).toBe(expected);
	}
);

function getWorkerCssTarget(userConfig: UserConfig) {
	const options = createCloudflareEnvironmentOptions({
		workerConfig: {
			main: "./src/index.ts",
		} as ResolvedWorkerConfig,
		userConfig,
		mode: "production",
		environmentName: "worker",
		isEntryWorker: true,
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
			main: "./src/index.ts",
		} as ResolvedWorkerConfig,
		userConfig: {
			environments: {
				child: { optimizeDeps: { exclude: ["excluded-dep"] } },
			},
		},
		mode: "development",
		environmentName: "child",
		isEntryWorker: false,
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
