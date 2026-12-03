import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { brandColor, dim } from "@cloudflare/cli-shared-helpers/colors";
import { installPackages } from "@cloudflare/cli-shared-helpers/packages";
import {
	mergeObjectProperties,
	parseFile,
	transformFile,
} from "@cloudflare/shared-ast-primitives";
import { parseJSONC } from "@cloudflare/workers-utils";
import { applyEdits, modify } from "jsonc-parser";
import * as recast from "recast";
import dedent from "ts-dedent";
import { AutoConfigFrameworkConfigurationError } from "../errors";
import { createFollowUp } from "../follow-ups";
import { Framework } from "./framework-class";
import { configureStaticSite } from "./static";
import { getStaticPropertyName } from "./utils/vite-config";
import { installCloudflareVitePlugin } from "./utils/vite-plugin";
import { CF_VITE_PLUGIN_VERSION_RANGE } from "./utils/vite-plugin-version";
import type {
	ConfigurationOptions,
	ConfigurationResults,
	StaticSite,
	StaticSiteDetectionOptions,
} from "./framework-class";

const updateNuxtConfig = (projectPath: string) => {
	const configFile = path.join(projectPath, "nuxt.config.ts");

	const b = recast.types.builders;

	const presetDef = b.objectProperty(
		b.identifier("nitro"),
		b.objectExpression([
			b.objectProperty(
				b.identifier("preset"),
				b.stringLiteral("cloudflare_module")
			),
			b.objectProperty(
				b.identifier("cloudflare"),
				b.objectExpression([
					b.objectProperty(
						b.identifier("deployConfig"),
						b.booleanLiteral(true)
					),
					b.objectProperty(b.identifier("nodeCompat"), b.booleanLiteral(true)),
				])
			),
		])
	);

	const moduleDef = b.objectProperty(
		b.identifier("modules"),
		b.arrayExpression([b.stringLiteral("nitro-cloudflare-dev")])
	);

	const code = transformFile(configFile, {
		visitCallExpression: function (n) {
			const callee = n.node.callee as recast.types.namedTypes.Identifier;
			if (callee.name === "defineNuxtConfig") {
				mergeObjectProperties(
					n.node.arguments[0] as recast.types.namedTypes.ObjectExpression,
					[presetDef, moduleDef]
				);
			}

			return this.traverse(n);
		},
	});
	if (code !== null) {
		writeFileSync(configFile, code);
	}
};

/**
 * Finds the project's Nuxt config file, which can be TypeScript or JavaScript.
 *
 * @param projectPath The path of the project
 * @returns The path of the config file
 */
function findNuxtConfigFile(projectPath: string): string {
	for (const extension of ["ts", "mts", "js", "mjs"]) {
		const configPath = path.join(projectPath, `nuxt.config.${extension}`);
		if (existsSync(configPath)) {
			return configPath;
		}
	}
	throw new AutoConfigFrameworkConfigurationError(
		"Could not find a Nuxt config file (nuxt.config.ts, nuxt.config.mts, nuxt.config.js or nuxt.config.mjs)",
		{ telemetryMessage: "autoconfig nuxt config file not found" }
	);
}

/**
 * Finds the folders whose server routes, middleware and plugins Nuxt runs on its server.
 *
 * @param projectPath The path of the project
 * @returns The folders the project has, relative to it
 */
function findServerDirectories(projectPath: string): string[] {
	return [
		"server/api",
		"server/routes",
		"server/middleware",
		"server/plugins",
	].filter((directory) => existsSync(path.join(projectPath, directory)));
}

/**
 * Checks whether a Wrangler `main` is the project's own Worker, rather than the Nitro server build
 * that Nuxt's Wrangler setup points it at, which cf replaces.
 *
 * @param projectPath The path of the project
 * @param main The Wrangler `main`
 * @param configDirectory The folder of the Wrangler config, which `main` is relative to
 * @returns Whether `main` is a Worker of the project's own
 */
function isCustomEntrypoint(
	projectPath: string,
	main: string,
	configDirectory = projectPath
): boolean {
	return (
		path.resolve(configDirectory, main) !==
		path.resolve(projectPath, ".output/server/index.mjs")
	);
}

/**
 * Checks whether the object passed to `defineNuxtConfig()` sets a literal `ssr: false`, in which
 * case Nuxt builds a single-page app and no server.
 *
 * @param config The object passed to `defineNuxtConfig()`
 * @returns Whether the config sets `ssr: false`
 */
function disablesSsr(
	config: recast.types.namedTypes.ObjectExpression
): boolean {
	return config.properties.some(
		(prop) =>
			prop.type === "ObjectProperty" &&
			getStaticPropertyName(prop) === "ssr" &&
			prop.value.type === "BooleanLiteral" &&
			prop.value.value === false
	);
}

/**
 * Reads, without running it, the object that the project's Nuxt config passes to
 * `defineNuxtConfig()`.
 *
 * @param projectPath The path of the project
 * @returns The object, or `undefined` if the config can't be found or parsed, or doesn't pass an
 * object literal
 */
function readNuxtConfig(
	projectPath: string
): recast.types.namedTypes.ObjectExpression | undefined {
	let program: ReturnType<typeof parseFile> = null;
	try {
		program = parseFile(findNuxtConfigFile(projectPath));
	} catch {}
	// Setup reports a config it can't find or parse
	if (program === null) {
		return undefined;
	}

	let config: recast.types.namedTypes.ObjectExpression | undefined;
	recast.visit(program, {
		visitCallExpression(n) {
			const callee = n.node.callee as recast.types.namedTypes.Identifier;
			if (callee.name !== "defineNuxtConfig") {
				return this.traverse(n);
			}

			const argument = n.node.arguments[0];
			config = argument?.type === "ObjectExpression" ? argument : undefined;
			// A `defineNuxtConfig()` call inside the config, such as in a spread or a condition, isn't the config
			return false;
		},
	});
	return config;
}

/**
 * Checks whether the Nuxt config already lists `cloudflare()` in a literal `vite.plugins` array,
 * as the shared Vite config helper does before adding the plugin.
 *
 * @param config The object passed to `defineNuxtConfig()`
 * @returns Whether `vite.plugins` already calls `cloudflare()`
 */
function listsCloudflarePlugin(
	config: recast.types.namedTypes.ObjectExpression
): boolean {
	const vite = config.properties.find(
		(prop) =>
			prop.type === "ObjectProperty" && getStaticPropertyName(prop) === "vite"
	);
	if (
		vite?.type !== "ObjectProperty" ||
		vite.value.type !== "ObjectExpression"
	) {
		return false;
	}

	const plugins = vite.value.properties.find(
		(prop) =>
			prop.type === "ObjectProperty" &&
			getStaticPropertyName(prop) === "plugins"
	);
	return (
		plugins?.type === "ObjectProperty" &&
		plugins.value.type === "ArrayExpression" &&
		plugins.value.elements.some(
			(element) =>
				element?.type === "CallExpression" &&
				element.callee.type === "Identifier" &&
				element.callee.name === "cloudflare"
		)
	);
}

/**
 * Sets up Nuxt's Vite server builder, whose `ssr` environment the Cloudflare Vite plugin runs,
 * without writing the result.
 *
 * @param configPath The path of the Nuxt config file
 * @returns The edited source and whether the config sets a literal `ssr: false`, in which case
 * Nuxt builds a static single-page app and no server, or `null` when the config doesn't pass
 * an object literal to `defineNuxtConfig()`
 */
function renderNuxtConfigForCf(
	configPath: string
): { code: string; ssrDisabled: boolean } | null {
	const b = recast.types.builders;
	let config: recast.types.namedTypes.ObjectExpression | undefined;

	const code = transformFile(configPath, {
		visitProgram(n) {
			const hasImport = n.node.body.some(
				(statement) =>
					statement.type === "ImportDeclaration" &&
					statement.source.value === "@cloudflare/vite-plugin"
			);
			if (!hasImport) {
				const lastImportIndex = n.node.body.findLastIndex(
					(statement) => statement.type === "ImportDeclaration"
				);
				n.node.body.splice(
					lastImportIndex + 1,
					0,
					b.importDeclaration(
						[b.importSpecifier(b.identifier("cloudflare"))],
						b.stringLiteral("@cloudflare/vite-plugin")
					)
				);
			}

			return this.traverse(n);
		},
		visitCallExpression(n) {
			const callee = n.node.callee as recast.types.namedTypes.Identifier;
			if (callee.name !== "defineNuxtConfig") {
				return this.traverse(n);
			}

			const argument = n.node.arguments[0];
			config = argument?.type === "ObjectExpression" ? argument : undefined;
			if (config) {
				mergeObjectProperties(config, [
					...(listsCloudflarePlugin(config)
						? []
						: [
								b.objectProperty(
									b.identifier("vite"),
									b.objectExpression([
										b.objectProperty(
											b.identifier("plugins"),
											b.arrayExpression([
												b.callExpression(b.identifier("cloudflare"), []),
											])
										),
									])
								),
							]),
					b.objectProperty(
						b.identifier("server"),
						b.objectExpression([
							b.objectProperty(
								b.identifier("builder"),
								b.stringLiteral("vite")
							),
						])
					),
				]);
			}

			// A `defineNuxtConfig()` call inside the config, such as in a spread or a condition, isn't the config
			return false;
		},
	});
	if (code === null || !config) {
		return null;
	}

	return { code, ssrDisabled: disablesSsr(config) };
}

/**
 * Removes the `tsconfig.json` reference to `.nuxt/tsconfig.server.json`, which Nuxt's Vite
 * server builder doesn't generate. While it is missing, building any component that uses
 * TypeScript fails to load the tsconfig.
 *
 * @param projectPath The path of the project
 */
function removeServerTsconfigReference(projectPath: string): void {
	const tsconfigPath = path.join(projectPath, "tsconfig.json");
	if (!existsSync(tsconfigPath)) {
		return;
	}

	const json = readFileSync(tsconfigPath, "utf8");
	const { references } = parseJSONC(json, tsconfigPath) as {
		references?: unknown;
	};
	const index = Array.isArray(references)
		? references.findIndex(
				(reference) =>
					(reference as { path?: unknown })?.path ===
					"./.nuxt/tsconfig.server.json"
			)
		: -1;
	if (index !== -1) {
		writeFileSync(
			tsconfigPath,
			applyEdits(json, modify(json, ["references", index], undefined, {}))
		);
	}
}

export class Nuxt extends Framework {
	override findStaticSite(
		projectPath: string,
		options?: StaticSiteDetectionOptions
	): StaticSite | undefined {
		// Only cf sets up a static Nuxt site. Server routes, middleware and plugins, and a Worker of
		// the project's own, need a server.
		if (
			options?.target !== "cf" ||
			findServerDirectories(projectPath).length > 0 ||
			(options.wranglerMain !== undefined &&
				isCustomEntrypoint(projectPath, options.wranglerMain))
		) {
			return undefined;
		}
		const config = readNuxtConfig(projectPath);
		if (!config || !disablesSsr(config)) {
			return undefined;
		}
		// Without SSR, `nuxt build` writes no index.html. `nuxt generate` writes one to Nitro's public
		// folder. It also tries to link `dist` to that folder, but leaves a real `dist` folder alone.
		return { outputDir: ".output/public", buildCommand: "nuxt generate" };
	}

	override configureStaticSite(
		options: ConfigurationOptions
	): ConfigurationResults {
		const results = configureStaticSite(options);
		return {
			...results,
			// The site has no server code, so this drops a Wrangler `main` that pointed at Nitro's server
			entrypoint: null,
			// `cf deploy <directory>` reads this from cloudflare.config.ts, so deep links load the app
			assets: {
				...results.assets,
				notFoundHandling: "single-page-application",
			},
			optionalCloudflareConfig: false,
		};
	}

	async configure({
		dryRun,
		projectPath,
		packageManager,
		isWorkspaceRoot,
		target,
		wranglerConfig,
	}: ConfigurationOptions): Promise<ConfigurationResults> {
		if (target === "cf") {
			const serverDirectories = findServerDirectories(projectPath);
			// Nuxt's Vite server builder has no server runtime, so these would stop running after deploy
			if (serverDirectories.length > 0) {
				throw new AutoConfigFrameworkConfigurationError(
					`This project has ${new Intl.ListFormat("en").format(serverDirectories.map((directory) => `\`${directory}\``))}, but Nuxt's Vite server builder, which cf uses, doesn't support \`server/\` routes, middleware or plugins. Keep using Wrangler for this project.`,
					{ telemetryMessage: "autoconfig nuxt server routes unsupported" }
				);
			}

			const configPath = findNuxtConfigFile(projectPath);
			const nuxtConfig = renderNuxtConfigForCf(configPath);
			if (!nuxtConfig) {
				throw new AutoConfigFrameworkConfigurationError(
					dedent`
						Autoconfig can't edit ${path.basename(configPath)}, because it doesn't pass an object literal to \`defineNuxtConfig()\`. To set up Nuxt for cf by hand:
						- add \`cloudflare()\` from \`@cloudflare/vite-plugin\` to \`vite.plugins\`
						- set \`server.builder\` to \`"vite"\`
						- remove the \`./.nuxt/tsconfig.server.json\` reference from tsconfig.json
						- create a cloudflare.config.ts whose Worker sets \`name\`, \`compatibilityDate\` and \`entrypoint: "#server-entry"\`, or \`assets.notFoundHandling: "single-page-application"\` instead of \`entrypoint\` if the app sets \`ssr: false\`
					`,
					{ telemetryMessage: "autoconfig nuxt config not editable" }
				);
			}
			if (!dryRun) {
				await installCloudflareVitePlugin({
					packageManager: packageManager.type,
					projectPath,
					isWorkspaceRoot,
					version: CF_VITE_PLUGIN_VERSION_RANGE,
				});
				writeFileSync(configPath, nuxtConfig.code);
				removeServerTsconfigReference(projectPath);
			}

			// cf builds Nuxt with Vite instead of Nitro, so a Wrangler `main` that points at Nitro's
			// build output, as Nuxt's Wrangler setup writes it, is replaced. Any other `main` is the
			// project's own Worker, which only its author can adapt
			const customEntrypoint =
				wranglerConfig?.main !== undefined &&
				isCustomEntrypoint(
					projectPath,
					wranglerConfig.main,
					wranglerConfig.configPath
						? path.dirname(wranglerConfig.configPath)
						: projectPath
				)
					? wranglerConfig.main
					: undefined;
			if (nuxtConfig.ssrDisabled) {
				return {
					buildTool: "vite",
					// A single-page app has no server entry
					entrypoint: customEntrypoint ?? null,
					assets: { notFoundHandling: "single-page-application" },
					followUps: customEntrypoint
						? [
								createFollowUp(
									"custom-entrypoint",
									"cf builds Nuxt with Vite instead of Nitro, and serves this single-page app from its assets alone. Remove `entrypoint`, or update this Worker so it doesn't rely on Nitro's build output.",
									{ sourcePath: "main" }
								),
							]
						: undefined,
				};
			}

			return {
				buildTool: "vite",
				// Nuxt resolves this alias to its server entry, whose `fetch` renders the app
				entrypoint: customEntrypoint ?? "#server-entry",
				followUps: customEntrypoint
					? [
							createFollowUp(
								"custom-entrypoint",
								"cf builds Nuxt with Vite instead of Nitro, using the server entry `#server-entry`. Have this Worker delegate to it, or set `entrypoint` to it.",
								{ sourcePath: "main" }
							),
						]
					: undefined,
			};
		}

		if (!dryRun) {
			await installPackages(packageManager.type, ["nitro-cloudflare-dev"], {
				dev: true,
				startText: "Installing the Cloudflare dev module",
				doneText: `${brandColor(`installed`)} ${dim("nitro-cloudflare-dev")}`,
				isWorkspaceRoot,
			});
			updateNuxtConfig(projectPath);
		}

		return {
			buildTool: "wrangler",
			entrypoint: "./.output/server/index.mjs",
			assets: { directory: "./.output/public/", binding: "ASSETS" },
		};
	}

	configurationDescription = "Configuring project for Nuxt";
}
