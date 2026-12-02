import type { AutoConfigContext, AutoConfigTarget } from "./context";
import type { Framework } from "./frameworks/framework-class";
import type { BuildConfig, StaticSite } from "./frameworks/framework-class";
import type {
	MigrationBundler,
	MigrationResult,
} from "./wrangler-config/types";
import type { WorkerConfig } from "@cloudflare/config";
import type { PackageManager } from "@cloudflare/workers-utils";
import type { PackageJSON } from "@cloudflare/workers-utils";
import type { RawConfig } from "@cloudflare/workers-utils/config";

/** Makes the specified keys of T optional. */
type Optional<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

/** Why detected project commands cannot currently be executed. */
export type AutoConfigCommandError = {
	code:
		| "vite-plugin-not-installed"
		| "vite-plugin-incompatible"
		| "vite-tool-not-installed";
	message: string;
};

/** A Wrangler configuration as written in its file, with the file's path */
export type WranglerConfig = RawConfig & { configPath?: string };

type AutoConfigDetailsBase = {
	/** The name of the worker */
	workerName: string;
	/** The path to the project (defaults to cwd) */
	projectPath: string;
	/** The content of the project's package.json file (if any) */
	packageJson?: PackageJSON;
	/** Whether the project is already configured (no autoconfig required) */
	configured: boolean;
	/** Details about the detected framework. It can be a JS framework or 'Static' if no actual JS framework is used. */
	framework: Framework;
	/** The dev command used to run the project locally (if any) */
	devCommand?: string;
	/** The build command used to build the project (if any) */
	buildCommand?: string;
	/** Command readiness failure. Detection succeeds; execution must validate this field. */
	commandError?: AutoConfigCommandError;
	/** Why the detected build path cannot produce Build Output for cf. */
	cfBuildError?: string;
	/** Application and enclosing workspace node_modules directories, nearest first. */
	nodeModulesPaths?: readonly string[];
	/** Root of the validated enclosing workspace, if any. */
	workspaceRoot?: string;
	/** Environment required when running the detected dev or build commands. */
	env?: Readonly<Record<string, string>>;
	/** The output directory (if no framework is used, points to the raw asset files) */
	outputDir: string;
	/** What the project's settings build, when they build only static files */
	staticSite?: StaticSite;
	/** The detected package manager for the project */
	packageManager: PackageManager;
	/** Whether the current path is at the root of a workspace */
	isWorkspaceRoot?: boolean;
	/** The project's Wrangler configuration (if any) */
	wranglerConfig?: WranglerConfig;
};

export type AutoConfigDetailsForConfiguredProject = Optional<
	AutoConfigDetailsBase,
	// A configured project still reports the framework and output directory that AutoConfig
	// detects, but either may be missing, since the project doesn't need setting up
	"framework" | "outputDir"
> & {
	configured: true;
};

export type AutoConfigDetailsForNonConfiguredProject = Optional<
	AutoConfigDetailsBase,
	// A Wrangler project without a framework can serve a Worker without static assets
	"outputDir"
> & {
	configured: false;
};

export type AutoConfigDetails =
	| AutoConfigDetailsForConfiguredProject
	| AutoConfigDetailsForNonConfiguredProject;

export type AutoConfigOptions = {
	/** The configuration target, defaults to cf. */
	target?: AutoConfigTarget;
	/** The autoconfig context providing logger, dialogs, and other dependencies. */
	context: AutoConfigContext;
	/** Whether to run autoconfig without actually applying any filesystem modification (default: false) */
	dryRun?: boolean;
	/**
	 * Whether the build command should be run (default: true)
	 *
	 * Note: When `dryRun` is `true` the build command is never run.
	 */
	runBuild?: boolean;
	/**
	 * Whether the confirmation prompts should be skipped (default: false)
	 *
	 * Prompts are also skipped in dry runs and when targeting cf in CI or other
	 * non-interactive environments.
	 */
	skipConfirmations?: boolean;
	/**
	 * Whether to install the selected target CLI during autoconfig.
	 */
	enableTargetCliInstallation?: boolean;
	/** The bundler for a migrated Wrangler project whose framework setup doesn't require one. */
	bundler?: MigrationBundler;
	/** Whether setup requires a clean Git worktree before changing anything (default: false) */
	requireCleanGitWorktree?: boolean;
};

export type AutoConfigSummary = {
	scripts: Record<string, string>;
	workerConfig?: WorkerConfig;
	buildConfig?: BuildConfig;
	/** The tool the framework's setup chose for cf to build the project with. */
	buildTool?: "vite" | "wrangler";
	wranglerConfig?: RawConfig;
	frameworkConfiguration?: string;
	outputDir?: string;
	frameworkId?: string;
	/** The framework's static-site detection result, when setup uses it. */
	staticSite?: StaticSite;
	buildCommand?: string;
	deployCommand?: string;
	versionCommand?: string;
	/** The migration of the project's Wrangler config to `cloudflare.config.ts`, on cf */
	wranglerMigration?: MigrationResult;
};
