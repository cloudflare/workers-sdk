import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { getInstalledPackageVersion } from "@cloudflare/workers-utils";
import semiver from "semiver";
import { intersects, validRange } from "semver";
import { AutoConfigFrameworkConfigurationError } from "../errors";
import { Framework } from "./framework-class";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";
import type { PackageJSON } from "@cloudflare/workers-utils";

// vinext does not support Next.js versions before 16, so those projects keep using OpenNext.
// Later majors also use vinext rather than falling back to OpenNext, whose output cf does not deploy.
const VINEXT_MINIMUM_NEXT_VERSION = "16.0.0";

// `--name` requires vinext 1.2.0 or later
const VINEXT_PACKAGE = "vinext@^1.4.6";

const OPENNEXT_CONFIGURATION_DESCRIPTION =
	"Configuring project for Next.js with OpenNext by running `@opennextjs/cloudflare migrate`";
const VINEXT_CONFIGURATION_DESCRIPTION =
	"Configuring project for Next.js with vinext by running `vinext init`";

export const OPENNEXT_BUILD_ERROR =
	"OpenNext builds a Worker but does not emit the Build Output v1 required by cf. Use Wrangler with OpenNext to set up and deploy this project: https://developers.cloudflare.com/workers/framework-guides/web-apps/nextjs/";

function supportsVinext(nextVersion: string): boolean {
	return semiver(nextVersion, VINEXT_MINIMUM_NEXT_VERSION) >= 0;
}

export function getCfNextBuild(
	projectPath: string,
	packageJson: PackageJSON | undefined,
	configured: boolean
): "unsupported" | "custom" | undefined {
	const dependencies = {
		...packageJson?.devDependencies,
		...packageJson?.dependencies,
	};
	const installedVersion = getInstalledPackageVersion("next", projectPath);
	const declaredRange = dependencies.next;
	const needsOpenNext = installedVersion
		? !supportsVinext(installedVersion)
		: typeof declaredRange === "string" &&
			validRange(declaredRange) !== null &&
			!intersects(declaredRange, `>=${VINEXT_MINIMUM_NEXT_VERSION}`);
	const buildScript = packageJson?.scripts?.build;
	const callsOpenNext =
		typeof buildScript === "string" &&
		/\bopennextjs-cloudflare\b/.test(buildScript);
	const hasOpenNext =
		dependencies["@opennextjs/cloudflare"] !== undefined || callsOpenNext;
	if (!needsOpenNext && !hasOpenNext) {
		return;
	}
	if (
		configured &&
		!callsOpenNext &&
		typeof buildScript === "string" &&
		buildScript.trim() !== "" &&
		!/^next\s+build(?:\s+[^;&|]+)?$/.test(buildScript.trim()) &&
		!/\bcf\s+build\b/.test(buildScript)
	) {
		return "custom";
	}
	return "unsupported";
}

export class NextJs extends Framework {
	async configure(
		options: ConfigurationOptions
	): Promise<ConfigurationResults> {
		// The summary displays this description after the dry run, so it names the tool that will run
		if (options.target === "cf") {
			if (!supportsVinext(this.frameworkVersion)) {
				throw new AutoConfigFrameworkConfigurationError(OPENNEXT_BUILD_ERROR, {
					telemetryMessage: "autoconfig cf build unsupported",
				});
			}
			this.configurationDescription = VINEXT_CONFIGURATION_DESCRIPTION;
			return configureWithVinext(options);
		}

		this.configurationDescription = OPENNEXT_CONFIGURATION_DESCRIPTION;
		return configureWithOpenNext(options);
	}

	configurationDescription = OPENNEXT_CONFIGURATION_DESCRIPTION;
}

/**
 * Configures a Next.js project to run on Vite with vinext by running `vinext init`.
 *
 * @param options The configuration options
 * @returns The configuration results
 */
async function configureWithVinext({
	dryRun,
	projectPath,
	workerName,
	packageManager,
}: ConfigurationOptions): Promise<ConfigurationResults> {
	const { npx, dlx } = packageManager;

	if (!dryRun) {
		await runCommand(
			[
				...dlx,
				VINEXT_PACKAGE,
				"init",
				// `vinext init` prompts for these choices and fails in agent environments
				// when they are missing, so we pass the defaults it uses when non-interactive
				"--platform=cloudflare",
				"--cdn-cache=none",
				"--image-optimization=cloudflare-images",
				// Cloudflare only serves pre-rendered routes when using the Static Assets cache
				"--no-prerender",
				// Without `--name`, vinext derives the Worker name from package.json, ignoring the
				// name chosen during autoconfig (including `WRANGLER_CI_OVERRIDE_NAME`)
				`--name=${workerName}`,
			],
			{
				cwd: projectPath,
			}
		);
	}

	return {
		buildTool: "vite",
		// `vinext init` creates the cloudflare.config.ts file
		workerConfig: null,
		createsCloudflareConfig: true,
		buildCommandOverride: `${npx} vite build`,
	};
}

/**
 * Configures a Next.js project with OpenNext by running `@opennextjs/cloudflare migrate`.
 *
 * @param options The configuration options
 * @returns The configuration results
 */
async function configureWithOpenNext({
	dryRun,
	projectPath,
	packageManager,
	target,
}: ConfigurationOptions): Promise<ConfigurationResults> {
	const { npx, dlx } = packageManager;

	if (!dryRun) {
		await runCommand(
			[
				...dlx,
				"@opennextjs/cloudflare",
				"migrate",
				// Note: we force-install so that even if an incompatible version of
				//       Next.js is used this installation still succeeds, moving users
				//       (hopefully) in right direction (instead of failing at this step)
				"--force-install",
			],
			{
				cwd: projectPath,
			}
		);
	}

	return {
		// `@opennextjs/cloudflare migrate` creates the wrangler config file
		workerConfig: {},
		// These scripts deploy with Wrangler; cf writes its own
		packageJsonScriptsOverrides:
			target === "wrangler"
				? {
						preview:
							"opennextjs-cloudflare build && opennextjs-cloudflare preview",
						deploy:
							"opennextjs-cloudflare build && opennextjs-cloudflare deploy",
					}
				: undefined,
		buildCommandOverride: `${npx} opennextjs-cloudflare build`,
		deployCommandOverride: `${npx} opennextjs-cloudflare deploy`,
		versionCommandOverride: `${npx} opennextjs-cloudflare upload`,
	};
}
