import * as fsp from "node:fs/promises";
import * as path from "node:path";
import {
	getWorkerAssetsDir,
	getWorkerBundleDir,
} from "@cloudflare/build-output-utils";
import { isFileLoadingAllowed, normalizePath } from "vite";
import {
	applyWorkerEsbuildSupported,
	cloudflareBuiltInModules,
	createCloudflareEnvironmentOptions,
} from "../cloudflare-environment";
import { assertIsNotPreview } from "../context";
import {
	CONFIG_FILENAME,
	type AssetsOnlyResolvedConfig,
	type WorkersResolvedConfig,
} from "../plugin-config";
import { cleanUrl, createPlugin, getOutputDirectory } from "../utils";
import { validateWorkerEnvironmentOptions } from "../vite-config";
import { getServerWatchConfig } from "./cloudflare-watch-ignore";
import type { PluginContext } from "../context";
import type { EnvironmentOptions, UserConfig } from "vite";

/**
 * Plugin to handle configuration and config file watching
 */
export const configPlugin = createPlugin("config", (ctx) => {
	let root: string;

	return {
		config(userConfig, env) {
			root = userConfig.root ? path.resolve(userConfig.root) : process.cwd();

			if (ctx.resolvedPluginConfig.type === "preview") {
				return {
					appType: "custom",
				};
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
				"**/.cloudflare/**",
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
				// Opt in to Vite's environment builder when running `vite build`.
				builder: {},
			};
		},
		// Set the Build Output directories while Vite resolves the config, so that plugins reading
		// `build.outDir` in `configResolved` see them. `post` overrides directories set by the user
		// or by other plugins' earlier `configEnvironment` hooks. The directories are absolute because
		// many frameworks resolve `build.outDir` against the working directory rather than the root.
		configEnvironment: {
			order: "post",
			handler(environmentName) {
				if (ctx.resolvedPluginConfig.type === "preview") {
					return;
				}
				const outDir = getEnvironmentBuildOutputDir(
					ctx.resolvedPluginConfig,
					root,
					environmentName
				);
				return outDir ? { build: { outDir } } : undefined;
			},
		},
		async configResolved(resolvedViteConfig) {
			ctx.setResolvedViteConfig(resolvedViteConfig);

			if (ctx.resolvedPluginConfig.type === "preview") {
				return;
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
			applyWorkerEsbuildSupported(resolvedViteConfig, [
				...environmentNameToWorkerMap.keys(),
				...[...environmentNameToChildEnvironmentNamesMap.values()].flat(),
			]);
		},
	};
});

/**
 * Plugin to load the modules that `cloudflare.config.ts` imports when a Worker imports them in dev.
 *
 * The config plugin adds the config's imports to `server.fs.deny` so that the dev server doesn't
 * serve them over HTTP. Vite applies the same list when an environment reads a module from disk, so
 * without this plugin a Worker fails to load a module that it shares with the config. The `load`
 * hook runs after other plugins' and reads only the config's imports that Vite refuses to read.
 * It covers ordinary imports: Vite rejects denied files imported with queries such as `?raw` before
 * any `load` hook runs.
 */
export const configDependenciesPlugin = createPlugin(
	"config-dependencies",
	(ctx) => {
		return {
			apply: "serve",
			applyToEnvironment(environment) {
				return ctx.getWorkerConfig(environment.name) !== undefined;
			},
			load: {
				order: "post",
				async handler(id) {
					if (ctx.resolvedPluginConfig.type === "preview") {
						return;
					}

					const filePath = normalizePath(cleanUrl(id));
					const configPath = Array.from(
						ctx.resolvedPluginConfig.configPaths
					).find(
						(dependencyPath) => normalizePath(dependencyPath) === filePath
					);
					// Leave files that Vite is allowed to read to Vite's own loader
					if (
						configPath === undefined ||
						isFileLoadingAllowed(ctx.resolvedViteConfig, filePath)
					) {
						return;
					}

					// The config file itself stays denied; only the modules it imports are loaded here
					const configFilePath = path.resolve(
						ctx.resolvedViteConfig.root,
						CONFIG_FILENAME
					);
					const configFileRealPath = await fsp
						.realpath(configFilePath)
						.catch(() => configFilePath);
					if (
						filePath === normalizePath(configFilePath) ||
						filePath === normalizePath(configFileRealPath)
					) {
						return;
					}

					// Vite registers the files it reads with its watcher, so do the same
					this.addWatchFile(configPath);
					return fsp.readFile(configPath, "utf-8");
				},
			},
		};
	}
);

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
				const parentConfig = [
					environmentName,
					createCloudflareEnvironmentOptions({
						...sharedOptions,
						environmentName,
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

/**
 * Gets the directory the Build Output Specification mandates for an environment's build.
 * Child environments are nested within their parent environment's directory.
 *
 * @param resolvedPluginConfig The resolved plugin configuration
 * @param root The Vite project root
 * @param environmentName The name of the environment
 * @returns The environment's Build Output directory, or `undefined` if it has none
 */
function getEnvironmentBuildOutputDir(
	resolvedPluginConfig: AssetsOnlyResolvedConfig | WorkersResolvedConfig,
	root: string,
	environmentName: string
): string | undefined {
	if (environmentName === "client") {
		return getWorkerAssetsDir(root);
	}

	const worker =
		resolvedPluginConfig.environmentNameToWorkerMap.get(environmentName);
	if (worker) {
		return getWorkerBundleDir(root, worker.directoryName);
	}

	for (const [
		parentEnvironmentName,
		childEnvironmentNames,
	] of resolvedPluginConfig.environmentNameToChildEnvironmentNamesMap) {
		if (childEnvironmentNames.includes(environmentName)) {
			const parentDir = getEnvironmentBuildOutputDir(
				resolvedPluginConfig,
				root,
				parentEnvironmentName
			);
			return parentDir && path.join(parentDir, environmentName);
		}
	}

	return undefined;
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
