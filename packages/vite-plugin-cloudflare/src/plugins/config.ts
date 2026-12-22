import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { normalizePath } from "vite";
import { hasAssetsConfigChanged } from "../asset-config";
import { buildApp, removeAssetsField } from "../build";
import {
	applyWorkerEsbuildSupported,
	cloudflareBuiltInModules,
	createCloudflareEnvironmentOptions,
} from "../cloudflare-environment";
import { assertIsNotPreview } from "../context";
import { writeDeployConfig } from "../deploy-config";
import { hasLocalDevVarsFileChanged } from "../dev-vars";
import { resolveDevOnly } from "../plugin-config";
import {
	createPlugin,
	debuglog,
	getOutputDirectory,
	isRolldown,
} from "../utils";
import { validateWorkerEnvironmentOptions } from "../vite-config";
import { getWarningForWorkersConfigs } from "../workers-configs";
import { getServerWatchConfig } from "./wrangler-watch-ignore";
import type { PluginContext } from "../context";
import type { EnvironmentOptions, UserConfig } from "vite";
import type { Unstable_RawConfig } from "wrangler";

/**
 * Plugin to handle configuration and config file watching
 */
export const configPlugin = createPlugin("config", (ctx) => {
	const environmentNameToImportedAssetPaths = new Map<string, Set<string>>();
	return {
		config(userConfig, env) {
			if (ctx.resolvedPluginConfig.type === "preview") {
				return {
					appType: "custom",
				};
			}

			if (!ctx.hasShownWorkerConfigWarnings) {
				ctx.setHasShownWorkerConfigWarnings(true);
				const workerConfigWarnings = getWarningForWorkersConfigs(
					ctx.resolvedPluginConfig.rawConfigs
				);
				if (workerConfigWarnings) {
					console.warn(workerConfigWarnings);
				}
			}

			const defaultDeniedFiles = [
				".env",
				".env.*",
				".npmrc",
				".yarnrc",
				".yarnrc.yml",
				"*.{crt,pem,key,pfx,p12,p8,jks}",
				"**/.git/**",
				".dev.vars",
				".dev.vars.*",
				"**/.wrangler/**",
			];

			return {
				appType: "custom",
				server: {
					allowedHosts: getAllowedHosts(
						ctx.getTunnelHostnames(),
						userConfig.server?.allowedHosts
					),
					watch: getServerWatchConfig(userConfig.server?.watch),
					fs: {
						deny: [
							...defaultDeniedFiles,
							...Array.from(
								ctx.resolvedPluginConfig.configPaths,
								(configPath) => normalizePath(configPath)
							),
						],
					},
				},
				environments: getEnvironmentsConfig(ctx, userConfig, env.mode),
				builder: {
					buildApp:
						userConfig.builder?.buildApp ??
						((builder) => {
							assertIsNotPreview(ctx);
							return buildApp(
								builder,
								ctx.resolvedPluginConfig,
								environmentNameToImportedAssetPaths
							);
						}),
				},
			};
		},
		configResolved(resolvedViteConfig) {
			ctx.setResolvedViteConfig(resolvedViteConfig);

			if (ctx.resolvedPluginConfig.type === "preview") {
				return;
			}

			// Checked here so that the build fails before anything is built
			if (
				resolvedViteConfig.command === "build" &&
				Object.values(resolvedViteConfig.environments).some(
					(environment) => environment.build.watch
				)
			) {
				throw new Error(
					"`vite build --watch` isn't supported by `@cloudflare/vite-plugin` yet. Use `vite dev`, or rerun `vite build`."
				);
			}

			validateWorkerEnvironmentOptions(
				ctx.resolvedPluginConfig,
				ctx.resolvedViteConfig
			);

			// Assets-only configs can still hold Worker environments (a prerender
			// Worker), so this covers both resolved config types.
			const {
				environmentNameToWorkerMap,
				environmentNameToChildEnvironmentNamesMap,
			} = ctx.resolvedPluginConfig;
			const workerEnvironmentNames = [
				...environmentNameToWorkerMap.keys(),
				...[...environmentNameToChildEnvironmentNamesMap.values()].flat(),
			];
			applyWorkerEsbuildSupported(resolvedViteConfig, workerEnvironmentNames);

			for (const environmentName of workerEnvironmentNames) {
				const environment = resolvedViteConfig.environments[environmentName];
				if (!environment) {
					continue;
				}

				const { optimizeDeps, resolve } = environment;
				const options = isRolldown
					? ((optimizeDeps.rolldownOptions ??= {}).resolve ??= {})
					: // eslint-disable-next-line @typescript-eslint/no-deprecated -- Vite 7 pre-bundles with esbuild, which reads entry fields from esbuildOptions.
						(optimizeDeps.esbuildOptions ??= {});

				if (options.mainFields === undefined) {
					const { mainFields } = resolve;
					options.mainFields = mainFields.includes("main")
						? [...mainFields]
						: [...mainFields, "main"];
				}
			}
		},
		buildStart() {
			ctx.setHasShownWorkerConfigWarnings(false);
		},
		configureServer(viteDevServer) {
			// This variable is used to guard against config changes triggering
			// a restart while another restart is already in flight. Note that we are
			// deliberately not calling `watcher.off` since on failed restarts
			// (e.g. the changed config is invalid) vite would resolve without replacing
			// the server, so a removed handler would never be re-registered and
			// config changes, including the one that fixes the config, would be
			// ignored for the rest of the session.
			let restartInFlight = false;

			const configChangedHandler = async (changedFilePath: string) => {
				assertIsNotPreview(ctx);

				if (restartInFlight) {
					return;
				}

				if (
					ctx.resolvedPluginConfig.configPaths.has(changedFilePath) ||
					hasLocalDevVarsFileChanged(
						ctx.resolvedPluginConfig,
						changedFilePath
					) ||
					hasAssetsConfigChanged(
						ctx.resolvedPluginConfig,
						ctx.resolvedViteConfig,
						changedFilePath
					)
				) {
					debuglog("Config changed: " + changedFilePath);
					restartInFlight = true;
					debuglog("Restarting dev server and aborting previous setup");
					try {
						await viteDevServer.restart();
					} finally {
						restartInFlight = false;
					}
				}
			};

			viteDevServer.watcher.on("change", configChangedHandler);
		},
		writeBundle(_options, bundle) {
			if (!ctx.getWorkerConfig(this.environment.name)) {
				return;
			}
			const importedAssetPaths = new Set<string>();
			for (const output of Object.values(bundle)) {
				for (const assetPath of output.viteMetadata?.importedAssets ?? []) {
					importedAssetPaths.add(assetPath);
				}
			}
			environmentNameToImportedAssetPaths.set(
				this.environment.name,
				importedAssetPaths
			);
		},
		// This hook is not supported in Vite 6
		buildApp: {
			order: "post",
			async handler(builder) {
				// Waku starts a preview server with this plugin instance during the build,
				// which replaces the build's config
				if (ctx.resolvedPluginConfig.type === "preview") {
					return;
				}
				await buildApp(
					builder,
					ctx.resolvedPluginConfig,
					environmentNameToImportedAssetPaths
				);
				if (ctx.resolvedPluginConfig.type !== "workers") {
					return;
				}

				const workerEnvironments = [
					...ctx.resolvedPluginConfig.environmentNameToWorkerMap.entries(),
				]
					.filter(([_, worker]) => !resolveDevOnly(worker.devOnly))
					.map(([environmentName]) => {
						const environment = builder.environments[environmentName];
						assert(environment, `"${environmentName}" environment not found`);

						return environment;
					});

				// Build Worker environments that have not yet been built and are not dev-only
				await Promise.all(
					workerEnvironments
						.filter((environment) => !environment.isBuilt)
						.map((environment) => builder.build(environment))
				);

				const { entryWorkerEnvironmentName } = ctx.resolvedPluginConfig;
				const entryWorkerEnvironment =
					builder.environments[entryWorkerEnvironmentName];
				assert(
					entryWorkerEnvironment,
					`No "${entryWorkerEnvironmentName}" environment`
				);

				if (entryWorkerEnvironment.isBuilt) {
					if (!builder.environments.client?.isBuilt) {
						// The client environment was not built so we remove the assets config

						const entryWorkerBuildDirectory = path.resolve(
							builder.config.root,
							entryWorkerEnvironment.config.build.outDir
						);

						removeAssetsField(entryWorkerBuildDirectory);
					}
				} else {
					// The entry Worker was only used in development so we emit an assets-only config

					const clientEnvironment = builder.environments.client;
					assert(clientEnvironment, 'No "client" environment');

					if (!clientEnvironment.isBuilt) {
						throw new Error(
							"If `assetsOnly` is set to `true`, the client environment must be built"
						);
					}

					const entryWorkerConfig = ctx.getWorkerConfig(
						entryWorkerEnvironmentName
					);
					assert(
						entryWorkerConfig,
						`No config found for "${entryWorkerEnvironmentName}" environment`
					);

					const outputConfig: Unstable_RawConfig = {
						...entryWorkerConfig,
						main: undefined,
						assets: {
							...entryWorkerConfig.assets,
							directory: ".",
							binding: undefined,
						},
					};

					if (
						outputConfig.unsafe &&
						Object.keys(outputConfig.unsafe).length === 0
					) {
						outputConfig.unsafe = undefined;
					}

					fs.writeFileSync(
						path.resolve(
							builder.config.root,
							clientEnvironment.config.build.outDir,
							"wrangler.json"
						),
						JSON.stringify(outputConfig)
					);

					writeDeployConfig(
						ctx.resolvedPluginConfig,
						ctx.resolvedViteConfig,
						true
					);
				}
			},
		},
	};
});

/**
 * Generates the environment configuration for all Worker environments.
 */
function getEnvironmentsConfig(
	ctx: PluginContext,
	userConfig: UserConfig,
	mode: string
): Record<string, EnvironmentOptions> | undefined {
	assertIsNotPreview(ctx);

	if (!ctx.resolvedPluginConfig.environmentNameToWorkerMap.size) {
		return;
	}

	const workerEnvironments = Object.fromEntries(
		[...ctx.resolvedPluginConfig.environmentNameToWorkerMap].flatMap(
			([environmentName, worker]) => {
				const childEnvironmentNames =
					ctx.resolvedPluginConfig.environmentNameToChildEnvironmentNamesMap.get(
						environmentName
					) ?? [];

				const sharedOptions = {
					workerConfig: worker.config,
					userConfig,
					mode,
					hasNodeJsCompat: ctx.getNodeJsCompat(environmentName) !== undefined,
				};

				const isEntryWorker =
					environmentName ===
						ctx.resolvedPluginConfig.prerenderWorkerEnvironmentName ||
					(ctx.resolvedPluginConfig.type === "workers" &&
						environmentName ===
							ctx.resolvedPluginConfig.entryWorkerEnvironmentName);

				const parentConfig = [
					environmentName,
					createCloudflareEnvironmentOptions({
						...sharedOptions,
						environmentName,
						isEntryWorker,
						isParentEnvironment: true,
					}),
				] as const;

				const childConfigs = childEnvironmentNames.map(
					(childEnvironmentName) =>
						[
							childEnvironmentName,
							createCloudflareEnvironmentOptions({
								...sharedOptions,
								environmentName: childEnvironmentName,
								isEntryWorker: false,
								isParentEnvironment: false,
							}),
						] as const
				);

				return [parentConfig, ...childConfigs];
			}
		)
	);

	return {
		...workerEnvironments,
		client: {
			build: {
				outDir: getOutputDirectory(userConfig, "client"),
			},
			optimizeDeps: {
				// Some frameworks allow users to mix client and server code in the same file and then extract the server code.
				// As the dependency optimization may happen before the server code is extracted, we should exclude Cloudflare built-ins from client optimization.
				exclude: [...cloudflareBuiltInModules],
			},
		},
	};
}

function getAllowedHosts(
	tunnelHostnames: string[],
	userAllowedHosts: true | string[] | undefined
): true | string[] | undefined {
	if (tunnelHostnames.length === 0 || userAllowedHosts === true) {
		return userAllowedHosts;
	}

	return Array.from(new Set([...(userAllowedHosts ?? []), ...tunnelHostnames]));
}
