import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseFile } from "@cloudflare/shared-ast-primitives";
import * as recast from "recast";
import semiver from "semiver";
import { AutoConfigFrameworkConfigurationError } from "../errors";
import { getInstalledPackageVersion } from "./utils/packages";
import {
	extractConfigObject,
	getStaticPropertyName,
	getViteConfigPath,
	hasViteConfig,
	transformViteConfig,
} from "./utils/vite-config";
import { installCloudflareVitePlugin } from "./utils/vite-plugin";
import { CF_VITE_PLUGIN_VERSION_RANGE } from "./utils/vite-plugin-version";
import { Vite } from "./vite";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";
import type { types } from "recast";

const t = recast.types.namedTypes;

const SOLID_VITE_PLUGIN = "@solidjs/vite-plugin";

/**
 * The first `@solidjs/vite-plugin` version with start mode's provider contract: a `ssr`
 * environment whose `index` input serves the whole app.
 * See: https://github.com/solidjs/solid-vite-plugin#deployment-contract
 */
const MINIMUM_SOLID_VITE_PLUGIN_VERSION = "3.0.0";

/**
 * Sets up Solid apps.
 *
 * A Solid app that runs the `@solidjs/vite-plugin` start mode with a server (streaming SSR or
 * server functions, as in Solid 2's `fullstack` template) builds a request handler for the
 * `ssr` environment, which cf runs as the Worker. Any other Solid app is a Vite app.
 */
export class SolidJs extends Vite {
	override async configure(
		options: ConfigurationOptions
	): Promise<ConfigurationResults> {
		const { projectPath } = options;
		if (options.target !== "cf" || !usesSolidStartModeServer(projectPath)) {
			return super.configure(options);
		}

		const pluginVersion = getInstalledPackageVersion(
			SOLID_VITE_PLUGIN,
			projectPath
		);
		if (
			pluginVersion === undefined ||
			semiver(pluginVersion, MINIMUM_SOLID_VITE_PLUGIN_VERSION) < 0
		) {
			throw new AutoConfigFrameworkConfigurationError(
				`cf can only set up Solid start mode with \`${SOLID_VITE_PLUGIN}\` ${MINIMUM_SOLID_VITE_PLUGIN_VERSION} or later${
					pluginVersion ? ` (found ${JSON.stringify(pluginVersion)})` : ""
				}. Update it and try again.`,
				{ telemetryMessage: "autoconfig solid vite plugin version unsupported" }
			);
		}

		if (!options.dryRun) {
			await installCloudflareVitePlugin({
				packageManager: options.packageManager.type,
				isWorkspaceRoot: options.isWorkspaceRoot,
				projectPath,
				version: CF_VITE_PLUGIN_VERSION_RANGE,
			});
			transformViteConfig(projectPath, {
				target: options.target,
				viteEnvironmentName: "ssr",
			});
		}

		// Start mode validates server variables from `process.env` when the Worker starts
		if (
			["env.ts", "env.js"].some((file) => existsSync(join(projectPath, file)))
		) {
			options.context.logger.warn(
				"Solid reads server environment variables from `process.env`. Declare each server variable that your env schema requires in `worker.env` of `cloudflare.config.ts` (for example `bindings.secret()`), and set local values in `.env`."
			);
		}

		return {
			buildTool: "vite",
			// A Wrangler config's `main` is the project's own Worker entry
			entrypoint: options.wranglerConfig?.main ?? "virtual:solid-ssr-handler",
			// Start mode reads server variables from `process.env`, which needs Node.js compatibility
			compatibilityFlags: ["nodejs_compat"],
		};
	}

	configurationDescription = "Configuring project for Solid";
}

/**
 * Checks whether the project's Vite config runs `@solidjs/vite-plugin` start mode with a server,
 * either streaming SSR (`ssr`) or server functions (`serverFunctions`).
 *
 * Client start mode without server functions builds a static site, which is set up as a Vite app.
 * Options that aren't inline in the config are treated as enabled.
 *
 * @param projectPath The path of the project
 * @returns Whether the app builds a request handler
 */
export function usesSolidStartModeServer(projectPath: string): boolean {
	if (!hasViteConfig(projectPath)) {
		return false;
	}
	const program = parseFile(getViteConfigPath(projectPath));
	if (!program) {
		return false;
	}

	const pluginNames = new Set<string>();
	for (const statement of program.body) {
		if (
			t.ImportDeclaration.check(statement) &&
			statement.source.value === SOLID_VITE_PLUGIN &&
			statement.importKind !== "type"
		) {
			for (const specifier of statement.specifiers ?? []) {
				if (
					(t.ImportDefaultSpecifier.check(specifier) ||
						(t.ImportSpecifier.check(specifier) &&
							specifier.imported.name === "default")) &&
					t.Identifier.check(specifier.local)
				) {
					pluginNames.add(specifier.local.name);
				}
			}
		}
	}
	if (pluginNames.size === 0) {
		return false;
	}

	let usesServer = false;
	recast.types.visit(program, {
		visitCallExpression(n) {
			const { callee, arguments: args } = n.node;
			if (t.Identifier.check(callee) && pluginNames.has(callee.name)) {
				const options = args[0] ? extractConfigObject(args[0]) : null;
				if (
					options &&
					isEnabled(options, "start") &&
					(isEnabled(options, "ssr") || isEnabled(options, "serverFunctions"))
				) {
					usesServer = true;
				}
				return false;
			}
			this.traverse(n);
		},
	});
	return usesServer;
}

/**
 * Checks whether a plugin option is set to anything other than `false`.
 *
 * @param options The plugin's options object
 * @param name The option's name
 * @returns Whether the option is enabled
 */
function isEnabled(
	options: types.namedTypes.ObjectExpression,
	name: string
): boolean {
	const prop = options.properties.findLast(
		(property) => getStaticPropertyName(property) === name
	);
	if (!prop || !("value" in prop)) {
		return false;
	}
	const value = prop.value;
	return !(
		(t.BooleanLiteral.check(value) ||
			(t.Literal.check(value) && typeof value.value === "boolean")) &&
		value.value === false
	);
}
