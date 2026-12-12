import { posix } from "node:path";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { getInstalledPackageVersion } from "@cloudflare/workers-utils";
import semiver from "semiver";
import { intersects, valid, validRange } from "semver";
import { AutoConfigFrameworkConfigurationError } from "../errors";
import { Framework } from "./framework-class";
import {
	configureNextStaticExport,
	getNextExportDirectory,
} from "./next-static-export";
import type {
	ConfigurationOptions,
	ConfigurationResults,
	StaticSite,
	StaticSiteDetectionOptions,
} from "./framework-class";

// cf uses vinext starting with Next.js 16. Wrangler continues to support OpenNext.
const VINEXT_MINIMUM_NEXT_VERSION = "16.0.0";
const STATIC_EXPORT_MINIMUM_NEXT_VERSION = "13.3.0";

// `--name` requires vinext 1.2.0 or later
const VINEXT_PACKAGE = "vinext@^1.4.6";

const OPENNEXT_CONFIGURATION_DESCRIPTION =
	"Configuring project for Next.js with OpenNext by running `@opennextjs/cloudflare migrate`";
const VINEXT_CONFIGURATION_DESCRIPTION =
	"Configuring project for Next.js with vinext by running `vinext init`";

export const OPENNEXT_BUILD_ERROR =
	"OpenNext builds are not supported by cf. To use cf, migrate this project to vinext: https://vinext.dev/docs/getting-started/migrating-from-opennext";

function supportsVinext(nextVersion: string): boolean {
	return semiver(nextVersion, VINEXT_MINIMUM_NEXT_VERSION) >= 0;
}

/**
 * Chooses the cf build route for a Next.js project.
 * @returns The OpenNext route, with or without static export support.
 * Returns undefined when normal framework routing should continue.
 */
export function getCfNextBuild(
	projectPath: string,
	{ packageJson, configured, wranglerMain }: StaticSiteDetectionOptions
): "unsupported" | "static-capable" | undefined {
	const dependencies = {
		...packageJson?.devDependencies,
		...packageJson?.dependencies,
	};
	const installedVersion = getInstalledPackageVersion("next", projectPath);
	const declaredRange = dependencies.next;
	const exactVersion =
		installedVersion ??
		(typeof declaredRange === "string" && valid(declaredRange));
	const needsOpenNext = exactVersion
		? !supportsVinext(exactVersion)
		: typeof declaredRange === "string" &&
			validRange(declaredRange) !== null &&
			!intersects(declaredRange, `>=${VINEXT_MINIMUM_NEXT_VERSION}`, {
				includePrerelease: true,
			});
	const buildScript = packageJson?.scripts?.build;
	const explicitlyBuildsWithOpenNext =
		typeof buildScript === "string" &&
		invokesBuildTool(
			buildScript,
			/^(?:opennextjs-cloudflare(?:\.cmd)?|@opennextjs\/cloudflare(?:@[^\s]+)?)$/
		);
	const declaresVinext = dependencies.vinext !== undefined;
	const configuredForOpenNext =
		explicitlyBuildsWithOpenNext ||
		(!declaresVinext &&
			dependencies["@opennextjs/cloudflare"] !== undefined &&
			(configured ||
				(typeof wranglerMain === "string" &&
					posix
						.normalize(wranglerMain.replaceAll("\\", "/"))
						.startsWith(".open-next/"))) &&
			!(
				typeof buildScript === "string" &&
				invokesBuildTool(buildScript, /^vinext(?:\.cmd)?$/, "build") &&
				getInstalledPackageVersion("vinext", projectPath) !== undefined
			));
	const supportsStaticExport = exactVersion
		? semiver(exactVersion, STATIC_EXPORT_MINIMUM_NEXT_VERSION) >= 0
		: typeof declaredRange === "string" &&
			validRange(declaredRange) !== null &&
			!intersects(declaredRange, `<${STATIC_EXPORT_MINIMUM_NEXT_VERSION}`, {
				includePrerelease: true,
			});
	if (
		supportsStaticExport &&
		(needsOpenNext || configuredForOpenNext) &&
		!declaresVinext &&
		(configuredForOpenNext ||
			getInstalledPackageVersion("vinext", projectPath) === undefined)
	) {
		return "static-capable";
	}
	return needsOpenNext || configuredForOpenNext ? "unsupported" : undefined;
}

/** Recognizes conventional build tool commands without interpreting compound shell syntax or aliases. */
function invokesBuildTool(
	script: string,
	executable: RegExp,
	subcommand?: string
): boolean {
	const logicalScript = script.replace(/'[^']*'|\\\r?\n/g, (match) =>
		match.startsWith("\\") ? "" : match
	);
	const words: string[] = [];
	let parentheses = 0;
	let caseDepth = 0;
	for (const token of shellTokens(`${logicalScript};`)) {
		if (token.startsWith("#")) {
			continue;
		}
		if (caseDepth) {
			if (token === "esac") {
				caseDepth--;
			} else if (token === "case") {
				caseDepth++;
			}
			continue;
		}
		if (token === "(") {
			parentheses++;
			continue;
		}
		if (token === ")") {
			parentheses = Math.max(0, parentheses - 1);
			continue;
		}
		if (parentheses) {
			continue;
		}
		if (!words.length && token === "case") {
			caseDepth++;
			continue;
		}
		if (!/^[\r\n;&|]+$/.test(token)) {
			words.push(token.replace(/^("|')(.*)\1$/, "$2"));
			continue;
		}
		const start = words.findIndex((word) => !/^[A-Za-z_]\w*=/.test(word));
		const runner = words[start];
		let commandIndex = start;
		if (runner === "npx" || runner === "bunx") {
			commandIndex++;
		} else if (
			(runner === "npm" ||
				runner === "pnpm" ||
				runner === "yarn" ||
				runner === "bun") &&
			(words[start + 1] === "exec" || words[start + 1] === "dlx")
		) {
			commandIndex += 2;
		} else if (runner === "pnpm" || runner === "yarn" || runner === "bun") {
			commandIndex++;
		}
		if (commandIndex > start) {
			while (commandIndex < words.length) {
				const option = words[commandIndex];
				if (option === "--package" || option === "-p") {
					commandIndex += 2;
				} else if (/^(?:-y|--yes|--package=.+)$/.test(option)) {
					commandIndex++;
				} else {
					if (option === "--") {
						commandIndex++;
					}
					break;
				}
			}
		}
		if (
			executable.test(words[commandIndex] ?? "") &&
			(subcommand === undefined || words[commandIndex + 1] === subcommand)
		) {
			return true;
		}
		words.length = 0;
	}
	return false;
}

function* shellTokens(script: string): Generator<string> {
	const tokens =
		/#[^\r\n]*|<<<|<<(-?)[ \t]*(?:"([\w.-]+)"|'([\w.-]+)'|\\?([\w.-]+))|\r?\n|[;&|]+|[()]|(?:"(?:\\.|[^"\\])*"|'[^']*'|\\[^\r\n]|[^\s"'\\;&|()<])+/g;
	const delimiters: { word: string; stripTabs: boolean }[] = [];
	let arithmetic = false;
	for (let match = tokens.exec(script); match; match = tokens.exec(script)) {
		const [token, tabMarker, doubleQuoted, singleQuoted, unquoted] = match;
		if (token === "<<<") {
			tokens.lastIndex = hereStringOperandEnd(script, tokens.lastIndex);
			continue;
		}
		if (token === "(" && script[tokens.lastIndex] === "(") {
			arithmetic = true;
		} else if (token === ")" && script[tokens.lastIndex] === ")") {
			arithmetic = false;
		}
		if (tabMarker !== undefined && !arithmetic) {
			delimiters.push({
				word: doubleQuoted ?? singleQuoted ?? unquoted,
				stripTabs: tabMarker === "-",
			});
			continue;
		}
		yield token;
		if (!token.endsWith("\n") || !delimiters.length) {
			continue;
		}
		for (const { word, stripTabs } of delimiters.splice(0)) {
			while (tokens.lastIndex < script.length) {
				const end = script.indexOf("\n", tokens.lastIndex);
				const line = script
					.slice(tokens.lastIndex, end < 0 ? script.length : end)
					.replace(/\r$/, "");
				tokens.lastIndex = end < 0 ? script.length : end + 1;
				if ((stripTabs ? line.replace(/^\t+/, "") : line) === word) {
					break;
				}
			}
		}
	}
}

function hereStringOperandEnd(script: string, start: number): number {
	while (script[start] === " " || script[start] === "\t") {
		start++;
	}
	const operand =
		/"(?:\\.|[^"\\])*"|'[^']*'|`(?:\\.|[^`\\])*`|\\[^\r\n]|\$[({]|[(){}]|[^]/y;
	operand.lastIndex = start;
	const closing: string[] = [];
	for (let match = operand.exec(script); match; match = operand.exec(script)) {
		const [part] = match;
		if (!closing.length && /^[\s;&|()]$/.test(part)) {
			return match.index;
		}
		if (part === "$(" || (closing.at(-1) === ")" && part === "(")) {
			closing.push(")");
		} else if (part === "${") {
			closing.push("}");
		} else if (part === closing.at(-1)) {
			closing.pop();
		}
	}
	return script.length;
}

export class NextJs extends Framework {
	override findStaticSite(
		projectPath: string,
		options?: StaticSiteDetectionOptions
	): StaticSite | undefined {
		if (
			options?.target !== "cf" ||
			getCfNextBuild(projectPath, options) !== "static-capable"
		) {
			return;
		}
		const outputDir = getNextExportDirectory(projectPath);
		if (outputDir) {
			return { outputDir };
		}
	}

	override configureStaticSite(
		options: ConfigurationOptions
	): ConfigurationResults {
		return configureNextStaticExport(options);
	}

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
	workerConfig,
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
		workerConfig,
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
