import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { updateStatus } from "@cloudflare/cli-shared-helpers";
import { blue } from "@cloudflare/cli-shared-helpers/colors";
import {
	mergeObjectProperties,
	transformFile,
} from "@cloudflare/shared-ast-primitives";
import { DEFAULT_COMPAT_DATE } from "@cloudflare/workers-utils";
import * as recast from "recast";
import semiver from "semiver";
import { createFollowUp } from "../follow-ups";
import { usesTypescript } from "../uses-typescript";
import { Framework } from "./framework-class";
import {
	extractConfigObject,
	getStaticPropertyName,
	getViteConfigPath,
	transformViteConfig,
} from "./utils/vite-config";
import { installCloudflareVitePlugin } from "./utils/vite-plugin";
import { CF_VITE_PLUGIN_VERSION_RANGE } from "./utils/vite-plugin-version";
import type { AutoConfigContext } from "../context";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";

export class SolidStart extends Framework {
	async configure({
		projectPath,
		dryRun,
		target,
		packageManager,
		isWorkspaceRoot,
		context,
		wranglerConfig,
	}: ConfigurationOptions): Promise<ConfigurationResults> {
		if (target === "cf") {
			// SolidStart 2 runs on Vite environments, so its `ssr` environment can run on the
			// Cloudflare Vite plugin instead of Nitro, as SolidStart's deployment guide describes
			if (!dryRun) {
				await installCloudflareVitePlugin({
					packageManager: packageManager.type,
					isWorkspaceRoot,
					projectPath,
					version: CF_VITE_PLUGIN_VERSION_RANGE,
				});
				transformViteConfig(projectPath, { target });
				// SolidStart 2.2.3 and later add this exclude themselves
				if (semiver(this.frameworkVersion, "2.2.3") < 0) {
					excludeSolidStartFromServerPrebundling(projectPath, context);
				}
			}

			// cf builds SolidStart with Vite instead of Nitro, so a Wrangler `main` that points at
			// Nitro's build output, as SolidStart's Wrangler setup writes it, is replaced. Any other
			// `main` is the project's own Worker, which only its author can adapt
			const customEntrypoint =
				wranglerConfig?.main !== undefined &&
				resolve(
					wranglerConfig.configPath
						? dirname(wranglerConfig.configPath)
						: projectPath,
					wranglerConfig.main
				) !== resolve(projectPath, ".output/server/index.mjs")
					? wranglerConfig.main
					: undefined;
			return {
				buildTool: "vite",
				// SolidStart resolves this alias to its server entry, wherever `appRoot` puts it
				entrypoint: customEntrypoint ?? "@solidjs/start/server/entry",
				followUps: customEntrypoint
					? [
							createFollowUp(
								"custom-entrypoint",
								"cf builds SolidStart with Vite instead of Nitro, using the server entry `@solidjs/start/server/entry`. Have this Worker delegate to it, or set `entrypoint` to it.",
								{ sourcePath: "main" }
							),
						]
					: undefined,
			};
		}

		if (!dryRun) {
			const solidStartVersion = this.frameworkVersion;

			if (semiver(solidStartVersion, "2.0.0-alpha") < 0) {
				updateAppConfigFile(projectPath);
			} else {
				updateViteConfigFile(projectPath);
			}
		}

		return {
			buildTool: "wrangler",
			entrypoint: "./.output/server/index.mjs",
			assets: { directory: "./.output/public", binding: "ASSETS" },
		};
	}
}

/**
 * Keeps `@solidjs/start` out of the `ssr` environment's pre-bundled dependencies.
 *
 * The Cloudflare Vite plugin pre-bundles server dependencies in dev, which loads a second copy
 * of SolidStart's server function registry, so calling a server function fails with
 * "invalid server function". Excluding the package keeps a single copy.
 * Remove this once cf's minimum SolidStart version includes
 * https://github.com/solidjs/solid-start/pull/2380.
 *
 * @param projectPath The path of the project
 * @param context The autoconfig context providing the logger
 */
function excludeSolidStartFromServerPrebundling(
	projectPath: string,
	context: AutoConfigContext
): void {
	const b = recast.types.builders;

	const filePath = getViteConfigPath(projectPath);
	const code = transformFile(filePath, {
		visitCallExpression: function (n) {
			const callee = n.node.callee as recast.types.namedTypes.Identifier;
			if (callee.name !== "defineConfig") {
				return this.traverse(n);
			}

			const configObject = extractConfigObject(n.node.arguments[0]);
			// Merging would replace existing values that aren't literals, such as `ssr: sharedSsr`,
			// and a spread may already set `environments`, so ask the user instead
			const mayHaveEnvironments = configObject?.properties.some((prop) => {
				const name = getStaticPropertyName(prop);
				return name === undefined || name === "environments";
			});
			if (mayHaveEnvironments) {
				context.logger.warn(
					'Add "@solidjs/start" to `environments.ssr.optimizeDeps.exclude` in your Vite config so that server functions work in dev with the Cloudflare Vite plugin.'
				);
			} else if (configObject) {
				const optimizeDeps = b.objectProperty(
					b.identifier("optimizeDeps"),
					b.objectExpression([
						b.objectProperty(
							b.identifier("exclude"),
							b.arrayExpression([b.stringLiteral("@solidjs/start")])
						),
					])
				);
				configObject.properties.push(
					b.objectProperty(
						b.identifier("environments"),
						b.objectExpression([
							b.objectProperty(
								b.identifier("ssr"),
								b.objectExpression([optimizeDeps])
							),
						])
					)
				);
			}

			return false;
		},
	});
	if (code !== null) {
		writeFileSync(filePath, code);
	}
}

/**
 * This functions updates the `vite.config.(js|ts)` files used by SolidStart applications
 * to use the `cloudflare-module` preset to target Cloudflare Workers.
 *
 * Note: SolidStart projects prior to version `2.0.0-alpha` used to have an `app.config.(js|ts)` file instead
 *
 * @param projectPath The path of the project
 */
function updateViteConfigFile(projectPath: string): void {
	const filePath = `vite.config.${usesTypescript(projectPath) ? "ts" : "js"}`;

	const code = transformFile(filePath, {
		visitCallExpression: function (n) {
			const callee = n.node.callee as recast.types.namedTypes.Identifier;
			if (callee.name !== "nitro") {
				return this.traverse(n);
			}

			const b = recast.types.builders;
			const presetProp = b.objectProperty(
				b.identifier("preset"),
				b.stringLiteral("cloudflare-module")
			);

			if (n.node.arguments.length === 0) {
				n.node.arguments.push(b.objectExpression([presetProp]));
			} else {
				mergeObjectProperties(
					n.node.arguments[0] as recast.types.namedTypes.ObjectExpression,
					[presetProp]
				);
			}

			return false;
		},
	});
	if (code !== null) {
		writeFileSync(filePath, code);
	}
}

/**
 * SolidStart apps used to have an `app.config.(js|ts)` before version `2.0.0-alpha`
 * (afterwards this has been replaced by `vite.config.(js|ts)`).
 * Reference: https://github.com/solidjs/templates/commit/c4cd73e08bdc
 *
 * This functions updates the `app.config.(js|ts)` to use the `cloudflare_module` preset
 * to target Cloudflare Workers.
 *
 * @param projectPath The path of the project
 */
function updateAppConfigFile(projectPath: string): void {
	const filePath = `app.config.${usesTypescript(projectPath) ? "ts" : "js"}`;

	const compatDate = DEFAULT_COMPAT_DATE;

	updateStatus(`Updating configuration in ${blue(filePath)}`);

	const code = transformFile(filePath, {
		visitCallExpression: function (n) {
			const callee = n.node.callee as recast.types.namedTypes.Identifier;
			if (callee.name !== "defineConfig") {
				return this.traverse(n);
			}

			const b = recast.types.builders;
			mergeObjectProperties(
				n.node.arguments[0] as recast.types.namedTypes.ObjectExpression,
				[
					b.objectProperty(
						b.identifier("server"),
						b.objectExpression([
							// preset: "cloudflare_module"
							b.objectProperty(
								b.identifier("preset"),
								b.stringLiteral("cloudflare_module")
							),
							b.objectProperty(
								b.identifier("compatibilityDate"),
								b.stringLiteral(compatDate)
							),
						])
					),
				]
			);

			return false;
		},
	});
	if (code !== null) {
		writeFileSync(filePath, code);
	}
}
