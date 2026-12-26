import assert from "node:assert";
import { existsSync } from "node:fs";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { basename, relative, resolve } from "node:path";
import { getGitStatus } from "@cloudflare/cli-shared-helpers/git";
import {
	maybeAppendWranglerToGitIgnoreLikeFile,
	maybeAppendWranglerToGitIgnore,
	PROJECT_ROOT_ASSETS_IGNORE_ENTRIES,
} from "@cloudflare/cli-shared-helpers/gitignore";
import {
	installPackages,
	installWrangler,
} from "@cloudflare/cli-shared-helpers/packages";
import {
	convertToWranglerConfig,
	CloudflareConfigSchema,
} from "@cloudflare/config";
import {
	DEFAULT_COMPAT_DATE,
	FatalError,
	isNodejsCompatDefaultOn,
	parseJSONC,
	readFileSync,
	toValidWorkerName,
} from "@cloudflare/workers-utils";
import { findWranglerConfig } from "@cloudflare/workers-utils/config";
import * as find from "empathic/find";
import { getScaffoldedProjectAssetsIgnoreEntries } from "./assets-ignore";
import {
	assertCfBuildSupported,
	assertNonConfigured,
	assertProjectCommandsAvailable,
	confirmAutoConfigDetails,
	displayAutoConfigDetails,
	getProjectCommand,
	getDetailsForAutoConfig,
	isWranglerWorker,
} from "./details";
import {
	getViteRunner,
	readWorkspacePackage,
	resolveViteRunnerExecutable,
} from "./details/vite-commands";
import {
	isFrameworkSupported,
	isKnownFramework,
	type PackageJsonScriptsOverrides,
	validateFrameworkTargetSupport,
} from "./frameworks";
import { getFrameworkPackageInfo } from "./frameworks/all-frameworks";
import {
	configureStaticSite,
	getStaticDeployCommand,
	Static,
} from "./frameworks/static";
import {
	CF_VITE_PLUGIN_VERSION_RANGE,
	CF_VITE_VERSION_RANGE,
	WRANGLER_VITE_PLUGIN_VERSION_RANGE,
} from "./frameworks/utils/vite-plugin-version";
import { writePnpmBuildApprovals } from "./pnpm-build-approvals";
import {
	CLOUDFLARE_TYPES_INCLUDE,
	getCloudflareTypesTsconfigUpdate,
	saveCloudflareTsconfig,
	saveCloudflareTypesTsconfigUpdate,
} from "./tsconfig";
import { usesTypescript } from "./uses-typescript";
import {
	migrateBundler,
	migrateWranglerConfig,
} from "./wrangler-config/migrate";
import type { AutoConfigContext, AutoConfigTarget } from "./context";
import type { ViteRunner } from "./details/vite-commands";
import type {
	BuildConfig,
	ConfigurationOptions,
	ConfigurationResults,
	Framework,
	StaticSite,
} from "./frameworks/framework-class";
import type {
	AutoConfigDetails,
	AutoConfigDetailsForNonConfiguredProject,
	AutoConfigOptions,
	AutoConfigSummary,
} from "./types";
import type { MigrationResult } from "./wrangler-config/types";
import type { WorkerConfig } from "@cloudflare/config";
import type { PackageJSON } from "@cloudflare/workers-utils";
import type { RawConfig } from "@cloudflare/workers-utils/config";

/**
 * Runs the full autoconfig flow: displays detected settings, confirms with the user,
 * validates the framework version, runs framework configuration, writes configuration,
 * updates package.json scripts, and optionally runs the build command.
 *
 * @param autoConfigDetails - The detected project details from `getDetailsForAutoConfig()`.
 * @param autoConfigOptions - Options controlling dry-run, confirmations, build, and context.
 * @returns A summary of all operations performed.
 */
export async function runAutoConfig(
	autoConfigDetails: AutoConfigDetails,
	autoConfigOptions: AutoConfigOptions
): Promise<AutoConfigSummary> {
	const { context } = autoConfigOptions;
	const target = autoConfigOptions.target ?? "cf";
	const { logger } = context;
	const dryRun = autoConfigOptions.dryRun === true;
	const runBuild = !dryRun && (autoConfigOptions.runBuild ?? true);
	const skipConfirmations =
		dryRun ||
		autoConfigOptions.skipConfirmations === true ||
		(target === "cf" && context.isNonInteractiveOrCI?.() === true);
	const enableTargetCliInstallation =
		autoConfigOptions.enableTargetCliInstallation ?? true;

	assertNonConfigured(autoConfigDetails);
	if (target === "cf") {
		assertCfBuildSupported(autoConfigDetails);
	}

	displayAutoConfigDetails(autoConfigDetails, context);

	const updatedAutoConfigDetails = skipConfirmations
		? autoConfigDetails
		: await confirmAutoConfigDetails(autoConfigDetails, context, target);

	if (autoConfigDetails !== updatedAutoConfigDetails) {
		displayAutoConfigDetails(updatedAutoConfigDetails, context, {
			heading: "Updated Project Settings:",
		});
	}
	// Nothing saves a static site's directory, and the one cf detects can change with the project
	if (
		target === "cf" &&
		updatedAutoConfigDetails.staticSite !== undefined &&
		autoConfigDetails.outputDir !== undefined &&
		updatedAutoConfigDetails.outputDir !== undefined &&
		updatedAutoConfigDetails.outputDir !== autoConfigDetails.outputDir
	) {
		const { outputDir, buildCommand } = updatedAutoConfigDetails;
		context.logger.warn(
			`cf doesn't save the directory you chose. Without a directory, \`cf build\` and \`cf deploy\` detect one again, which may not be ${outputDir}. To deploy it, run \`${getStaticDeployCommand(outputDir, buildCommand)}\`.`
		);
	}

	autoConfigDetails = updatedAutoConfigDetails;
	assertNonConfigured(autoConfigDetails);
	validateFrameworkTargetSupport(
		autoConfigDetails.framework,
		target,
		autoConfigDetails.staticSite
	);

	if (isKnownFramework(autoConfigDetails.framework.id, target)) {
		const frameworkIsSupported = isFrameworkSupported(
			autoConfigDetails.framework.id,
			target
		);
		if (!frameworkIsSupported) {
			throw new FatalError(
				autoConfigDetails.framework.id === "cloudflare-pages"
					? `The target project seems to be using Cloudflare Pages. Automatically migrating from a Pages project to Workers is not yet supported.`
					: `The detected framework ("${autoConfigDetails.framework.name}") cannot be automatically configured.`,
				{ telemetryMessage: "autoconfig run framework unsupported" }
			);
		}
	}

	// On cf, a Wrangler Worker without a framework has nothing to set up beyond its config
	const setUpFramework =
		target !== "cf" || !isWranglerWorker(autoConfigDetails);
	// An empty folder name is as missing as no folder at all
	assert(
		Boolean(autoConfigDetails.outputDir) || !setUpFramework,
		"The Output Directory is unexpectedly missing"
	);

	const compatibilityDate = DEFAULT_COMPAT_DATE;

	const defaultWorkerConfig: WorkerConfig = {
		name: autoConfigDetails.workerName,
		compatibilityDate,
		observability: {
			enabled: true,
		},
	};

	const { packageManager } = autoConfigDetails;
	const isWorkspaceRoot = autoConfigDetails.isWorkspaceRoot ?? false;

	// The shared static setup runs only the site's build, so the framework's version limits don't apply
	const frameworkPackageInfo =
		isKnownFramework(autoConfigDetails.framework.id, target) &&
		!usesStaticSetup(autoConfigDetails, target)
			? getFrameworkPackageInfo(autoConfigDetails.framework.id, target)
			: undefined;
	const workspaceVite = getWorkspaceVite(autoConfigDetails, target);
	const validateViteAfterInstall = needsViteInstall(
		autoConfigDetails,
		target,
		workspaceVite
	);
	if (frameworkPackageInfo && !validateViteAfterInstall) {
		autoConfigDetails.framework.validateFrameworkVersion(
			autoConfigDetails.projectPath,
			frameworkPackageInfo,
			context
		);
	}

	const dryRunConfigurationResults =
		setUpFramework && autoConfigDetails.outputDir !== undefined
			? await configureFramework(autoConfigDetails, {
					target,
					outputDir: autoConfigDetails.outputDir,
					projectPath: autoConfigDetails.projectPath,
					workerName: autoConfigDetails.workerName,
					buildCommand: autoConfigDetails.buildCommand,
					isWorkspaceRoot,
					dryRun: true,
					packageManager,
					context,
					wranglerConfig: autoConfigDetails.wranglerConfig,
				})
			: // A Wrangler Worker without a framework keeps its migrated settings, and its own `main`
				// gets cf's types
				{ entrypoint: autoConfigDetails.wranglerConfig?.main };
	// On cf, setup migrates a Wrangler config with the migration's two steps
	const wranglerConfigPath =
		target === "cf" ? autoConfigDetails.wranglerConfig?.configPath : undefined;
	const migrationBundler =
		dryRunConfigurationResults.buildTool ??
		(hasProjectDependency(
			autoConfigDetails.packageJson,
			"@cloudflare/vite-plugin"
		)
			? "vite"
			: "wrangler");
	// Their dry run refuses to overwrite existing files before setup writes anything
	const dryRunMigration =
		wranglerConfigPath === undefined
			? undefined
			: combineMigrationResults(
					await migrateWranglerConfig(wranglerConfigPath, {
						dryRun: true,
						frameworkSettings: dryRunConfigurationResults,
					}),
					await migrateBundler(wranglerConfigPath, {
						bundler: migrationBundler,
						dryRun: true,
						outputDir: autoConfigDetails.outputDir,
					})
				);
	// cloudflare.config.ts is the only place cf saves the Worker name
	const skipCloudflareConfig =
		dryRunConfigurationResults.optionalCloudflareConfig === true &&
		!skipConfirmations &&
		!(await context.dialogs.confirm(
			`Create cloudflare.config.ts to save the Worker name "${autoConfigDetails.workerName}"?`,
			{ defaultValue: true, fallbackValue: true }
		));
	if (skipCloudflareConfig) {
		logger.log(
			"Without cloudflare.config.ts, cf names the Worker from package.json, or the folder, on each deploy."
		);
	}
	const dryRunWorkerConfig = skipCloudflareConfig
		? null
		: mergeWorkerConfig(
				defaultWorkerConfig,
				dryRunConfigurationResults,
				autoConfigDetails
			);
	if (
		target === "cf" &&
		dryRunConfigurationResults.buildTool === "wrangler" &&
		dryRunConfigurationResults.assets?.directory !== undefined &&
		existsSync(resolve(autoConfigDetails.projectPath, "wrangler.config.ts"))
	) {
		throw new FatalError(
			"Cannot generate wrangler.config.ts because the file already exists. Remove or rename the existing file, then run autoconfig again.",
			{ telemetryMessage: "autoconfig wrangler config conflict" }
		);
	}

	const scaffold = getCfProjectScaffold(
		autoConfigDetails,
		dryRunWorkerConfig,
		dryRunConfigurationResults,
		target,
		workspaceVite
	);
	const { npx } = packageManager;
	let buildCommand =
		dryRunConfigurationResults.buildCommandOverride ??
		autoConfigDetails.buildCommand ??
		(autoConfigDetails.commandError && autoConfigDetails.framework.id === "vite"
			? "vite build"
			: undefined);
	// Preserve shell commands while normalizing Vite selected by framework overrides.
	if (buildCommand === "vite build" || buildCommand === `${npx} vite build`) {
		buildCommand = getProjectCommand(
			buildCommand,
			packageManager,
			scaffold?.workspaceVite?.packageJson ?? autoConfigDetails.packageJson,
			target
		);
	}

	const autoConfigSummary = await buildOperationsSummary(
		autoConfigDetails,
		dryRunWorkerConfig,
		dryRunConfigurationResults,
		{
			build: buildCommand,
			deploy:
				dryRunConfigurationResults.deployCommandOverride ??
				`${npx} ${target} deploy`,
			version:
				dryRunConfigurationResults.versionCommandOverride ??
				`${npx} ${target} versions upload`,
		},
		enableTargetCliInstallation,
		target,
		context,
		dryRunConfigurationResults.packageJsonScriptsOverrides
	);

	if (wranglerConfigPath !== undefined && dryRunMigration !== undefined) {
		const migratedFiles = ["cloudflare.config.ts", "wrangler.config.ts"].filter(
			(file) => dryRunMigration.changedFiles.includes(file)
		);
		logger.log(
			`📄 Migrate ${basename(wranglerConfigPath)} to ${migratedFiles.join(" and ")}`
		);
		logger.log("");
		autoConfigSummary.wranglerMigration = dryRunMigration;
	}

	// A migration rewrites files the project already has, so setup mentions uncommitted changes
	// in its question rather than refusing to run. The notice only informs, so a Git status that
	// can't be read doesn't stop setup
	const gitStatus =
		dryRunMigration === undefined
			? undefined
			: await getGitStatus(autoConfigDetails.projectPath).catch(
					() => undefined
				);
	const uncommittedChangesNotice = gitStatus
		? "The Git worktree has uncommitted changes."
		: undefined;
	if (uncommittedChangesNotice && skipConfirmations) {
		logger.warn(uncommittedChangesNotice);
		logger.log("");
	}

	if (dryRun) {
		logger.log(`✋  ${"Autoconfig process run in dry-run mode, exiting now."}`);
		logger.log("");

		return autoConfigSummary;
	}

	if (!skipConfirmations) {
		const newProjectFiles = [
			scaffold?.createPackageJson && "package.json",
			scaffold?.createTsconfig === "required"
				? "tsconfig.json"
				: scaffold?.createTsconfig === "fallback" &&
					"tsconfig.json (if the framework doesn't create one)",
		].filter(Boolean);
		const notice = uncommittedChangesNotice
			? `${uncommittedChangesNotice} `
			: "";
		const confirmed =
			newProjectFiles.length > 0
				? await context.dialogs.confirm(
						`${notice}Proceed with setup and create ${newProjectFiles.join(" and ")}${scaffold?.createTsconfig === "fallback" ? " and install TypeScript if needed" : ""}?`,
						{ defaultValue: true, fallbackValue: true }
					)
				: await context.dialogs.confirm(`${notice}Proceed with setup?`);
		if (!confirmed) {
			throw new FatalError("Setup cancelled", {
				telemetryMessage: "autoconfig run setup cancelled",
			});
		}
	}

	logger.debug(
		`Running autoconfig with:\n${JSON.stringify(autoConfigDetails, null, 2)}...`
	);

	// Written before the framework's setup, which keeps an existing `cloudflare.config.ts`, as
	// `astro add` does
	const migratedSettings =
		wranglerConfigPath === undefined
			? undefined
			: await migrateWranglerConfig(wranglerConfigPath, {
					// Setup mentions uncommitted changes in its question instead of refusing
					force: true,
					frameworkSettings: dryRunConfigurationResults,
				});

	const { projectPath, packageJson } = autoConfigDetails;
	const packageJsonPath = resolve(projectPath, "package.json");
	if (scaffold?.createPackageJson) {
		const manifest = {
			name: toValidWorkerName(
				autoConfigDetails.workerName
					.trim()
					.toLowerCase()
					.replaceAll(/\s+/g, "-")
			),
			private: true,
			type: "module",
		};
		await writeFile(packageJsonPath, `${JSON.stringify(manifest, null, 2)}\n`, {
			flag: "wx",
		});
	}

	const hasPackageJson =
		packageJson !== undefined || scaffold?.createPackageJson;
	if (hasPackageJson && packageManager.type === "pnpm") {
		await writePnpmBuildApprovals(projectPath);
	}

	if (hasPackageJson) {
		if (target === "cf") {
			const packages = getCfPackagesToInstall(
				packageJson,
				enableTargetCliInstallation,
				scaffold
			);
			const workspaceViteRoot = scaffold?.workspaceVite?.root;
			if (
				packages.length > 0 ||
				(validateViteAfterInstall && !workspaceViteRoot)
			) {
				await installPackages(packageManager.type, packages, {
					cwd: projectPath,
					dev: true,
					isWorkspaceRoot,
				});
			}
			if (
				workspaceViteRoot &&
				needsViteInstall(autoConfigDetails, target, workspaceVite)
			) {
				await installPackages(packageManager.type, [], {
					cwd: workspaceViteRoot,
				});
			}
			if (dryRunConfigurationResults.buildTool === "wrangler") {
				await installWrangler(
					packageManager.type,
					isWorkspaceRoot,
					projectPath
				);
			}
		} else if (enableTargetCliInstallation) {
			await installWrangler(packageManager.type, isWorkspaceRoot);
		}
	}

	if (frameworkPackageInfo && validateViteAfterInstall) {
		autoConfigDetails.framework.validateFrameworkVersion(
			projectPath,
			frameworkPackageInfo,
			context
		);
	}

	const configurationResults =
		setUpFramework && autoConfigDetails.outputDir !== undefined
			? await configureFramework(autoConfigDetails, {
					target,
					outputDir: autoConfigDetails.outputDir,
					projectPath: autoConfigDetails.projectPath,
					workerName: autoConfigDetails.workerName,
					buildCommand: autoConfigDetails.buildCommand,
					isWorkspaceRoot,
					dryRun: false,
					packageManager,
					context,
					wranglerConfig: autoConfigDetails.wranglerConfig,
				})
			: { entrypoint: autoConfigDetails.wranglerConfig?.main };
	const workerConfig = skipCloudflareConfig
		? null
		: mergeWorkerConfig(
				defaultWorkerConfig,
				configurationResults,
				autoConfigDetails
			);

	if (hasPackageJson) {
		const existingPackageJson = JSON.parse(
			readFileSync(packageJsonPath)
		) as PackageJSON;
		const existingScripts = existingPackageJson.scripts ?? {};
		const scriptsToAdd = Object.fromEntries(
			Object.entries(autoConfigSummary.scripts).filter(
				([name]) => target === "wrangler" || !(name in existingScripts)
			)
		);
		autoConfigSummary.scripts = scriptsToAdd;

		if (Object.keys(scriptsToAdd).length > 0) {
			await writeFile(
				packageJsonPath,
				JSON.stringify(
					{
						...existingPackageJson,
						scripts: {
							...existingScripts,
							...scriptsToAdd,
						},
					} satisfies PackageJSON,
					null,
					2
				) + "\n"
			);
		}
		if (
			scaffold?.createTsconfig === "fallback" &&
			!hasProjectDependency(existingPackageJson, "typescript")
		) {
			const typescriptPackage =
				autoConfigDetails.framework.id === "astro"
					? "typescript@^6"
					: "typescript";
			await installPackages(packageManager.type, [typescriptPackage], {
				cwd: projectPath,
				dev: true,
				isWorkspaceRoot,
			});
		}
	}

	if (target === "wrangler") {
		const wranglerConfig = getWranglerConfig(
			workerConfig,
			configurationResults
		);
		if (wranglerConfig !== null) {
			// `saveWranglerJsonc()` reconciles the Node.js compatibility flags itself,
			// once it has merged this with any config already on disk.
			await saveWranglerJsonc(autoConfigDetails.projectPath, wranglerConfig);
		}
	}

	if (target === "cf") {
		if (scaffold?.createTsconfig && !usesTypescript(projectPath)) {
			await saveCloudflareTsconfig(
				projectPath,
				Boolean(workerConfig?.entrypoint)
			);
		} else if (workerConfig?.entrypoint) {
			await saveCloudflareTypesTsconfigUpdate(projectPath, context);
		}
		// Once setup has installed cf, as on a project without a Wrangler config
		if (wranglerConfigPath !== undefined && migratedSettings !== undefined) {
			autoConfigSummary.wranglerMigration = combineMigrationResults(
				migratedSettings,
				await migrateBundler(wranglerConfigPath, {
					bundler: migrationBundler,
					outputDir: autoConfigDetails.outputDir,
				})
			);
		} else if (
			configurationResults.buildTool === "wrangler" &&
			configurationResults.assets?.directory !== undefined
		) {
			await saveWranglerConfigTs(projectPath, {
				assetsDirectory: configurationResults.assets.directory,
			});
		}
	}

	if (scaffold) {
		const gitIgnorePath = resolve(projectPath, ".gitignore");
		if (existsSync(gitIgnorePath) || find.up(".git", { cwd: projectPath })) {
			maybeAppendWranglerToGitIgnoreLikeFile(gitIgnorePath, {
				additionalEntries: [".cloudflare/", "node_modules/"],
			});
		}
	} else {
		maybeAppendWranglerToGitIgnore(projectPath);
	}

	// If the project root is the assets directory, make sure we don't
	// accidentally upload sensitive files or anything a Cloudflare Pages upload
	// would have skipped. Compare the assets directory the generated config uses
	// rather than the detected output directory: frameworks such as Nuxt
	// configure their own build output, and the uploader only reads the
	// `.assetsignore` inside the assets directory. Paths are resolved because the
	// configured directory is relative (e.g. ".") while projectPath is usually
	// absolute.
	const assetsDirectory = configurationResults.assets?.directory;
	if (
		assetsDirectory !== undefined &&
		resolve(autoConfigDetails.projectPath, assetsDirectory) ===
			resolve(autoConfigDetails.projectPath)
	) {
		maybeAppendWranglerToGitIgnoreLikeFile(
			`${autoConfigDetails.projectPath}/.assetsignore`,
			{
				additionalEntries: scaffold
					? getScaffoldedProjectAssetsIgnoreEntries(packageManager.lockFiles)
					: PROJECT_ROOT_ASSETS_IGNORE_ENTRIES,
				requireEnvWildcard: true,
			}
		);

		// In an assets-only project, Pages server code at the root is now excluded
		// from the assets rather than published, but it is not deployed as a
		// Worker either, so say so. With a Worker entrypoint, a root `_worker.js`
		// may be the framework's own build output.
		const pagesServerCode = workerConfig?.entrypoint
			? []
			: ["functions", "_worker.js"].filter((name) =>
					existsSync(resolve(autoConfigDetails.projectPath, name))
				);
		if (pagesServerCode.length > 0) {
			context.logger.warn(
				`${pagesServerCode.map((name) => `\`${name}\``).join(" and ")} in the project root will not be deployed: the project is configured as static assets, so Pages server code is excluded from the upload (via .assetsignore) and is not run. To keep it, migrate it to a Worker: https://developers.cloudflare.com/workers/static-assets/migration-guides/migrate-from-pages/`
			);
		}
	}

	if (target === "cf" && workerConfig !== null) {
		await saveCloudflareConfig(
			projectPath,
			workerConfig,
			!isNextStaticExport(autoConfigDetails)
		);
	}

	// Setup can install missing packages or activate the plugin. Recheck command
	// readiness after those changes, only when a build will actually be executed.
	// A migration that needs manual work leaves a config that throws until its TODOs are resolved
	const buildsProject =
		runBuild &&
		autoConfigSummary.wranglerMigration?.status !== "needs-intervention";
	if (target === "cf" && buildsProject && autoConfigDetails.commandError) {
		const configuredDetails = await getDetailsForAutoConfig({
			projectPath: autoConfigDetails.projectPath,
			target,
			context,
		});
		assertProjectCommandsAvailable(configuredDetails);
		buildCommand =
			configurationResults.buildCommandOverride ??
			configuredDetails.buildCommand ??
			buildCommand;
		if (buildCommand === "vite build" || buildCommand === `${npx} vite build`) {
			const configuredPackageJson = configuredDetails.packageJson;
			buildCommand = getProjectCommand(
				buildCommand,
				packageManager,
				getViteRunner(configuredPackageJson)
					? configuredPackageJson
					: (scaffold?.workspaceVite?.packageJson ?? configuredPackageJson),
				target
			);
		}
		autoConfigSummary.buildCommand = buildCommand;
	}
	if (buildCommand && buildsProject) {
		await context.runCommand(
			buildCommand,
			autoConfigDetails.projectPath,
			"[build]"
		);
	}

	return autoConfigSummary;
}

/** Determines whether cf must install the selected runner or its Vite core before validating the Vite version. */
function needsViteInstall(
	{
		framework,
		packageJson,
		projectPath,
		nodeModulesPaths = [resolve(projectPath, "node_modules")],
	}: AutoConfigDetailsForNonConfiguredProject,
	target: AutoConfigTarget,
	workspaceVite?: WorkspaceVite
): boolean {
	if (target !== "cf" || framework.id !== "vite") {
		return false;
	}
	const runner = getViteRunner(packageJson) ?? workspaceVite?.runner ?? "vite";
	return (
		!resolveViteRunnerExecutable(nodeModulesPaths, runner) ||
		!nodeModulesPaths.some((directory) =>
			existsSync(resolve(directory, "vite", "package.json"))
		)
	);
}

type WorkspaceVite = {
	root: string;
	runner: ViteRunner;
	packageJson: PackageJSON;
};

/** Finds the workspace's runner when the application has not declared its own. */
function getWorkspaceVite(
	{ packageJson, workspaceRoot }: AutoConfigDetailsForNonConfiguredProject,
	target: AutoConfigTarget
): WorkspaceVite | undefined {
	if (target !== "cf" || !workspaceRoot || getViteRunner(packageJson)) {
		return;
	}
	const workspacePackageJson = readWorkspacePackage(workspaceRoot);
	const runner = getViteRunner(workspacePackageJson);
	if (workspacePackageJson && runner) {
		return { root: workspaceRoot, runner, packageJson: workspacePackageJson };
	}
}

type CfProjectScaffold = {
	createPackageJson: boolean;
	createTsconfig?: "required" | "fallback";
	installVite: boolean;
	workspaceVite?: WorkspaceVite;
};

/** Plans the supporting files and local Vite runner when setup generates a Cloudflare config. */
function getCfProjectScaffold(
	{
		packageJson,
		projectPath,
		nodeModulesPaths,
		framework,
		staticSite,
	}: AutoConfigDetailsForNonConfiguredProject,
	workerConfig: WorkerConfig | null,
	{ createsWorkerConfig, buildTool }: ConfigurationResults,
	target: AutoConfigTarget,
	workspaceVite: WorkspaceVite | undefined
): CfProjectScaffold | undefined {
	if (target !== "cf" || (workerConfig === null && !createsWorkerConfig)) {
		return;
	}

	const createPackageJson = packageJson === undefined;
	if (createPackageJson && existsSync(resolve(projectPath, "package.json"))) {
		throw new FatalError(
			"The existing package.json could not be read. Fix it before running autoconfig again.",
			{ telemetryMessage: "autoconfig invalid package json" }
		);
	}
	if (
		workerConfig !== null &&
		packageJson &&
		"type" in packageJson &&
		packageJson.type === "commonjs"
	) {
		throw new FatalError(
			'Cannot generate cloudflare.config.ts in a package with "type": "commonjs". Convert the package to ESM (moving any remaining CommonJS files to .cjs) before running autoconfig again.',
			{ telemetryMessage: "autoconfig commonjs package unsupported" }
		);
	}
	const usesVite = buildTool === "vite";
	return {
		createPackageJson,
		createTsconfig:
			isNextStaticExport({ framework, staticSite }) ||
			usesTypescript(projectPath)
				? undefined
				: createsWorkerConfig
					? "fallback"
					: "required",
		workspaceVite: usesVite ? workspaceVite : undefined,
		installVite:
			usesVite &&
			!createsWorkerConfig &&
			!getViteRunner(packageJson) &&
			!workspaceVite &&
			!resolveViteRunnerExecutable(nodeModulesPaths?.slice(1) ?? [], "vite"),
	};
}

/** Checks whether the project already declares a dependency. */
function hasProjectDependency(
	packageJson: PackageJSON | undefined,
	name: string
): boolean {
	return (
		name in (packageJson?.dependencies ?? {}) ||
		name in (packageJson?.devDependencies ?? {})
	);
}

/** Returns missing tooling dependencies not installed by the framework adapter. */
function getCfPackagesToInstall(
	packageJson: PackageJSON | undefined,
	enableTargetCliInstallation: boolean,
	scaffold: CfProjectScaffold | undefined
): string[] {
	const packages = [];
	if (enableTargetCliInstallation && !hasProjectDependency(packageJson, "cf")) {
		packages.push("cf@latest");
	}
	if (
		scaffold?.createTsconfig === "required" &&
		!hasProjectDependency(packageJson, "typescript")
	) {
		packages.push("typescript");
	}
	if (scaffold?.installVite) {
		packages.push(`vite@${CF_VITE_VERSION_RANGE}`);
	}
	return packages;
}

/**
 * Runs a framework's setup, or the shared static setup when the project uses it.
 *
 * @param details The project's framework, and the static site its settings build, if any
 * @param options The setup options
 * @returns The setup results
 */
function configureFramework(
	details: { framework: Framework; staticSite?: StaticSite },
	options: ConfigurationOptions
): Promise<ConfigurationResults> | ConfigurationResults {
	return usesStaticSetup(details, options.target)
		? (details.framework.configureStaticSite?.(options) ??
				configureStaticSite(options))
		: details.framework.configure(options);
}

function isNextStaticExport({
	framework,
	staticSite,
}: Pick<AutoConfigDetails, "framework" | "staticSite">): boolean {
	return framework?.id === "next" && staticSite !== undefined;
}

/**
 * Whether setup uses the shared static setup. On cf, that's any project whose settings build only
 * static files. On Wrangler, frameworks keep their own setup, so only the static framework uses it.
 *
 * @param details The project's framework, and the static site its settings build, if any
 * @param target The configuration target
 * @returns Whether setup uses the shared static setup
 */
function usesStaticSetup(
	{ framework, staticSite }: { framework: Framework; staticSite?: StaticSite },
	target: AutoConfigTarget
): boolean {
	return target === "cf"
		? staticSite !== undefined
		: framework instanceof Static;
}

/**
 * Applies the common Worker defaults to framework-provided configuration.
 *
 * @param defaultWorkerConfig The common Worker configuration defaults
 * @param results The framework-provided configuration
 * @param details The existing project settings
 * @returns The merged Worker configuration, or `null` when an external tool owns it
 */
function mergeWorkerConfig(
	defaultWorkerConfig: WorkerConfig,
	{
		entrypoint,
		compatibilityFlags,
		assets,
		createsWorkerConfig,
		createsWranglerConfig,
	}: ConfigurationResults,
	{ projectPath, wranglerConfig }: AutoConfigDetails
): WorkerConfig | null {
	if (createsWorkerConfig) {
		return null;
	}
	const { directory: _directory, binding, ...assetsHandling } = assets ?? {};
	const merged: WorkerConfig = {
		...defaultWorkerConfig,
		...(typeof entrypoint === "string" && { entrypoint }),
		...(compatibilityFlags !== undefined && { compatibilityFlags }),
		...(Object.keys(assetsHandling).length > 0 && { assets: assetsHandling }),
		...(binding !== undefined && { env: { [binding]: { type: "assets" } } }),
	};
	// A framework like Qwik writes its own config during setup. Account for it
	// in the preview too, before the file exists.
	if (
		entrypoint &&
		!createsWranglerConfig &&
		!wranglerConfig?.configPath &&
		wranglerConfig?.observability === undefined &&
		!getDirWranglerJsonConfigPath(projectPath) &&
		!existsSync(resolve(projectPath, "cloudflare.config.ts"))
	) {
		merged.observability = {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		};
	}
	return merged;
}

/**
 * Converts framework configuration results into the legacy Wrangler format.
 *
 * @param workerConfig The resolved Worker configuration
 * @param configurationResults The framework configuration results
 * @returns The Wrangler configuration, or `null` when an external tool owns it
 */
function getWranglerConfig(
	workerConfig: WorkerConfig | null,
	configurationResults: ConfigurationResults
): RawConfig | null {
	if (workerConfig === null) {
		return null;
	}

	const parsedConfig = CloudflareConfigSchema.parse({ worker: workerConfig });
	const convertedWranglerConfig = convertToWranglerConfig(parsedConfig);
	const wranglerConfig = ensureNodejsCompatIsEnabled({
		$schema: "node_modules/wrangler/config-schema.json",
		...convertedWranglerConfig,
		...(configurationResults.assets?.directory
			? {
					assets: {
						...convertedWranglerConfig.assets,
						directory: configurationResults.assets.directory,
					},
				}
			: {}),
	});

	return wranglerConfig;
}

/**
 * Given a wrangler config object this function makes sure that Node.js compatibility is enabled.
 *
 * From `NODEJS_COMPAT_DEFAULT_ON_DATE` the config's compatibility date is enough to enable it, and
 * specifying `nodejs_compat` as well is a workerd validation error, so the flag is only added for
 * earlier dates.
 *
 * Either way the function filters out any compatibility flag already present starting with
 * `nodejs_` (e.g. `nodejs_als`), so that a framework-provided flag cannot conflict with this.
 *
 * @param wranglerConfig The target wrangler config object
 * @returns A copy of the config object where Node.js compatibility is assured to be enabled
 */
function ensureNodejsCompatIsEnabled(wranglerConfig: RawConfig): RawConfig {
	const flags = (wranglerConfig.compatibility_flags ?? []).filter(
		(flag) => !flag.startsWith("nodejs_")
	);

	if (!isNodejsCompatDefaultOn(wranglerConfig.compatibility_date)) {
		flags.push("nodejs_compat");
	}

	if (flags.length === 0) {
		const { compatibility_flags: _removed, ...rest } = wranglerConfig;
		return rest;
	}

	return { ...wranglerConfig, compatibility_flags: flags };
}

/**
 * Saves the a wrangler.jsonc file for the current project potentially combining new values to the potential
 * pre-existing wrangler config file generated by the framework's CLI
 *
 * @param projectPath The project's path
 * @param baseWranglerConfig The wrangler config to use
 */
export async function saveWranglerJsonc(
	projectPath: string,
	wranglerConfig: RawConfig
): Promise<void> {
	let existingWranglerConfig: RawConfig = {};

	const wranglerConfigPath = getDirWranglerJsonConfigPath(projectPath);
	if (wranglerConfigPath) {
		const existingContent = await readFile(wranglerConfigPath, "utf8");
		existingWranglerConfig = parseJSONC(
			existingContent,
			wranglerConfigPath
		) as RawConfig;
	}

	// Reconcile the flags against the config that actually gets written. The
	// merge only overrides the keys we generate, so a `nodejs_compat` written by
	// the framework's own scaffolder would otherwise survive next to the
	// compatibility date we write over it — the combination workerd rejects.
	const mergedWranglerConfig = ensureNodejsCompatIsEnabled({
		...existingWranglerConfig,
		...wranglerConfig,
		// The framework CLI may have written its own settings during setup.
		// Preserve the entire block, including opt-outs and export destinations.
		observability:
			existingWranglerConfig.observability ?? wranglerConfig.observability,
	});

	await writeFile(
		resolve(projectPath, "wrangler.jsonc"),
		JSON.stringify(mergedWranglerConfig, null, 2) + "\n"
	);
}

/**
 * Combines the results of the two migration steps, as the `wrangler-to-cf` codemod does.
 *
 * @param settings The result of migrating the Worker settings
 * @param build The result of migrating the build settings
 * @returns One result for both steps
 */
function combineMigrationResults(
	settings: MigrationResult,
	build: MigrationResult
): MigrationResult {
	return {
		...build,
		changedFiles: [
			...new Set([...settings.changedFiles, ...build.changedFiles]),
		],
		followUps: [...settings.followUps, ...build.followUps],
		status: settings.status === "complete" ? build.status : settings.status,
	};
}

/**
 * Writes the Worker configuration used by `cf`, unless the project already has one, such as
 * one migrated from a Wrangler config.
 *
 * @param projectPath The project directory
 * @param workerConfig The Worker configuration to write
 * @param typed Whether to reference cf's exported config type
 */
async function saveCloudflareConfig(
	projectPath: string,
	workerConfig: WorkerConfig,
	typed: boolean
): Promise<void> {
	const configPath = resolve(projectPath, "cloudflare.config.ts");
	if (existsSync(configPath)) {
		return;
	}

	await writeFile(configPath, renderCloudflareConfig(workerConfig, typed));
}

/**
 * Writes the Wrangler build-tool configuration used by `cf`.
 *
 * @param projectPath The project directory
 * @param buildConfig The build-tool configuration to write
 */
async function saveWranglerConfigTs(
	projectPath: string,
	buildConfig: BuildConfig
): Promise<void> {
	await writeFile(
		resolve(projectPath, "wrangler.config.ts"),
		renderWranglerConfigTs(buildConfig)
	);
}

/**
 * Renders a Worker configuration as a `cloudflare.config.ts` module.
 *
 * @param workerConfig The Worker configuration to render
 * @param typed Whether to reference cf's exported config type
 * @returns The configuration module source
 */
function renderCloudflareConfig(
	workerConfig: WorkerConfig,
	typed: boolean
): string {
	// Static directories may have no package.json or local cf installation.
	const declaration = `export default {\n  worker: ${JSON.stringify(workerConfig, null, 2).replaceAll("\n", "\n  ")}\n}`;
	return typed
		? `import type { CloudflareConfig } from "cf/config";\n\n${declaration} satisfies CloudflareConfig;\n`
		: `${declaration};\n`;
}

/**
 * Renders build-tool configuration as a `wrangler.config.ts` module.
 *
 * @param buildConfig The build-tool configuration to render
 * @returns The configuration module source
 */
function renderWranglerConfigTs(buildConfig: BuildConfig): string {
	return `import { defineWranglerConfig } from "wrangler/experimental-config";\n\nexport default defineWranglerConfig(${JSON.stringify(buildConfig, null, 2)});\n`;
}

/**
 * Indents rendered file content for display in the operation summary.
 *
 * @param content The file content to indent
 * @returns The indented content
 */
function indentFileContent(content: string): string {
	return "  " + content.trimEnd().replace(/\n/g, "\n  ");
}

async function getViteMigrationDeployScript(
	deployScript: unknown,
	projectPath: string,
	wranglerConfigPath: string | undefined
): Promise<string | undefined> {
	if (!wranglerConfigPath || typeof deployScript !== "string") {
		return;
	}

	const buildSteps = /^(.+&&\s*)wrangler deploy$/.exec(
		deployScript.trim()
	)?.[1];
	if (!buildSteps) {
		return;
	}

	const defaultConfigPath = findWranglerConfig(projectPath).userConfigPath;
	if (!defaultConfigPath) {
		return;
	}

	try {
		if (
			(await realpath(defaultConfigPath)) ===
			(await realpath(wranglerConfigPath))
		) {
			return `${buildSteps}cf deploy --prebuilt`;
		}
	} catch {
		// The config paths are only needed for the warning.
	}
}

/**
 * Builds a summary of all operations that autoconfig will (or did) perform,
 * including package installation, package.json script updates, configuration
 * creation, and framework-specific configuration.
 *
 * @param autoConfigDetails - The detected project details.
 * @param workerConfig - The resolved Worker configuration.
 * @param configurationResults - The framework configuration results.
 * @param projectCommands - The build, deploy, and version commands for the project.
 * @param enableTargetCliInstallation - Whether to install the selected target CLI package.
 * @param target - The configuration target.
 * @param context - The autoconfig context providing logger and other dependencies.
 * @param packageJsonScriptsOverrides - Optional overrides for package.json script entries.
 * @returns A summary object describing all planned operations.
 */
export async function buildOperationsSummary(
	autoConfigDetails: AutoConfigDetailsForNonConfiguredProject,
	workerConfig: WorkerConfig | null,
	configurationResults: ConfigurationResults,
	projectCommands: {
		build?: string;
		deploy: string;
		version?: string;
	},
	enableTargetCliInstallation: boolean,
	target: AutoConfigTarget,
	context: AutoConfigContext,
	packageJsonScriptsOverrides?: PackageJsonScriptsOverrides
): Promise<AutoConfigSummary> {
	const { logger } = context;
	logger.log("");
	// runAutoConfig lists the migrated files instead
	const migratesWranglerConfig =
		target === "cf" && Boolean(autoConfigDetails.wranglerConfig?.configPath);
	const wranglerConfig =
		target === "wrangler"
			? getWranglerConfig(workerConfig, configurationResults)
			: null;

	const summary: AutoConfigSummary = {
		scripts: {},
		...(target === "wrangler"
			? { wranglerConfig: wranglerConfig ?? undefined }
			: {
					workerConfig: workerConfig ?? undefined,
					buildConfig:
						configurationResults.assets?.directory === undefined
							? undefined
							: { assetsDirectory: configurationResults.assets.directory },
					buildTool: configurationResults.buildTool,
				}),
		outputDir: autoConfigDetails.outputDir,
		frameworkId: autoConfigDetails.framework.id,
		...(autoConfigDetails.staticSite !== undefined &&
			usesStaticSetup(autoConfigDetails, target) && {
				staticSite: autoConfigDetails.staticSite,
			}),
		buildCommand: projectCommands.build,
		deployCommand: projectCommands.deploy,
		versionCommand: projectCommands.version,
	};

	const scaffold = getCfProjectScaffold(
		autoConfigDetails,
		workerConfig,
		configurationResults,
		target,
		getWorkspaceVite(autoConfigDetails, target)
	);
	const workspaceVite = scaffold?.workspaceVite;
	if (scaffold?.createPackageJson) {
		logger.log("📄 Create package.json");
		logger.log("");
	}
	const { packageJson, projectPath } = autoConfigDetails;
	const hasPackageJson =
		packageJson !== undefined || scaffold?.createPackageJson;
	const appPackages =
		hasPackageJson && target === "cf"
			? getCfPackagesToInstall(
					packageJson,
					enableTargetCliInstallation,
					scaffold
				)
			: [];
	const packagesToInstall = new Set(appPackages);
	const viteInstallNeeded =
		hasPackageJson &&
		needsViteInstall(autoConfigDetails, target, workspaceVite);
	if (viteInstallNeeded && !workspaceVite && appPackages.length === 0) {
		logger.log("📦 Install project dependencies");
		logger.log("");
	}
	if (hasPackageJson) {
		if (target === "wrangler" && enableTargetCliInstallation) {
			packagesToInstall.add("wrangler");
		}
		if (configurationResults.buildTool === "vite") {
			packagesToInstall.add(
				target === "cf"
					? `@cloudflare/vite-plugin@${CF_VITE_PLUGIN_VERSION_RANGE}`
					: `@cloudflare/vite-plugin@${WRANGLER_VITE_PLUGIN_VERSION_RANGE}`
			);
		} else if (
			target === "cf" &&
			configurationResults.buildTool === "wrangler"
		) {
			packagesToInstall.add("wrangler");
		}
	}

	if (packagesToInstall.size > 0) {
		logger.log("📦 Install packages:");
		for (const packageName of packagesToInstall) {
			logger.log(` - ${packageName.replace(/@latest$/, "")} (devDependency)`);
		}
		logger.log("");
	}
	if (viteInstallNeeded && workspaceVite) {
		logger.log(
			appPackages.length > 0
				? "📦 Install workspace dependencies if Vite tooling is still missing"
				: "📦 Install workspace dependencies"
		);
		logger.log("");
	}

	if (hasPackageJson && autoConfigDetails.packageManager.type === "pnpm") {
		const approvals = await writePnpmBuildApprovals(
			autoConfigDetails.projectPath,
			{ dryRun: true }
		);
		if (approvals) {
			logger.log(
				`🔨 Allow dependency build scripts in ${relative(autoConfigDetails.projectPath, approvals.workspacePath)}:`
			);
			for (const name of approvals.packages) {
				logger.log(` - ${name}`);
			}
			logger.log("");
		}
	}

	if (hasPackageJson) {
		const existingScripts = packageJson?.scripts ?? {};
		const nextStaticExport = isNextStaticExport(autoConfigDetails);
		const scriptOverrides = packageJsonScriptsOverrides;
		const buildCommandPrefix =
			target === "wrangler" && autoConfigDetails.buildCommand
				? `${autoConfigDetails.buildCommand} && `
				: "";
		if (target === "wrangler" || !("deploy" in existingScripts)) {
			summary.scripts.deploy =
				scriptOverrides?.deploy ?? `${buildCommandPrefix}${target} deploy`;
		} else if (
			nextStaticExport &&
			existingScripts.deploy !== scriptOverrides?.deploy
		) {
			logger.warn(
				`Keeping the existing deploy script. To deploy the Next.js static export, run: ${summary.deployCommand}`
			);
		} else if (configurationResults.buildTool === "vite") {
			const suggestedScript = await getViteMigrationDeployScript(
				existingScripts.deploy,
				projectPath,
				autoConfigDetails.wranglerConfig?.configPath
			);
			if (suggestedScript) {
				logger.warn(
					`Keeping the existing deploy script, which still deploys with Wrangler. To deploy the Vite build with \`cloudflare.config.ts\`, change it to ${JSON.stringify(suggestedScript)}.`
				);
			}
		}
		if (target === "wrangler") {
			summary.scripts.preview =
				scriptOverrides?.preview ?? `${buildCommandPrefix}${target} dev`;
		} else if (scaffold) {
			for (const command of ["dev", "build"]) {
				if (!(command in existingScripts)) {
					summary.scripts[command] =
						`${nextStaticExport ? "next" : "cf"} ${command}`;
				}
			}
		}

		const containsServerSideCode =
			// If there is an entrypoint then we know that there is server side code
			!!workerConfig?.entrypoint;

		if (
			// If there is no server side code, then there is no need to add the cf-typegen script
			containsServerSideCode &&
			(scaffold?.createTsconfig || usesTypescript(projectPath)) &&
			!("cf-typegen" in existingScripts)
		) {
			summary.scripts["cf-typegen"] =
				scriptOverrides?.typegen ??
				(target === "cf" ? "cf workers types" : "wrangler types");
		}

		if (Object.keys(summary.scripts).length > 0) {
			logger.log("📝 Update package.json scripts:");
			for (const [name, script] of Object.entries(summary.scripts)) {
				logger.log(` - "${name}": "${script}"`);
			}
			logger.log("");
		}
	}

	// Projects with Worker code (an entrypoint) get the `cf-typegen` script. Its output in
	// `.cloudflare/types` needs its own `include` entry, since patterns like `**/*` skip dot-directories
	const tsconfigUpdate =
		target === "cf" && workerConfig?.entrypoint
			? getCloudflareTypesTsconfigUpdate(autoConfigDetails.projectPath)
			: undefined;
	if (scaffold?.createTsconfig === "required") {
		logger.log("📄 Create tsconfig.json");
		logger.log("");
	} else if (scaffold?.createTsconfig === "fallback") {
		logger.log(
			"📄 After framework setup, create tsconfig.json and install TypeScript if either is still missing."
		);
		logger.log("");
	} else if (tsconfigUpdate?.type === "update") {
		logger.log("📝 Update tsconfig.json:");
		logger.log(
			` - Add ${JSON.stringify(CLOUDFLARE_TYPES_INCLUDE)} to "include"`
		);
		logger.log("");
	} else if (tsconfigUpdate?.type === "manual") {
		logger.warn(tsconfigUpdate.message);
		logger.log("");
	}

	function logObservabilityNotice() {
		const rate = workerConfig?.observability?.traces?.headSamplingRate;
		if (rate !== undefined) {
			logger.log(
				`After deployment, open Workers Observability to see logs, traces and Issues. Tracing samples ${rate * 100}% of requests on average. Sampling is not a spending cap and usage charges may apply. https://developers.cloudflare.com/workers/observability/`
			);
		}
	}

	// Setup keeps an existing cloudflare.config.ts, such as one cf migrate just wrote
	if (
		target === "cf" &&
		workerConfig &&
		!migratesWranglerConfig &&
		!existsSync(resolve(projectPath, "cloudflare.config.ts"))
	) {
		logger.log("📄 Create cloudflare.config.ts:");
		logger.log(
			indentFileContent(
				renderCloudflareConfig(
					workerConfig,
					!isNextStaticExport(autoConfigDetails)
				)
			)
		);
		logObservabilityNotice();
		logger.log("");
	}

	if (
		target === "cf" &&
		!migratesWranglerConfig &&
		configurationResults.buildTool === "wrangler" &&
		configurationResults.assets?.directory !== undefined
	) {
		logger.log("📄 Create wrangler.config.ts:");
		logger.log(
			indentFileContent(
				renderWranglerConfigTs({
					assetsDirectory: configurationResults.assets.directory,
				})
			)
		);
		logger.log("");
	}

	if (target === "wrangler" && wranglerConfig) {
		const wranglerConfigPath = resolve(
			autoConfigDetails.projectPath,
			"wrangler.jsonc"
		);
		const configExists = existsSync(wranglerConfigPath);
		logger.log(
			configExists ? "📄 Update wrangler.jsonc:" : "📄 Create wrangler.jsonc:"
		);
		logger.log(
			"  " + JSON.stringify(wranglerConfig, null, 2).replace(/\n/g, "\n  ")
		);
		logObservabilityNotice();
		logger.log("");
	}

	if (
		autoConfigDetails.framework &&
		!usesStaticSetup(autoConfigDetails, target) &&
		!autoConfigDetails.framework.isConfigured(autoConfigDetails.projectPath, {
			target,
		})
	) {
		summary.frameworkConfiguration =
			autoConfigDetails.framework.configurationDescription ??
			`Configuring project for ${autoConfigDetails.framework.name}`;

		logger.log(`🛠️  ${summary.frameworkConfiguration}`);
		logger.log("");
	}

	return summary;
}

/**
 * Gets the path to the wrangler config file, in jsonc or json format, if present in a target directory.
 *
 * @param dir The target directory
 * @returns The path to the wrangler config file if present, `undefined` otherwise
 */
function getDirWranglerJsonConfigPath(dir: string): string | undefined {
	const filePathJsonC = resolve(dir, "wrangler.jsonc");
	if (existsSync(filePathJsonC)) {
		return filePathJsonC;
	}

	const filePathJson = resolve(dir, "wrangler.json");
	if (existsSync(filePathJson)) {
		return filePathJson;
	}

	return undefined;
}
