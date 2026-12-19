import assert from "node:assert";
import { existsSync } from "node:fs";
import * as path from "node:path";
import {
	cleanBuildOutputDir,
	DEFAULT_WORKER_DIRECTORY_NAME,
	getContainersDir,
	getWorkerBundleDir,
	writeRootConfig as writeBuildOutputRootConfig,
	writeWorkerConfig as writeBuildOutputWorkerConfig,
} from "@cloudflare/build-output-utils";
import { buildAndWriteContainerOutput } from "@cloudflare/containers-shared";
import { getDockerPath } from "@cloudflare/workers-utils/docker-path";
import * as vite from "vite";
import { buildApp } from "../build";
import { isPreviewBuild } from "../build-output-env";
import { MAIN_ENTRY_NAME } from "../cloudflare-environment";
import { assertIsNotPreview } from "../context";
import { PACKAGE_INFO } from "../package-info";
import { resolveDevOnly } from "../plugin-config";
import { createPlugin } from "../utils";
import type { AdditionalModuleMetadata } from "../context";
import type { ModuleType } from "@cloudflare/config";

/** Cleans the Build Output directory before any environment is built. */
export const buildOutputCleanPlugin = createPlugin(
	"build-output-clean",
	(ctx) => {
		return {
			// Runs ahead of other plugins' `pre` `buildApp` hooks
			enforce: "pre",
			buildApp: {
				order: "pre",
				async handler() {
					const { buildOutputRoot } = ctx.resolvedPluginConfig;
					// Lets the build remove stale Container image tags
					if (existsSync(getContainersDir(buildOutputRoot))) {
						ctx.setPreviousOutputHadContainers();
					}
					await cleanBuildOutputDir(buildOutputRoot);
				},
			},
		};
	}
);

/** Emits Workers using the Build Output Specification after every environment has built. */
export const buildOutputPlugin = createPlugin("build-output", (ctx) => {
	// Frameworks may delete Vite manifests before post `buildApp` hooks run,
	// so record the main modules and imported assets from the bundles instead.
	const environmentNameToMainModule = new Map<string, string>();
	const environmentNameToImportedAssetPaths = new Map<string, Set<string>>();

	return {
		writeBundle(_options, bundle) {
			const importedAssetPaths = ctx.getWorkerConfig(this.environment.name)
				? new Set<string>()
				: undefined;
			if (importedAssetPaths) {
				environmentNameToImportedAssetPaths.set(
					this.environment.name,
					importedAssetPaths
				);
			}

			for (const output of Object.values(bundle)) {
				if (importedAssetPaths) {
					for (const assetPath of output.viteMetadata?.importedAssets ?? []) {
						importedAssetPaths.add(assetPath);
					}
				}
				if (
					output.type === "chunk" &&
					output.isEntry &&
					output.name === MAIN_ENTRY_NAME
				) {
					environmentNameToMainModule.set(
						this.environment.name,
						output.fileName
					);
				}
			}
		},
		buildApp: {
			order: "post",
			async handler(builder) {
				assertIsNotPreview(ctx);
				const { buildOutputRoot } = ctx.resolvedPluginConfig;
				await buildApp(
					builder,
					ctx.resolvedPluginConfig,
					environmentNameToImportedAssetPaths
				);

				if (ctx.resolvedPluginConfig.type === "assets-only") {
					await writeBuildOutputWorkerConfig({
						root: buildOutputRoot,
						config: ctx.resolvedPluginConfig.config,
					});
				}

				for (const [environmentName, worker] of ctx.resolvedPluginConfig
					.environmentNameToWorkerMap) {
					if (
						resolveDevOnly(worker.devOnly) &&
						worker.directoryName !== DEFAULT_WORKER_DIRECTORY_NAME
					) {
						continue;
					}

					await writeWorkerConfig(
						builder,
						environmentName,
						worker.directoryName
					);
				}

				await buildAndWriteContainerOutput({
					containers: ctx.resolvedPluginConfig.containers,
					root: builder.config.root,
					outputRoot: buildOutputRoot,
					pathToDocker: getDockerPath(),
					previousOutputHadContainers: ctx.previousOutputHadContainers,
				});
				await writeRootConfig();
			},
		},
	};

	async function writeWorkerConfig(
		builder: vite.ViteBuilder,
		environmentName: string,
		workerDirectoryName: string
	): Promise<void> {
		const { buildOutputRoot } = ctx.resolvedPluginConfig;
		const workerConfig = ctx.getWorkerNewConfig(environmentName);
		assert(
			workerConfig,
			`No config found for "${environmentName}" environment`
		);

		const environment = builder.environments[environmentName];
		assert(environment, `"${environmentName}" environment not found`);

		if (!environment.isBuilt) {
			assert(
				workerDirectoryName === DEFAULT_WORKER_DIRECTORY_NAME,
				`Expected "${environmentName}" environment to be built`
			);
			const clientEnvironment = builder.environments.client;
			assert(clientEnvironment, 'No "client" environment');
			if (!clientEnvironment.isBuilt) {
				throw new Error(
					"If `assetsOnly` is set to `true`, the client environment must be built"
				);
			}
			await writeBuildOutputWorkerConfig({
				root: buildOutputRoot,
				config: workerConfig,
				directoryName: workerDirectoryName,
			});
			return;
		}

		const bundleDir = getWorkerBundleDir(buildOutputRoot, workerDirectoryName);
		const mainModule = environmentNameToMainModule.get(environmentName);
		assert(mainModule, `Expected entry chunk with name "${MAIN_ENTRY_NAME}"`);

		await writeBuildOutputWorkerConfig({
			root: buildOutputRoot,
			config: workerConfig,
			manifest: {
				type: "partial",
				mainModule,
				modules: collectAdditionalModules(builder, environmentName, bundleDir),
			},
			directoryName: workerDirectoryName,
		});
	}

	function collectAdditionalModules(
		builder: vite.ViteBuilder,
		workerEnvironmentName: string,
		bundleDir: string
	): Record<string, { type: ModuleType }> {
		const modules: Record<string, { type: ModuleType }> = {};

		for (const metadata of ctx.getAdditionalModules(workerEnvironmentName)) {
			const modulePath = resolveModulePath(builder, bundleDir, metadata);
			const existingModule = modules[modulePath];
			assert(
				existingModule === undefined || existingModule.type === metadata.type,
				`Additional module "${modulePath}" was emitted with conflicting types "${existingModule?.type}" and "${metadata.type}".`
			);
			modules[modulePath] = { type: metadata.type };
		}

		return modules;
	}

	function resolveModulePath(
		builder: vite.ViteBuilder,
		bundleDir: string,
		metadata: AdditionalModuleMetadata
	): string {
		const environment = builder.environments[metadata.environmentName];
		assert(
			environment,
			`"${metadata.environmentName}" environment not found for additional module "${metadata.fileName}"`
		);
		const environmentOutDir = path.resolve(
			builder.config.root,
			environment.config.build.outDir
		);
		const modulePath = path.resolve(environmentOutDir, metadata.fileName);
		const relativePath = path.relative(bundleDir, modulePath);
		assert(
			relativePath !== ".." &&
				!relativePath.startsWith(`..${path.sep}`) &&
				!path.isAbsolute(relativePath),
			`Additional module "${metadata.fileName}" from environment "${metadata.environmentName}" was emitted outside the Worker bundle directory.`
		);

		return vite.normalizePath(relativePath);
	}

	/**
	 * Write the root `config.json`, recording the settings shared by every
	 * Worker, including the Vite mode the build ran in.
	 *
	 * Written even when there are no account settings, so the build context is
	 * always captured.
	 */
	async function writeRootConfig(): Promise<void> {
		if (ctx.resolvedPluginConfig.type === "preview") {
			return;
		}

		await writeBuildOutputRootConfig({
			root: ctx.resolvedPluginConfig.buildOutputRoot,
			settings: ctx.resolvedPluginConfig.settings,
			buildContext: {
				isPreview: isPreviewBuild(),
				mode: ctx.resolvedViteConfig.mode,
			},
			producer: { name: PACKAGE_INFO.name, version: PACKAGE_INFO.version },
		});
	}
});
