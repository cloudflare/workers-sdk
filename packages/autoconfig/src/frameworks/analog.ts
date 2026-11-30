import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { updateStatus } from "@cloudflare/cli-shared-helpers";
import { blue } from "@cloudflare/cli-shared-helpers/colors";
import {
	mergeObjectProperties,
	parseFile,
} from "@cloudflare/shared-ast-primitives";
import { DEFAULT_COMPAT_DATE } from "@cloudflare/workers-utils";
import * as recast from "recast";
import { major } from "semver";
import { AutoConfigFrameworkConfigurationError } from "../errors";
import { Framework } from "./framework-class";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";

export class Analog extends Framework {
	configure({
		dryRun,
		projectPath,
	}: ConfigurationOptions): ConfigurationResults {
		if (!dryRun) {
			updateViteConfig(projectPath, major(this.frameworkVersion) >= 3);
		}

		return {
			buildTool: "wrangler",
			workerConfig: {
				entrypoint: "./dist/analog/server/index.mjs",
				env: {
					ASSETS: { type: "assets" },
				},
			},
			buildConfig: { assetsDirectory: "./dist/analog/public" },
		};
	}
}

function updateViteConfig(projectPath: string, standaloneNitro: boolean) {
	const viteConfigPath = ["vite.config.ts", "vite.config.js"]
		.map((file) => join(projectPath, file))
		.find(existsSync);
	if (!viteConfigPath) {
		throw new Error("Could not find Vite config file to modify");
	}

	updateStatus(`Updating configuration in ${blue(viteConfigPath)}`);

	const config = parseFile(viteConfigPath);
	const nitroImport = config?.body.find(
		(statement) =>
			statement.type === "ImportDeclaration" &&
			statement.source.value === "@analogjs/vite-plugin-nitro"
	);
	const nitroPlugin =
		nitroImport?.type === "ImportDeclaration"
			? nitroImport.specifiers.find(
					(specifier) => specifier.type === "ImportDefaultSpecifier"
				)?.local.name
			: undefined;
	const pluginName = standaloneNitro ? nitroPlugin : "analog";
	const pluginDescription = standaloneNitro
		? "the @analogjs/vite-plugin-nitro plugin"
		: "the Analog Vite plugin";
	let configured = false;
	if (config && pluginName) {
		recast.visit(config, {
			visitCallExpression(call) {
				const { callee, arguments: args } = call.node;
				if (callee.type !== "Identifier" || callee.name !== pluginName) {
					return this.traverse(call);
				}

				const builders = recast.types.builders;
				const nitroOptions = [
					builders.objectProperty(
						builders.identifier("preset"),
						builders.stringLiteral("cloudflare_module")
					),
					builders.objectProperty(
						builders.identifier("compatibilityDate"),
						builders.stringLiteral(DEFAULT_COMPAT_DATE)
					),
				];
				const options = standaloneNitro
					? nitroOptions
					: [
							builders.objectProperty(
								builders.identifier("nitro"),
								builders.objectExpression(nitroOptions)
							),
						];

				if (args.length === 0) {
					args.push(builders.objectExpression(options));
				} else if (args[0]?.type === "ObjectExpression") {
					mergeObjectProperties(args[0], options);
				} else {
					throw new AutoConfigFrameworkConfigurationError(
						`Cannot configure Analog for Cloudflare Workers: expected ${pluginDescription} in ${viteConfigPath} to receive an object literal or no arguments.`,
						{ telemetryMessage: "unexpected vite config" }
					);
				}

				configured = true;
				return false;
			},
		});
	}
	if (!config || !configured) {
		throw new AutoConfigFrameworkConfigurationError(
			`Cannot configure Analog for Cloudflare Workers: no call to ${pluginDescription} found in ${viteConfigPath}.`,
			{ telemetryMessage: "unexpected vite config" }
		);
	}
	writeFileSync(viteConfigPath, recast.print(config).code);
}
