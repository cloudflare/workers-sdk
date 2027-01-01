import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ensureCleanGitWorktree } from "@cloudflare/cli-shared-helpers/git";
import { parseJSONC, PATH_TO_DEPLOY_CONFIG } from "@cloudflare/workers-utils";
import {
	addMigrationTodos,
	renderCloudflareConfig,
	renderWranglerConfig,
} from "../cloudflare-config/render";
import {
	cleanupMigrationOutputs,
	rewriteMigrationOutput,
	writeMigrationOutputs,
} from "../cloudflare-config/write";
import {
	DependencyInstallError,
	installProjectDependencies,
	planCfDependencyInstallation,
	planVitePluginDependencyUpgrade,
	planWranglerDependencyUpgrade,
} from "../dependencies/install";
import { MINIMUM_WRANGLER_VERSION } from "../dependencies/wrangler-version";
import { fileExists } from "../file-exists";
import {
	CONFIGURATION_DOCS_URL,
	createFollowUp,
	ENVIRONMENTS_DOCS_URL,
} from "../follow-ups";
import { CF_VITE_PLUGIN_VERSION_RANGE } from "../frameworks/utils/vite-plugin-version";
import { convertWranglerBuild, convertWranglerSettings } from "./convert";
import { call } from "./helpers";
import { findSecretFiles, readWranglerConfig } from "./read";
import type { DependencyToInstall } from "../dependencies/install";
import type { ConfigurationResults } from "../frameworks/framework-class";
import type {
	BundlerMigrationOptions,
	ConvertedWranglerSettings,
	MigrationFollowUp,
	MigrationResult,
	OutputObject,
	WranglerConfigMigrationOptions,
} from "./types";
import type { RawConfig } from "@cloudflare/workers-utils/config";

async function assertTargetsDoNotExist(filePaths: string[]): Promise<void> {
	const targetsExist = await Promise.all(filePaths.map(fileExists));
	const existingTarget = filePaths.find((_, index) => targetsExist[index]);
	if (existingTarget === undefined) {
		return;
	}

	throw new Error(
		`Cannot migrate because ${existingTarget} already exists. Inspect and finish the existing migration; it will not be overwritten. Automated agents should read its TODOs and ask the user about unresolved choices.`
	);
}

function formatDependencies(packages: string[]): string {
	const formatted = packages.map((packageName) => `\`${packageName}\``);
	if (formatted.length < 3) {
		return formatted.join(" and ");
	}
	return `${formatted.slice(0, -1).join(", ")} and ${formatted.at(-1)}`;
}

function getMigrationStatus(
	followUps: MigrationFollowUp[]
): MigrationResult["status"] {
	return followUps.some(({ blocking }) => blocking)
		? "needs-intervention"
		: "complete";
}

/** Whether a Wrangler `main` value names an entry point. */
function isEntrypoint(main: unknown): boolean {
	return typeof main === "string" && main !== "";
}

/** Whether a Wrangler `assets.directory` value names a directory. */
function isAssetsDirectory(directory: unknown): boolean {
	return typeof directory === "string" && directory !== "";
}

/** The Wrangler config file names Wrangler discovers, in the order it looks for them. */
const DISCOVERED_WRANGLER_CONFIG_NAMES = [
	"wrangler.json",
	"wrangler.jsonc",
	"wrangler.toml",
];

/**
 * Whether Wrangler would apply the deploy redirect next to a Wrangler config: only when it
 * discovers that config itself, rather than being given it with `--config`.
 *
 * @param configPath Absolute path to the Wrangler config being migrated.
 *
 * @returns Whether the config is the one Wrangler discovers in its directory.
 */
async function isDiscoveredWranglerConfig(
	configPath: string
): Promise<boolean> {
	const directory = path.dirname(configPath);
	for (const name of DISCOVERED_WRANGLER_CONFIG_NAMES) {
		if (await fileExists(path.join(directory, name))) {
			return path.basename(configPath) === name;
		}
	}
	return false;
}

/**
 * Whether a path is inside a directory, not the directory itself.
 *
 * @param directory The directory.
 * @param filePath The path to check.
 *
 * @returns Whether `filePath` is inside `directory`.
 */
function isInsideDirectory(directory: string, filePath: string): boolean {
	const relativePath = path.relative(directory, filePath);
	return (
		relativePath !== "" &&
		relativePath !== ".." &&
		!relativePath.startsWith(`..${path.sep}`) &&
		!path.isAbsolute(relativePath)
	);
}

/** The named environment a generated Wrangler config was built for, if any. */
function getTargetEnvironment(
	generatedConfig: RawConfig | undefined
): string | undefined {
	const { targetEnvironment } = (generatedConfig ?? {}) as {
		targetEnvironment?: unknown;
	};
	return typeof targetEnvironment === "string" && targetEnvironment !== ""
		? targetEnvironment
		: undefined;
}

/**
 * Reads the Wrangler config a deploy redirect (`.wrangler/deploy/config.json`) points at.
 * It only follows a path inside the project, such as a framework build writes, so it never
 * opens a file elsewhere, such as on a network share.
 *
 * @param projectDirectory The directory of the Wrangler config being migrated.
 *
 * @returns Whether a redirect exists, and the config it points at, if it can be read.
 */
async function readDeployRedirect(
	projectDirectory: string
): Promise<{ exists: boolean; generatedConfig?: RawConfig }> {
	const redirectPath = path.join(projectDirectory, PATH_TO_DEPLOY_CONFIG);
	let contents: string;
	try {
		contents = await readFile(redirectPath, "utf8");
	} catch (error) {
		if (
			error instanceof Error &&
			"code" in error &&
			(error.code === "ENOENT" ||
				error.code === "ENOTDIR" ||
				error.code === "EISDIR")
		) {
			return { exists: false };
		}
		// A redirect that exists but can't be read, such as for lack of permission, tells us
		// nothing about what the build generates.
		return { exists: true };
	}

	try {
		const { configPath } = parseJSONC(contents, redirectPath) as {
			configPath?: unknown;
		};
		if (typeof configPath !== "string") {
			return { exists: true };
		}
		const generatedConfigPath = path.resolve(
			path.dirname(redirectPath),
			configPath
		);
		// Checked before resolving symlinks too, so that a path elsewhere is never touched.
		if (!isInsideDirectory(projectDirectory, generatedConfigPath)) {
			return { exists: true };
		}
		const [realProjectDirectory, realGeneratedConfigPath] = await Promise.all([
			realpath(projectDirectory),
			realpath(generatedConfigPath),
		]);
		if (!isInsideDirectory(realProjectDirectory, realGeneratedConfigPath)) {
			return { exists: true };
		}
		return {
			exists: true,
			generatedConfig: readWranglerConfig(realGeneratedConfigPath),
		};
	} catch {
		// A redirect that can't be followed, such as one left over after its build output
		// was removed, tells us nothing about what the build generates.
		return { exists: true };
	}
}

/**
 * Returns follow-ups for a Wrangler config that relies on a deploy redirect
 * (`.wrangler/deploy/config.json`), such as a framework build writes, for its entry point
 * or assets directory. Wrangler follows that redirect to the generated config, but cf
 * doesn't, so the migrated configuration would leave them out.
 *
 * @param configPath Absolute path to the Wrangler config being migrated.
 * @param rawConfig The parsed Wrangler config.
 *
 * @returns The follow-ups, if any are needed.
 */
async function getDeployRedirectFollowUps(
	configPath: string,
	rawConfig: RawConfig
): Promise<MigrationFollowUp[]> {
	if (!(await isDiscoveredWranglerConfig(configPath))) {
		return [];
	}
	const redirect = await readDeployRedirect(path.dirname(configPath));
	if (!redirect.exists) {
		return [];
	}

	const { generatedConfig } = redirect;
	// A generated config built for a named environment is compared with that environment,
	// which inherits the top-level entry point and assets.
	const targetEnvironment = getTargetEnvironment(generatedConfig);
	const environment = targetEnvironment
		? (rawConfig.env?.[targetEnvironment] as RawConfig | undefined)
		: undefined;
	const hasEntrypoint =
		isEntrypoint(environment?.main) ||
		(environment?.main === undefined && isEntrypoint(rawConfig.main));
	const hasAssetsDirectory =
		isAssetsDirectory(environment?.assets?.directory) ||
		(environment?.assets === undefined &&
			isAssetsDirectory(rawConfig.assets?.directory));

	const followUps: MigrationFollowUp[] = [];
	// Wrangler applies a redirect built for a named environment even without `--env`, but
	// `cf build` builds the top level unless a mode is selected.
	if (
		targetEnvironment &&
		(hasEntrypoint || hasAssetsDirectory) &&
		!isEntrypoint(rawConfig.main) &&
		!isAssetsDirectory(rawConfig.assets?.directory)
	) {
		followUps.push(
			createFollowUp(
				"deploy-redirect-default-mode",
				`Wrangler builds the \`${targetEnvironment}\` environment by default through the \`${PATH_TO_DEPLOY_CONFIG}\` redirect, but the top level of the Wrangler config has no entry point or assets directory, so \`cf build\` without \`--mode ${targetEnvironment}\` has nothing to build. Run \`cf build --mode ${targetEnvironment}\`, or set a top-level entry point or assets directory.`,
				{ blocking: false, docsUrl: ENVIRONMENTS_DOCS_URL }
			)
		);
	}

	// Without a readable generated config, only flag a config `cf build` can't build at all.
	const missingEntrypoint =
		!hasEntrypoint &&
		(generatedConfig
			? isEntrypoint(generatedConfig.main)
			: !hasAssetsDirectory);
	const missingAssetsDirectory =
		!hasAssetsDirectory &&
		(generatedConfig
			? isAssetsDirectory(generatedConfig.assets?.directory)
			: !hasEntrypoint);
	if (!missingEntrypoint && !missingAssetsDirectory) {
		return followUps;
	}

	const missing = [
		...(missingEntrypoint ? ["entry point"] : []),
		...(missingAssetsDirectory ? ["assets directory"] : []),
	].join(" or ");
	const mode = targetEnvironment
		? ` for the \`${targetEnvironment}\` mode`
		: "";
	// A plain object applies to every mode, so a setting for one mode needs a function.
	const wranglerConfigExample = targetEnvironment
		? `export default (ctx) => (ctx.mode === "${targetEnvironment}" ? { assetsDirectory: "<directory>" } : {});`
		: 'export default { assetsDirectory: "<directory>" };';
	const settings = [
		...(missingEntrypoint
			? [`\`worker.entrypoint\`${mode} in cloudflare.config.ts`]
			: []),
		...(missingAssetsDirectory
			? [
					`\`assetsDirectory\`${mode} in wrangler.config.ts (if there is none, create it as \`${wranglerConfigExample}\`)`,
				]
			: []),
	].join(" and ");
	const where = targetEnvironment
		? `The Wrangler config has no ${missing} for the \`${targetEnvironment}\` environment`
		: `The Wrangler config has no ${missing}`;
	const buildFailure =
		hasEntrypoint || hasAssetsDirectory
			? ""
			: ', so `cf build` fails with "Missing entry-point to Worker script or to assets directory"';

	followUps.push(
		createFollowUp(
			"deploy-redirect-entrypoint",
			`${where}. Wrangler may be taking it from the \`${PATH_TO_DEPLOY_CONFIG}\` redirect that a framework build writes, but cf does not follow that redirect${buildFailure}. Run the framework build if its output is missing, then set ${settings} to what it generates, as paths relative to this project rather than to the generated config.`,
			{ docsUrl: CONFIGURATION_DOCS_URL }
		)
	);
	return followUps;
}

/**
 * Adds blocking follow-ups to the TODO list in `cloudflare.config.ts`. If the file can't be
 * updated, the generated files are removed so they aren't used without their TODOs.
 *
 * @param cloudflareConfigPath The `cloudflare.config.ts` written by {@link migrateWranglerConfig}.
 * @param followUps The follow-ups to add.
 * @param createdFiles The other files this migration step created.
 */
async function addTodosToCloudflareConfig(
	cloudflareConfigPath: string,
	followUps: MigrationFollowUp[],
	createdFiles: Iterable<string>
): Promise<void> {
	if (!followUps.some(({ blocking }) => blocking)) {
		return;
	}

	try {
		const cloudflareConfig = await readFile(cloudflareConfigPath, "utf8");
		await rewriteMigrationOutput(
			cloudflareConfigPath,
			addMigrationTodos(cloudflareConfig, followUps)
		);
	} catch (error) {
		await cleanupMigrationOutputs(
			[cloudflareConfigPath, ...createdFiles],
			error
		);
	}
}

/**
 * Finds the `worker` object of a branch of a migrated config.
 *
 * @param config The branch's config, if it has one
 * @returns The `worker` object, if the branch sets one
 */
function getWorkerObject(
	config: OutputObject | undefined
): OutputObject | undefined {
	const worker = config?.properties.find(({ key }) => key === "worker")?.value;
	return typeof worker === "object" &&
		worker !== null &&
		!Array.isArray(worker) &&
		worker.kind === "object"
		? worker
		: undefined;
}

/**
 * Applies the framework's settings to each Worker of a migrated config: the default Worker, its
 * preview, and each environment and its preview. The framework's entry point replaces the
 * Wrangler `main` wherever it's inherited; an environment with its own keeps it. Its other
 * settings fill in what a Worker doesn't set. Each Worker already holds the settings it
 * inherits, so this follows Wrangler's inheritance.
 *
 * @param converted The converted Worker settings to update
 * @param results What the framework's setup returned
 * @param configDirectory The folder of the Wrangler config, which its `main` is relative to
 */
function applyFrameworkSettings(
	converted: ConvertedWranglerSettings,
	{ entrypoint, compatibilityFlags, assets }: ConfigurationResults,
	configDirectory: string
): void {
	const workers = [
		converted.base.config,
		converted.base.previewConfig,
		...[...converted.environments.values()].flatMap(
			({ config, previewConfig }) => [config, previewConfig]
		),
	]
		.map(getWorkerObject)
		.filter((worker) => worker !== undefined);
	const wranglerEntrypoint = getWorkerObject(
		converted.base.config
	)?.properties.find(({ key }) => key === "entrypoint")?.value;
	// A framework that returns the Wrangler `main`, however it writes the path, changes nothing
	const changesEntrypoint =
		entrypoint !== undefined &&
		(typeof entrypoint === "string" && typeof wranglerEntrypoint === "string"
			? path.resolve(configDirectory, entrypoint) !==
				path.resolve(configDirectory, wranglerEntrypoint)
			: (entrypoint ?? undefined) !== wranglerEntrypoint);
	const { directory: _directory, binding, ...assetsHandling } = assets ?? {};
	for (const worker of workers) {
		const index = worker.properties.findIndex(
			({ key }) => key === "entrypoint"
		);
		const current = worker.properties[index];
		// A Worker with its own `main` runs custom code, so it keeps it
		if (
			changesEntrypoint &&
			(current === undefined ||
				isDeepStrictEqual(current.value, wranglerEntrypoint))
		) {
			if (entrypoint === null) {
				if (current) {
					worker.properties.splice(index, 1);
				}
			} else if (current) {
				current.value = entrypoint;
			} else {
				worker.properties.push({ key: "entrypoint", value: entrypoint });
			}
		}

		if (compatibilityFlags !== undefined) {
			const flags = worker.properties.find(
				({ key }) => key === "compatibilityFlags"
			);
			if (!flags) {
				worker.properties.push({
					key: "compatibilityFlags",
					value: [...compatibilityFlags],
				});
			} else if (Array.isArray(flags.value)) {
				const values = flags.value;
				values.push(
					...compatibilityFlags.filter((flag) => !values.includes(flag))
				);
			}
		}

		const handling = Object.entries(assetsHandling).filter(
			([, value]) => value !== undefined
		);
		if (handling.length > 0) {
			const runtimeAssets = getObjectProperty(worker, "assets");
			for (const [key, value] of handling) {
				if (
					!runtimeAssets.properties.some((property) => property.key === key)
				) {
					runtimeAssets.properties.push({ key, value });
				}
			}
		}

		if (binding !== undefined) {
			const env = getObjectProperty(worker, "env");
			// A Worker has one assets binding, so one the Wrangler config names already serves it
			const hasAssetsBinding = env.properties.some(
				({ key, value }) =>
					key === binding ||
					(typeof value === "object" &&
						value !== null &&
						!Array.isArray(value) &&
						value.kind === "call" &&
						value.callee === "bindings.assets")
			);
			if (!hasAssetsBinding) {
				env.properties.push({ key: binding, value: call("bindings.assets") });
				converted.imports.add("bindings");
			}
		}
	}
}

/**
 * Finds an object setting of a Worker, adding an empty one if the Worker doesn't set it.
 *
 * @param worker The Worker's settings
 * @param key The setting's key
 * @returns The setting's object
 */
function getObjectProperty(worker: OutputObject, key: string): OutputObject {
	const value = worker.properties.find(
		(property) => property.key === key
	)?.value;
	if (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		value.kind === "object"
	) {
		return value;
	}
	const object: OutputObject = { kind: "object", properties: [] };
	worker.properties.push({ key, value: object });
	return object;
}

/**
 * Migrates the Worker settings of one exact Wrangler configuration file to a
 * `cloudflare.config.ts` next to it. Build settings depend on the bundler, so
 * {@link migrateBundler} migrates them afterwards.
 *
 * @param configPath Path to a Wrangler JSON, JSONC, or TOML configuration file.
 * @param options Write-safety controls, including the Git worktree check, and the framework's
 *   settings for the migrated config.
 *
 * @returns The generated file path and any follow-up work left for the caller.
 */
export async function migrateWranglerConfig(
	configPath: string,
	options: WranglerConfigMigrationOptions = {}
): Promise<MigrationResult> {
	const { dryRun = false, force = false, frameworkSettings } = options;
	const absoluteConfigPath = path.resolve(configPath);
	const projectDirectory = path.dirname(absoluteConfigPath);
	const cloudflareConfigPath = path.join(
		projectDirectory,
		"cloudflare.config.ts"
	);

	await assertTargetsDoNotExist([cloudflareConfigPath]);
	if (!dryRun) {
		await ensureCleanGitWorktree(projectDirectory, force);
	}

	const [rawConfig, secretFiles] = await Promise.all([
		readWranglerConfig(absoluteConfigPath),
		findSecretFiles(projectDirectory),
	]);
	const settings = convertWranglerSettings(rawConfig, secretFiles);
	if (frameworkSettings) {
		applyFrameworkSettings(settings, frameworkSettings, projectDirectory);
	}
	// The converted settings render their own TODOs; the framework's join the list above the config
	const todos = frameworkSettings?.followUps ?? [];
	if (!dryRun) {
		await writeMigrationOutputs(
			new Map([
				[
					cloudflareConfigPath,
					addMigrationTodos(renderCloudflareConfig(settings), todos),
				],
			])
		);
	}

	const followUps = [...settings.followUps, ...todos];
	return {
		changedFiles: ["cloudflare.config.ts"],
		followUps,
		requiresInstall: false,
		status: getMigrationStatus(followUps),
	};
}

/**
 * Migrates the build settings of one exact Wrangler configuration file for a bundler, once
 * {@link migrateWranglerConfig} has written `cloudflare.config.ts`, and installs the packages
 * the migrated project needs. With Wrangler, the settings go to `wrangler.config.ts`; with
 * Vite, the ones it doesn't carry over become follow-ups. Blocking follow-ups are added to
 * the TODO list in `cloudflare.config.ts`.
 *
 * @param configPath Path to a Wrangler JSON, JSONC, or TOML configuration file.
 * @param options Optional bundler selection and write-safety controls.
 *
 * @returns Changed file paths and any follow-up work left for the caller.
 */
export async function migrateBundler(
	configPath: string,
	options: BundlerMigrationOptions = {}
): Promise<MigrationResult> {
	const {
		bundler = "vite",
		dryRun = false,
		installDependencies = true,
		outputDir,
	} = options;
	if (bundler !== "vite" && bundler !== "wrangler") {
		throw new Error(
			`Unsupported bundler "${String(bundler)}". Expected "vite" or "wrangler".`
		);
	}

	const absoluteConfigPath = path.resolve(configPath);
	const projectDirectory = path.dirname(absoluteConfigPath);
	const cloudflareConfigPath = path.join(
		projectDirectory,
		"cloudflare.config.ts"
	);

	const rawConfig = readWranglerConfig(absoluteConfigPath);
	const build = convertWranglerBuild(rawConfig, bundler, outputDir);
	const followUps = [...build.followUps];
	if (bundler === "wrangler") {
		followUps.push(
			...(await getDeployRedirectFollowUps(absoluteConfigPath, rawConfig))
		);
	}
	const wranglerConfig = renderWranglerConfig(build);
	const [cfDepPlan, wranglerDepPlan, vitePluginDepPlan] = await Promise.all([
		planCfDependencyInstallation(projectDirectory),
		planWranglerDependencyUpgrade(projectDirectory, wranglerConfig !== null),
		planVitePluginDependencyUpgrade(projectDirectory, bundler),
	]);
	const missingManifestPackages = formatDependencies([
		"cf@latest",
		...(bundler === "vite"
			? [`@cloudflare/vite-plugin@${CF_VITE_PLUGIN_VERSION_RANGE}`]
			: []),
	]);
	const dependenciesToInstall: DependencyToInstall[] = [];
	if (cfDepPlan.action === "install") {
		dependenciesToInstall.push({ dev: true, name: "cf", version: "latest" });
	}
	if (vitePluginDepPlan.action === "install") {
		dependenciesToInstall.push(vitePluginDepPlan.dependency);
	}
	if (wranglerDepPlan.action === "install") {
		dependenciesToInstall.push(wranglerDepPlan.dependency);
	}
	const dependencyNames = formatDependencies(
		dependenciesToInstall
			.filter(({ name }) => name !== "wrangler")
			.map(({ name, version }) => `${name}@${version}`)
	);
	if (cfDepPlan.action === "missing-manifest") {
		followUps.push(
			createFollowUp(
				"cf-install-missing-manifest",
				`No package.json was found. Create or locate the package that owns this Worker, then install ${missingManifestPackages} as dev dependencies before using the generated configuration.`
			)
		);
	}
	if (cfDepPlan.action === "skipped-ancestor-package") {
		followUps.push(
			createFollowUp(
				"cf-install-skipped",
				`An ancestor package.json was found, but it was not modified because it may belong to another project. Install ${missingManifestPackages} as dev dependencies in the package that owns this Worker.`
			)
		);
	}
	if (installDependencies && cfDepPlan.action === "unreadable-manifest") {
		const reason = cfDepPlan.reason
			? ` Package manifest error: ${cfDepPlan.reason}`
			: "";
		followUps.push(
			createFollowUp(
				"cf-install-failed",
				`The local package.json could not be read, so migration dependencies could not be installed automatically. Resolve the reported package.json error, then install ${missingManifestPackages} before using the generated configuration.${reason}`
			)
		);
	}
	if (
		!installDependencies &&
		(cfDepPlan.action === "install" ||
			cfDepPlan.action === "unreadable-manifest" ||
			vitePluginDepPlan.action === "install")
	) {
		followUps.push(
			createFollowUp(
				cfDepPlan.action === "install" ||
					cfDepPlan.action === "unreadable-manifest"
					? "cf-install-disabled"
					: "vite-plugin-install-disabled",
				`Automatic dependency installation was disabled. Install ${cfDepPlan.action === "unreadable-manifest" ? missingManifestPackages : dependencyNames} before using the generated configuration.`
			)
		);
	}
	if (wranglerDepPlan.action === "manual") {
		const instruction =
			wranglerDepPlan.workspaceDependency === "incompatible"
				? "Update the workspace Wrangler package and its lockfile while preserving the workspace dependency."
				: wranglerDepPlan.workspaceDependency === "unverified"
					? "Verify the workspace Wrangler package version and install workspace dependencies. Update the package and lockfile if needed while preserving the workspace dependency."
					: "Add `wrangler@latest` to the package that owns this Worker and update its lockfile.";
		followUps.push(
			createFollowUp(
				"wrangler-upgrade-manual",
				`The generated wrangler.config.ts requires Wrangler ${MINIMUM_WRANGLER_VERSION} or newer. ${instruction}`
			)
		);
	}
	if (vitePluginDepPlan.action === "manual") {
		const instruction =
			vitePluginDepPlan.managedDependency === "incompatible"
				? "Update the project-managed plugin to a compatible version and refresh its lockfile while preserving the dependency specifier."
				: "Install dependencies and verify that the project-managed plugin resolves to a compatible version. If needed, update it and refresh the lockfile while preserving the dependency specifier.";
		followUps.push(
			createFollowUp(
				"vite-plugin-upgrade-manual",
				`The Vite migration requires @cloudflare/vite-plugin ${CF_VITE_PLUGIN_VERSION_RANGE}. ${instruction}`
			)
		);
	}
	if (!installDependencies && wranglerDepPlan.action === "install") {
		followUps.push(
			createFollowUp(
				"wrangler-upgrade-disabled",
				"Automatic dependency installation was disabled. Install `wrangler@latest` with your package manager before using the generated configuration."
			)
		);
	}

	const outputs = new Map<string, string>();
	if (wranglerConfig) {
		outputs.set(
			path.join(projectDirectory, "wrangler.config.ts"),
			wranglerConfig
		);
	}
	const changedFiles = [
		...outputs.keys(),
		...(followUps.some(({ blocking }) => blocking)
			? [cloudflareConfigPath]
			: []),
	];
	let requiresInstall =
		cfDepPlan.action !== "already-installed" ||
		wranglerDepPlan.action !== "none" ||
		vitePluginDepPlan.action !== "none";

	await assertTargetsDoNotExist(Array.from(outputs.keys()));

	if (!dryRun) {
		await writeMigrationOutputs(outputs);
		await addTodosToCloudflareConfig(
			cloudflareConfigPath,
			followUps,
			outputs.keys()
		);
	}
	if (installDependencies && dependenciesToInstall.length > 0) {
		let dependencyFollowUp: MigrationFollowUp | undefined;
		try {
			const installResult = await installProjectDependencies(
				projectDirectory,
				dependenciesToInstall,
				{ dryRun }
			);
			changedFiles.push(...installResult.changedFiles);
			requiresInstall =
				installResult.requiresInstall ||
				wranglerDepPlan.action === "manual" ||
				vitePluginDepPlan.action === "manual";
		} catch (error) {
			if (dryRun) {
				throw error;
			}
			const pendingDependencies =
				error instanceof DependencyInstallError
					? error.pendingDependencies
					: dependenciesToInstall;
			if (error instanceof DependencyInstallError) {
				changedFiles.push(...error.changedFiles);
			}
			const reason =
				error instanceof Error ? ` Installation failed: ${error.message}` : "";
			const packageNames = formatDependencies(
				pendingDependencies.map(({ name }) => name)
			);
			const packageSpecifiers = formatDependencies(
				pendingDependencies.map(({ name, version }) => `${name}@${version}`)
			);
			dependencyFollowUp = createFollowUp(
				pendingDependencies.some(({ name }) => name === "cf")
					? "cf-install-failed"
					: pendingDependencies.some(({ name }) => name === "wrangler")
						? "wrangler-upgrade-failed"
						: "vite-plugin-install-failed",
				`The generated configuration was written, but ${packageNames} could not be installed automatically. Install ${packageSpecifiers} with your package manager before using it.${reason}`
			);
			requiresInstall = true;
		}

		if (dependencyFollowUp) {
			followUps.push(dependencyFollowUp);
			if (!changedFiles.includes(cloudflareConfigPath)) {
				changedFiles.push(cloudflareConfigPath);
			}
			await addTodosToCloudflareConfig(
				cloudflareConfigPath,
				[dependencyFollowUp],
				outputs.keys()
			);
		}
	}

	return {
		changedFiles: changedFiles.map((filePath) =>
			path.relative(projectDirectory, filePath)
		),
		followUps,
		requiresInstall,
		status: getMigrationStatus(followUps),
	};
}
