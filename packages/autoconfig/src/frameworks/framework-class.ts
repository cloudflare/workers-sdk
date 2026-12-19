import assert from "node:assert";
import semiver from "semiver";
import { AutoConfigFrameworkConfigurationError } from "../errors";
import { getInstalledPackageVersion } from "./utils/packages";
import type { AutoConfigFrameworkPackageInfo, FrameworkInfo } from ".";
import type { AutoConfigContext, AutoConfigTarget } from "../context";
import type { WranglerConfig } from "../types";
import type { MigrationFollowUp } from "../wrangler-config/types";
import type { WorkerConfig } from "@cloudflare/config";
import type { PackageManager } from "@cloudflare/workers-utils";
import type { PackageJSON } from "@cloudflare/workers-utils";

/** What a project's settings build when they build only static files */
export type StaticSite = {
	/** The directory the settings build into, relative to the project, or `undefined` for the detected one */
	outputDir?: string;
	buildCommand?: string;
};

export type StaticSiteDetectionOptions = {
	target: AutoConfigTarget;
	packageJson: PackageJSON | undefined;
	configured: boolean;
	wranglerMain?: string;
};

export abstract class Framework {
	readonly id: FrameworkInfo["id"];
	readonly name: FrameworkInfo["name"];
	declare readonly env?: Readonly<Record<string, string>>;
	/** Whether this framework's build and development commands accept `--mode`. */
	readonly supportsMode: boolean = false;

	#frameworkVersion: string | undefined;
	get frameworkVersion(): string {
		assert(
			this.#frameworkVersion,
			`The version for ${JSON.stringify(this.name)} is unexpectedly missing`
		);
		return this.#frameworkVersion;
	}

	constructor(frameworkInfo: Pick<FrameworkInfo, "id" | "name">) {
		this.id = frameworkInfo.id;
		this.name = frameworkInfo.name;
	}

	isConfigured(
		_projectPath: string,
		{
			target: _target = "cf",
		}: {
			target?: AutoConfigTarget;
		} = {}
	): boolean {
		return false;
	}

	/**
	 * Finds the static site that the project's settings build, so cf can deploy it without a
	 * Worker. Frameworks read their settings without running the project's config. Detection
	 * calls this once and reports the result as `staticSite` in the details.
	 *
	 * @param _projectPath The path of the project
	 * @param _options The target and project metadata used for detection
	 * @returns `undefined` unless the settings clearly build only static files
	 */
	findStaticSite(
		_projectPath: string,
		_options?: StaticSiteDetectionOptions
	): StaticSite | undefined {
		return undefined;
	}

	abstract configure(
		options: ConfigurationOptions
	): Promise<ConfigurationResults> | ConfigurationResults;

	/** Overrides generic static setup for a site returned by `findStaticSite`. */
	configureStaticSite?(options: ConfigurationOptions): ConfigurationResults;

	configurationDescription?: string;

	/**
	 * Validates the installed framework version against the supported range and
	 * stores it for later access via the `frameworkVersion` getter.
	 * Warns via the context logger if the version exceeds `maximumKnownMajorVersion`.
	 *
	 * @param projectPath - Path to the project root used to resolve the installed version.
	 * @param frameworkPackageInfo - Package metadata including name and version bounds.
	 * @param context - The autoconfig context providing logger and other dependencies.
	 * @throws {AssertionError} If the installed version cannot be determined.
	 * @throws {AutoConfigFrameworkConfigurationError} If the version is below `minimumVersion`.
	 */
	validateFrameworkVersion(
		projectPath: string,
		frameworkPackageInfo: AutoConfigFrameworkPackageInfo,
		context: AutoConfigContext
	) {
		const frameworkVersion = getInstalledPackageVersion(
			frameworkPackageInfo.name,
			projectPath
		);

		assert(
			frameworkVersion,
			`Unable to detect the version of the \`${frameworkPackageInfo.name}\` package`
		);

		if (semiver(frameworkVersion, frameworkPackageInfo.minimumVersion) < 0) {
			throw new AutoConfigFrameworkConfigurationError(
				`The version of ${this.name} used in the project (${JSON.stringify(
					frameworkVersion
				)}) cannot be automatically configured. Please update the ${
					this.name
				} version to at least ${JSON.stringify(
					frameworkPackageInfo.minimumVersion
				)} and try again.`,
				{ telemetryMessage: "autoconfig framework version unsupported" }
			);
		}

		if (
			semiver(frameworkVersion, frameworkPackageInfo.maximumKnownMajorVersion) >
			0
		) {
			context.logger.warn(
				`The version of ${this.name} used in the project (${JSON.stringify(
					frameworkVersion
				)}) is not officially supported, and may fail to correctly configure. Please report any issues to https://github.com/cloudflare/workers-sdk/issues`
			);
		}

		this.#frameworkVersion = frameworkVersion;
	}
}

export type ConfigurationOptions = {
	target: AutoConfigTarget;
	outputDir: string;
	projectPath: string;
	workerName: string;
	/** The command that builds the project, if it has one */
	buildCommand?: string;
	dryRun: boolean;
	packageManager: PackageManager;
	isWorkspaceRoot: boolean;
	context: AutoConfigContext;
	/** The project's Wrangler configuration, for a project that already runs on Workers */
	wranglerConfig?: WranglerConfig;
};

export type PackageJsonScriptsOverrides = {
	preview?: string; // legacy Wrangler preview command, default is `npm run build && wrangler dev`
	deploy?: string; // legacy Wrangler deploy command, default is `npm run build && wrangler deploy`
	typegen?: string; // default is `wrangler types`
};

export type BuildConfig = {
	assetsDirectory?: string;
};

export type ConfigurationResults = {
	/** The tool that cf should delegate build and development commands to. */
	buildTool?: "vite" | "wrangler";
	/**
	 * The Worker's entry point, for a framework whose build has server code, or `null` if the
	 * Worker has none. It replaces the `main` of the project's Wrangler config; without one, setup
	 * keeps `main`.
	 */
	entrypoint?: string | null;
	/** The compatibility flags that the framework needs. */
	compatibilityFlags?: string[];
	/** The static assets settings that the framework's build needs. */
	assets?: Pick<
		NonNullable<WorkerConfig["assets"]>,
		"notFoundHandling" | "htmlHandling"
	> & {
		/** The directory the build writes the assets to, relative to the project */
		directory?: string;
		/** The binding the Worker reads its assets through */
		binding?: string;
	};
	/** Whether the framework doesn't need setup to create the Worker's config, such as when its own setup writes one. */
	createsWorkerConfig?: boolean;
	/** Whether the framework's setup writes a Wrangler config that we extend. */
	createsWranglerConfig?: boolean;
	/** Whether cf deploys the project without `cloudflare.config.ts`, so setup asks before creating it. */
	optionalCloudflareConfig?: boolean;
	/** Manual steps that a migrated Wrangler config needs after the framework's setup, which setup adds to `cloudflare.config.ts` as TODOs. */
	followUps?: MigrationFollowUp[];
	// Scripts to override in the package.json. Most frameworks should not need to do this, as their default detected build command will be sufficient
	packageJsonScriptsOverrides?: PackageJsonScriptsOverrides;
	// Build command to override the standard one (`npm run build` or framework's build command)
	buildCommandOverride?: string;
	// Deploy command to override the standard one (`npx wrangler deploy`)
	deployCommandOverride?: string;
	// Version command to override the standard one (`npx wrangler versions upload`)
	versionCommandOverride?: string;
};
