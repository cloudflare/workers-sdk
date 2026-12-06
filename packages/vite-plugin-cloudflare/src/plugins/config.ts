import { existsSync } from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import {
	BUILD_OUTPUT_ROOT,
	cleanBuildOutputDir,
	getContainersDir,
	getWorkerAssetsDir,
	getWorkerBundleDir,
} from "@cloudflare/build-output-utils";
import { removeDir } from "@cloudflare/workers-utils";
import { normalizePath } from "vite";
import {
	applyWorkerEsbuildSupported,
	cloudflareBuiltInModules,
	createCloudflareEnvironmentOptions,
} from "../cloudflare-environment";
import { assertIsNotPreview } from "../context";
import {
	type AssetsOnlyResolvedConfig,
	type WorkersResolvedConfig,
} from "../plugin-config";
import { createPlugin, getOutputDirectory } from "../utils";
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
		// Clean in `buildApp`, not `configResolved`: tools such as Vite+ `vp lint` resolve the config
		// with the `build` command without building. `pre` runs before any environment is built.
		// Builds that skip `buildApp`, such as `vite.build()`, don't write Build Output, so don't clean it.
		buildApp: {
			order: "pre",
			async handler(builder) {
				if (ctx.resolvedPluginConfig.type === "preview") {
					return;
				}
				const projectRoot = builder.config.root;
				// Record Containers in the output about to be deleted, so that the build can remove their
				// stale image tags. Projects with no Containers then skip the Docker lookup.
				if (existsSync(getContainersDir(projectRoot))) {
					ctx.setPreviousOutputHadContainers();
				}
				// A framework's `buildApp` hook can run before ours and build environments into the
				// Build Output directory. They aren't rebuilt, so keep their output and clean the rest.
				const builtOutDirs = Object.values(builder.environments)
					.filter((environment) => environment.isBuilt)
					.map((environment) =>
						path.resolve(projectRoot, environment.config.build.outDir)
					);
				if (builtOutDirs.length > 0) {
					await removeDirExcept(
						path.resolve(projectRoot, BUILD_OUTPUT_ROOT),
						builtOutDirs
					);
				} else {
					await cleanBuildOutputDir(projectRoot);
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

/**
 * Removes everything in a directory except the given directories and their contents.
 *
 * @param dir The directory to clean
 * @param keepDirs Absolute paths of directories to keep
 */
async function removeDirExcept(
	dir: string,
	keepDirs: readonly string[]
): Promise<void> {
	if (!existsSync(dir)) {
		return;
	}
	for (const entry of await fsp.readdir(dir)) {
		const entryPath = path.join(dir, entry);
		if (keepDirs.includes(entryPath)) {
			continue;
		}
		if (keepDirs.some((keepDir) => keepDir.startsWith(entryPath + path.sep))) {
			await removeDirExcept(entryPath, keepDirs);
		} else {
			await removeDir(entryPath);
		}
	}
}
