import { dirname } from "node:path";
import {
	addMigrationTodos,
	renderCloudflareConfig,
	renderWranglerConfig,
} from "../cloudflare-config/render";
import { planCfDependencyInstallation } from "../dependencies/install";
import { createFollowUp } from "../follow-ups";
import { CF_VITE_PLUGIN_VERSION_RANGE } from "../frameworks/utils/vite-plugin-version";
import { convertWranglerBuild, convertWranglerSettings } from "./convert";
import { toOutputValue } from "./helpers";
import { findSecretFiles, readWranglerConfig } from "./read";
import type { CfDependencyInstallPlan } from "../dependencies/install";
import type {
	MigrationBundler,
	MigrationFollowUp,
	MigrationResult,
} from "./types";
import type { WorkerConfig } from "@cloudflare/config";

function formatDependencies(packages: string[]): string {
	const formatted = packages.map((packageName) => `\`${packageName}\``);
	if (formatted.length < 3) {
		return formatted.join(" and ");
	}
	return `${formatted.slice(0, -1).join(", ")} and ${formatted.at(-1)}`;
}

/**
 * Explains how to install the migrated project's packages when it has no package.json that
 * the migration may change.
 *
 * @param cfDepPlan Where cf would be installed.
 * @param bundler The bundler the migrated project builds with.
 * @returns The follow-ups, if the project has no such package.json.
 */
function getMissingManifestFollowUps(
	cfDepPlan: CfDependencyInstallPlan,
	bundler: MigrationBundler
): MigrationFollowUp[] {
	const packages = formatDependencies([
		"cf@latest",
		...(bundler === "vite"
			? [`@cloudflare/vite-plugin@${CF_VITE_PLUGIN_VERSION_RANGE}`]
			: []),
	]);
	if (cfDepPlan.action === "missing-manifest") {
		return [
			createFollowUp(
				"cf-install-missing-manifest",
				`No package.json was found. Create or locate the package that owns this Worker, then install ${packages} as dev dependencies before using the generated configuration.`
			),
		];
	}
	if (cfDepPlan.action === "skipped-ancestor-package") {
		return [
			createFollowUp(
				"cf-install-skipped",
				`An ancestor package.json was found, but it was not modified because it may belong to another project. Install ${packages} as dev dependencies in the package that owns this Worker.`
			),
		];
	}
	return [];
}

/**
 * Converts the project's Wrangler config for cf: its Worker settings, with the framework's
 * settings that it doesn't set in every environment and preview, and its build settings for
 * the bundler. A Wrangler project is already set up for its framework, so its own values win.
 *
 * @param configPath The project's Wrangler config file
 * @param frameworkWorkerConfig The Worker settings the framework's setup needs
 * @param bundler The bundler the project builds with after setup
 * @param outputDir The folder the build writes to, if known
 * @param installsPackages Whether setup installs into a package.json in the project
 * @returns The rendered `cloudflare.config.ts` and `wrangler.config.ts`, and the migration result
 */
export async function planWranglerMigration(
	configPath: string,
	frameworkWorkerConfig: Partial<WorkerConfig>,
	bundler: MigrationBundler,
	outputDir: string | undefined,
	installsPackages: boolean
): Promise<{
	configPath: string;
	cloudflareConfig: string;
	wranglerConfig: string | null;
	result: MigrationResult;
}> {
	const rawConfig = readWranglerConfig(configPath);
	const settings = convertWranglerSettings(
		rawConfig,
		await findSecretFiles(dirname(configPath))
	);
	const workers = [settings.base, ...settings.environments.values()]
		.flatMap(({ config, previewConfig }) => [config, previewConfig])
		.map(
			(config) => config?.properties.find(({ key }) => key === "worker")?.value
		);
	for (const worker of workers) {
		if (
			typeof worker !== "object" ||
			worker === null ||
			Array.isArray(worker) ||
			worker.kind !== "object"
		) {
			continue;
		}
		for (const [key, value] of Object.entries(frameworkWorkerConfig)) {
			const outputValue = toOutputValue(value);
			if (
				outputValue !== undefined &&
				!worker.properties.some((property) => property.key === key)
			) {
				worker.properties.push({ key, value: outputValue });
			}
		}
	}

	const build = convertWranglerBuild(rawConfig, bundler, outputDir);
	// Without a package.json for setup to install into, the user has to install cf themselves
	const buildFollowUps = [
		...build.followUps,
		...(installsPackages
			? []
			: getMissingManifestFollowUps(
					await planCfDependencyInstallation(dirname(configPath)),
					bundler
				)),
	];
	const followUps = [...settings.followUps, ...buildFollowUps];
	const wranglerConfig = renderWranglerConfig(build);
	return {
		configPath,
		cloudflareConfig: addMigrationTodos(
			renderCloudflareConfig(settings),
			buildFollowUps
		),
		wranglerConfig,
		result: {
			changedFiles: [
				"cloudflare.config.ts",
				...(wranglerConfig ? ["wrangler.config.ts"] : []),
			],
			followUps,
			requiresInstall: false,
			status: followUps.some(({ blocking }) => blocking)
				? "needs-intervention"
				: "complete",
		},
	};
}
