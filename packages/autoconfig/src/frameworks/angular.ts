import assert from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join, posix, resolve } from "node:path";
import { brandColor, dim } from "@cloudflare/cli-shared-helpers/colors";
import { spinner } from "@cloudflare/cli-shared-helpers/interactive";
import { installPackages } from "@cloudflare/cli-shared-helpers/packages";
import {
	getInstalledPackageVersion,
	parseJSONC,
} from "@cloudflare/workers-utils";
import semiver from "semiver";
import dedent from "ts-dedent";
import { Framework } from "./framework-class";
import { configureStaticSite, isStaticOutputDirectory } from "./static";
import type {
	ConfigurationOptions,
	ConfigurationResults,
	StaticSite,
	StaticSiteDetectionOptions,
} from "./framework-class";
import type { PackageManager } from "@cloudflare/workers-utils";

export class Angular extends Framework {
	static readonly cfBuildInfoEnvironment = {
		NETLIFY_ANGULAR_PLUGIN_SKIP: "true",
	};

	override findStaticSite(
		projectPath: string,
		options?: StaticSiteDetectionOptions
	): StaticSite | undefined {
		if (
			options?.target !== "cf" ||
			options.wranglerMain ||
			existsSync(resolve(projectPath, "wrangler.config.ts"))
		) {
			return;
		}

		let workspace: AngularJson;
		try {
			workspace = parseJSONC(
				readFileSync(resolve(projectPath, "angular.json"), "utf8")
			) as AngularJson;
		} catch {
			return;
		}
		const projects = Object.entries(workspace?.projects ?? {});
		if (projects.length !== 1) {
			return;
		}
		const [[name, project]] = projects;
		const build = (project?.targets ?? project?.architect)?.build;
		if (
			project?.projectType !== "application" ||
			(build?.builder !== "@angular/build:application" &&
				build?.builder !== "@angular-devkit/build-angular:application")
		) {
			return;
		}

		let settings = build.options;
		if (build.defaultConfiguration) {
			if (typeof build.defaultConfiguration !== "string") {
				return;
			}
			for (const key of build.defaultConfiguration.split(",")) {
				const overrides = build.configurations?.[key.trim()];
				if (!overrides) {
					return;
				}
				settings = { ...settings, ...overrides };
			}
		}
		if (
			!settings ||
			(settings.browser !== undefined &&
				(typeof settings.browser !== "string" || !settings.browser)) ||
			settings.ssr ||
			settings.server ||
			settings.outputMode === "server" ||
			settings.prerender ||
			settings.appShell ||
			settings.localize === true ||
			(Array.isArray(settings.localize) && settings.localize.length > 0) ||
			!hasRootIndex(settings.index, build.builder, projectPath)
		) {
			return;
		}

		const outputPath = settings.outputPath ?? `dist/${name}`;
		const { base, browser = "browser" } =
			typeof outputPath === "string" ? { base: outputPath } : outputPath;
		if (typeof base !== "string" || typeof browser !== "string") {
			return;
		}
		const directory = base.replace(/\/$/, "");
		if (
			!isStaticOutputDirectory(directory) ||
			(browser !== "" && browser !== "." && !isStaticOutputDirectory(browser))
		) {
			return;
		}
		return {
			outputDir: posix.join(directory, browser),
			buildCommand: "ng build",
		};
	}

	override configureStaticSite(
		options: ConfigurationOptions
	): ConfigurationResults {
		const results = configureStaticSite(options);
		return {
			...results,
			assets: {
				...results.assets,
				// A Wrangler config already decides how unmatched paths are routed
				notFoundHandling: options.wranglerConfig?.configPath
					? undefined
					: "single-page-application",
			},
			optionalCloudflareConfig: false,
		};
	}

	async configure({
		workerName,
		outputDir,
		dryRun,
		packageManager,
		isWorkspaceRoot,
	}: ConfigurationOptions): Promise<ConfigurationResults> {
		const angularJson = parseJSONC(
			await readFile(resolve("angular.json"), "utf8")
		) as AngularJson;

		if (hasSsr(angularJson, workerName)) {
			this.configurationDescription = "Configuring project for Angular";
			if (!dryRun) {
				await updateAngularJson(workerName, angularJson, this.frameworkVersion);
				await overrideServerFile();
				await installAdditionalDependencies(packageManager, isWorkspaceRoot);
			}
			return {
				buildTool: "wrangler",
				entrypoint: "./dist/server/server.mjs",
				assets: { directory: `${outputDir}browser`, binding: "ASSETS" },
			};
		} else {
			this.configurationDescription =
				"Configuring Angular SPA project (assets only)";
			return {
				buildTool: "wrangler",
				assets: { directory: outputDir },
			};
		}
	}
}

function hasRootIndex(
	index: AngularBuildOptions["index"],
	builder: string,
	projectPath: string
): boolean {
	if (index === undefined) {
		return true;
	}
	if (typeof index === "string") {
		return basename(index) === "index.html";
	}
	if (!index || typeof index.input !== "string") {
		return false;
	}
	const output = index.output || "index.html";
	if (typeof output !== "string" || basename(output) !== "index.html") {
		return false;
	}
	if (join(".", output) === "index.html") {
		return true;
	}
	const builderVersion = getInstalledPackageVersion(
		builder.split(":")[0],
		projectPath
	);
	return builderVersion !== undefined && semiver(builderVersion, "19.0.3") >= 0;
}

/**
 * Checks whether the given Angular project has SSR configured.
 * SSR is considered enabled when `architect.build.options.ssr` exists and is truthy.
 */
function hasSsr(angularJson: AngularJson, projectName: string): boolean {
	const ssr = angularJson.projects[projectName]?.architect?.build?.options?.ssr;
	return !!ssr;
}

async function updateAngularJson(
	projectName: string,
	angularJson: AngularJson,
	frameworkVersion: string
) {
	const s = spinner();
	s.start(`Updating angular.json config`);

	// Update builder
	const architectSection = angularJson.projects[projectName].architect;
	assert(architectSection);
	architectSection.build.options.outputPath = "dist";
	architectSection.build.options.outputMode = "server";
	// ssr is guaranteed to be truthy here (checked by hasSsr before calling this).
	// `ssr: true` is a valid Angular shorthand for SSR with defaults — normalise it
	// to an object before setting properties on it.
	assert(architectSection.build.options.ssr);
	if (typeof architectSection.build.options.ssr === "boolean") {
		architectSection.build.options.ssr = {};
	}
	const platformKey =
		semiver(frameworkVersion, "22.0.0") >= 0
			? "platform"
			: "experimentalPlatform";
	architectSection.build.options.ssr[platformKey] = "neutral";

	await writeFile(
		resolve("angular.json"),
		JSON.stringify(angularJson, null, 2)
	);

	s.stop(`${brandColor(`updated`)} ${dim(`\`angular.json\``)}`);
}

async function overrideServerFile() {
	await writeFile(
		resolve("src/server.ts"),
		dedent`
		import { AngularAppEngine, createRequestHandler } from '@angular/ssr';

		const angularApp = new AngularAppEngine({
			// It is safe to set allow \`localhost\`, so that SSR can run in local development,
			// as, in production, Cloudflare will ensure that \`localhost\` is not the host.
			allowedHosts: ['localhost'],
		});

		/**
		 * This is a request handler used by the Angular CLI (dev-server and during build).
		 */
		export const reqHandler = createRequestHandler(async (req) => {
			const res = await angularApp.handle(req);

			return res ?? new Response('Page not found.', { status: 404 });
		});

		export default { fetch: reqHandler };
		`
	);
}

async function installAdditionalDependencies(
	packageManager: PackageManager,
	isWorkspaceRoot: boolean
) {
	await installPackages(packageManager.type, ["xhr2"], {
		dev: true,
		startText: "Installing additional dependencies",
		doneText: `${brandColor("installed")}`,
		isWorkspaceRoot,
	});
}

type AngularBuildOptions = {
	browser?: string;
	index?: string | { input: string; output?: string } | false;
	localize?: boolean | string[];
	outputPath?: string | { base: string; browser?: string };
	outputMode?: string;
	server?: string | false;
	ssr?: Record<string, unknown> | boolean | null;
	prerender?: Record<string, unknown> | boolean;
	appShell?: boolean;
};

type AngularTargets = {
	build: {
		builder: string;
		options: AngularBuildOptions;
		defaultConfiguration?: string;
		configurations?: Record<string, AngularBuildOptions>;
	};
};

type AngularJson = {
	projects: Record<
		string,
		{
			projectType: string;
			architect?: AngularTargets;
			targets?: AngularTargets;
		}
	>;
};
