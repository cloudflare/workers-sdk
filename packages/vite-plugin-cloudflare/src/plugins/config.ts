import * as path from "node:path";
import {
	getWorkerAssetsDir,
	getWorkerBundleDir,
} from "@cloudflare/build-output-utils";
import { BuildEnvironment, createIdResolver, normalizePath } from "vite";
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
import { createPlugin, getOutputDirectory, isRolldown } from "../utils";
import { validateWorkerEnvironmentOptions } from "../vite-config";
import { getServerWatchConfig } from "./cloudflare-watch-ignore";
import type { PluginContext } from "../context";
import type {
	DepOptimizationOptions,
	EnvironmentOptions,
	ResolvedConfig,
	UserConfig,
} from "vite";

/**
 * Plugin to stop the server from serving files that can contain secrets. It also
 * runs on Vitest's own servers, because its UI and browser mode serve project files.
 */
export const deniedFilesPlugin = createPlugin("denied-files", () => ({
	config: () => ({
		server: {
			fs: {
				deny: [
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
				],
			},
		},
	}),
}));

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

			return {
				appType: "custom",
				server: {
					allowedHosts: getAllowedHosts(
						ctx.getTunnelHostnames(),
						userConfig.server?.allowedHosts
					),
					watch: getServerWatchConfig(userConfig.server?.watch),
					fs: {
						deny: Array.from(
							ctx.resolvedPluginConfig.configPaths,
							(configPath) => normalizePath(configPath)
						),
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

			// Checked here so that the build fails before it deletes the previous Build Output
			if (
				resolvedViteConfig.command === "build" &&
				Object.values(resolvedViteConfig.environments).some(
					(environment) => environment.build.watch
				)
			) {
				throw new Error(
					"`vite build --watch` isn't supported by `@cloudflare/vite-plugin` yet, because rebuilds can't keep the Build Output in sync. Use `vite dev`, or rerun `vite build`."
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
				const { mainFields } = resolve;
				const useBrowser = mainFields.includes("browser");
				const fields = mainFields.includes("main")
					? [...mainFields]
					: [...mainFields, "main"];

				if (isRolldown) {
					const rolldown = (optimizeDeps.rolldownOptions ??= {});
					const options = (rolldown.resolve ??= {});
					options.mainFields ??= fields;
					// Neutral Rolldown reads object-valued browser mappings separately
					// from package entry points. Only opt in when the Worker does.
					if (useBrowser && options.mainFields.includes("browser")) {
						options.aliasFields ??= [["browser"]];
					}
				} else {
					// eslint-disable-next-line @typescript-eslint/no-deprecated -- Vite 7 pre-bundles with esbuild.
					const options = (optimizeDeps.esbuildOptions ??= {});
					options.mainFields ??= fields;
					if (useBrowser && options.mainFields.includes("browser")) {
						applyBrowserMappingsPlugin(
							resolvedViteConfig,
							environmentName,
							options
						);
					}
				}
			}
		},
	};
});

/**
 * Vite 7 already resolves bare imports during pre-bundling, but delegates
 * relative imports to esbuild, which ignores browser mappings on the neutral
 * platform. Use Vite's package resolver for those imports too.
 */
function applyBrowserMappingsPlugin(
	config: ResolvedConfig,
	name: string,
	options: NonNullable<DepOptimizationOptions["esbuildOptions"]>
) {
	options.plugins = [
		...(options.plugins ?? []),
		{
			name: "cloudflare:browser-mappings",
			setup(build) {
				// Vite scans application code through stdin with its own resolver.
				if (build.initialOptions.stdin) {
					return;
				}
				// Resolve with this Worker's aliases and conditions, without starting
				// another dev environment or recursively invoking the optimizer.
				const environment = new BuildEnvironment(name, config);
				const mainFields =
					options.mainFields ?? environment.config.resolve.mainFields;
				const imports = createBrowserResolvers(config, mainFields, false);
				const requires = createBrowserResolvers(config, mainFields, true);
				build.onResolve(
					{ filter: /^\.\.?(?:\/|$)/, namespace: "file" },
					async ({ path: id, importer, resolveDir, kind }) => {
						const resolver = kind.startsWith("require") ? requires : imports;
						const resolved = await resolver.withBrowser(
							environment,
							id,
							importer
						);
						if (resolved === "__vite-browser-external") {
							// Let Vite's pre-bundle plugin provide its normal stub for false.
							return { path: id, namespace: "browser-external" };
						}
						if (
							!resolved ||
							!path.isAbsolute(resolved) ||
							!/\.(?:[cm]?[jt]s|[jt]sx|json)$/.test(resolved) ||
							resolved === normalizePath(path.resolve(resolveDir, id))
						) {
							return;
						}
						// A different path alone can just mean Vite added an extension or
						// followed a directory's exports. Leave those choices to esbuild.
						if (
							resolved !==
							(await resolver.withoutBrowser(environment, id, importer))
						) {
							return { path: resolved };
						}
					}
				);
			},
		},
	];
}

/** Compare browser mappings without changing export conditions or import kind. */
function createBrowserResolvers(
	config: ResolvedConfig,
	mainFields: string[],
	isRequire: boolean
) {
	const options = {
		asSrc: false,
		scan: true,
		isRequire,
		packageCache: new Map(),
	};
	return {
		withBrowser: createIdResolver(config, { ...options, mainFields }),
		withoutBrowser: createIdResolver(config, {
			...options,
			mainFields: mainFields.filter((field) => field !== "browser"),
		}),
	};
}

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
