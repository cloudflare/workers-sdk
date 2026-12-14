import { existsSync, writeFileSync } from "node:fs";
import { dirname, posix, relative, resolve, sep } from "node:path";
import { parseFile } from "@cloudflare/shared-ast-primitives";
import * as recast from "recast";
import { AutoConfigFrameworkConfigurationError } from "../errors";
import { Framework } from "./framework-class";
import { renderHonoXViteConfig } from "./utils/honox-vite-config";
import { readPackageJson } from "./utils/packages";
import {
	assertViteConfigCanBeTransformed,
	getStaticPropertyName,
	getViteConfigPath,
	hasViteConfig,
	transformViteConfig,
} from "./utils/vite-config";
import { installCloudflareVitePlugin } from "./utils/vite-plugin";
import { CF_VITE_PLUGIN_VERSION_RANGE } from "./utils/vite-plugin-version";
import { createViteConfig } from "./vite";
import type { WranglerConfig } from "../types";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";
import type { PackageJSON, PackageManager } from "@cloudflare/workers-utils";

const t = recast.types.namedTypes;

/** The app's entry files that Hono's own Vite plugins use when none is configured */
const DEFAULT_ENTRIES = ["src/index.ts", "src/index.tsx"];

/** The app's entry file that HonoX uses when none is configured */
const HONOX_DEFAULT_ENTRIES = ["app/server.ts"];

/**
 * Sets a Hono app up to build with Vite and the Cloudflare plugin, as in Hono's Workers + Vite
 * starter. Hono's own dev server and build plugins are replaced, since the Cloudflare plugin
 * runs and builds the app itself.
 *
 * A HonoX app is set up the same way, keeping its own Vite plugin, which builds the app's client
 * files and finds its islands. The Cloudflare plugin builds the Worker, which serves those
 * files as its assets.
 */
export class Hono extends Framework {
	async configure({
		dryRun,
		projectPath,
		packageManager,
		isWorkspaceRoot,
		target,
		wranglerConfig,
	}: ConfigurationOptions): Promise<ConfigurationResults> {
		const packageJson = readPackageJson(projectPath);
		const dependencies = {
			...packageJson?.dependencies,
			...packageJson?.devDependencies,
		};
		const isHonoX = "honox" in dependencies;

		const viteConfigExists = hasViteConfig(projectPath);
		if (viteConfigExists) {
			assertViteConfigCanBeTransformed(projectPath);
		}
		if (isHonoX && !viteConfigExists) {
			throw new AutoConfigFrameworkConfigurationError(
				"cf can't set up a HonoX project without a Vite config automatically yet.",
				{ telemetryMessage: "autoconfig honox vite config missing" }
			);
		}
		// Reading the config rejects one that can't be set up before anything changes
		const honoXEntry = isHonoX
			? renderHonoXViteConfig(getViteConfigPath(projectPath)).entry
			: undefined;
		const honoVitePlugins = viteConfigExists
			? readHonoVitePlugins(projectPath)
			: { names: [], buildEntries: [], devServerEntries: [] };
		// Hono's build plugin combines the handlers of every entry file into one Worker, which a
		// single entry point can't do
		if (honoVitePlugins.buildEntries.length > 1) {
			throw new AutoConfigFrameworkConfigurationError(
				`cf can't set up a Hono build that combines several entry files automatically yet: ${honoVitePlugins.buildEntries
					.map((file) => `\`${file}\``)
					.join(", ")}.`,
				{ telemetryMessage: "autoconfig hono multiple build entries" }
			);
		}
		const entrypoint = isHonoX
			? findEntrypoint(
					projectPath,
					// A HonoX app's Wrangler config points to its build output
					undefined,
					[
						...honoVitePlugins.buildEntries,
						// Vite reads a path that starts with a slash from the project's root
						...(honoXEntry === undefined
							? []
							: [honoXEntry.replace(/^\/+/, "")]),
					],
					{ app: "HonoX app", defaultEntries: HONOX_DEFAULT_ENTRIES }
				)
			: findEntrypoint(
					projectPath,
					wranglerConfig,
					[
						...honoVitePlugins.buildEntries,
						...honoVitePlugins.devServerEntries,
					],
					{ app: "Hono app", defaultEntries: DEFAULT_ENTRIES }
				);

		if (!dryRun) {
			await installCloudflareVitePlugin({
				packageManager: packageManager.type,
				isWorkspaceRoot,
				projectPath,
				version: CF_VITE_PLUGIN_VERSION_RANGE,
			});

			if (viteConfigExists) {
				transformViteConfig(projectPath, {
					target,
					incompatibleVitePlugins: honoVitePlugins.names,
				});
				if (isHonoX) {
					const viteConfigPath = getViteConfigPath(projectPath);
					const { code } = renderHonoXViteConfig(viteConfigPath);
					if (code !== null) {
						writeFileSync(viteConfigPath, code);
					}
				}
			} else {
				createViteConfig(projectPath, target);
			}
		}

		return {
			buildTool: "vite",
			workerConfig: { entrypoint: `./${entrypoint}` },
			// HonoX's client files are built by a separate step, which the project's `build`
			// script runs before building the Worker
			...(isHonoX && {
				buildCommandOverride: getHonoXBuildCommand(packageJson, packageManager),
			}),
		};
	}
}

/**
 * Finds the command that builds a HonoX project. HonoX builds the app's client files in a step
 * of its own, which the project's `build` script runs before it builds the Worker, so a bare
 * `vite build` isn't enough.
 *
 * @param packageJson The project's `package.json`
 * @param packageManager The project's package manager
 * @returns The command that runs the project's `build` script, or else both build steps, if it is a HonoX project
 */
export function getHonoXBuildCommand(
	packageJson: PackageJSON | undefined,
	packageManager: PackageManager
): string | undefined {
	const isHonoX =
		packageJson?.dependencies?.honox !== undefined ||
		packageJson?.devDependencies?.honox !== undefined;
	if (!isHonoX) {
		return undefined;
	}
	const build = packageJson?.scripts?.build;
	// A script that hands over to `cf build` would run this command again
	return typeof build === "string" && !/^\s*cf\s+build\b/.test(build)
		? `${packageManager.type} run build`
		: `${packageManager.npx} vite build --mode client && ${packageManager.npx} vite build`;
}

/**
 * Reads the plugins from Hono's `@hono/vite-dev-server` and `@hono/vite-build` packages in the
 * project's Vite config.
 *
 * @param projectPath The project's path
 * @returns The plugins' local names, and the app entries given to each
 */
function readHonoVitePlugins(projectPath: string): {
	names: string[];
	buildEntries: string[];
	devServerEntries: string[];
} {
	const ast = parseFile(getViteConfigPath(projectPath));
	const devServerNames = new Set<string>();
	const buildNames = new Set<string>();
	const devServerEntries: string[] = [];
	const buildEntries: string[] = [];
	if (!ast) {
		return { names: [], buildEntries: [], devServerEntries: [] };
	}

	for (const statement of ast.body) {
		if (!t.ImportDeclaration.check(statement)) {
			continue;
		}
		const source = String(statement.source.value);
		const names =
			source === "@hono/vite-dev-server"
				? devServerNames
				: source === "@hono/vite-build" ||
					  source.startsWith("@hono/vite-build/")
					? buildNames
					: undefined;
		for (const specifier of statement.specifiers ?? []) {
			if (
				names &&
				t.ImportDefaultSpecifier.check(specifier) &&
				specifier.local
			) {
				names.add(String(specifier.local.name));
			}
		}
	}

	recast.visit(ast, {
		visitCallExpression(path) {
			const { callee, arguments: [options] = [] } = path.node;
			const entries = !t.Identifier.check(callee)
				? undefined
				: devServerNames.has(callee.name)
					? devServerEntries
					: buildNames.has(callee.name)
						? buildEntries
						: undefined;
			if (entries && t.ObjectExpression.check(options)) {
				const entry = options.properties.find(
					(property) => getStaticPropertyName(property) === "entry"
				);
				if (t.Property.check(entry) || t.ObjectProperty.check(entry)) {
					const values = t.ArrayExpression.check(entry.value)
						? entry.value.elements
						: [entry.value];
					for (const value of values) {
						if (
							(t.StringLiteral.check(value) || t.Literal.check(value)) &&
							typeof value.value === "string"
						) {
							entries.push(value.value);
						}
					}
				}
			}
			this.traverse(path);
		},
	});

	return {
		names: [...devServerNames, ...buildNames],
		buildEntries,
		devServerEntries,
	};
}

/**
 * Finds the file that exports the Hono app: the Worker entry point in the project's Wrangler
 * config, else the entry given to Hono's Vite plugins, else one of their default entries.
 *
 * @param projectPath The project's path
 * @param wranglerConfig The project's Wrangler config, if any
 * @param vitePluginEntries The entries given to Hono's Vite plugins
 * @param options The kind of app, and the entry files that its Vite plugins use when none is configured
 * @returns The entry file, relative to the project
 * @throws {AutoConfigFrameworkConfigurationError} If there is no such file, or it doesn't export the app
 */
function findEntrypoint(
	projectPath: string,
	wranglerConfig: WranglerConfig | undefined,
	vitePluginEntries: string[],
	{ app, defaultEntries }: { app: string; defaultEntries: string[] }
): string {
	const wranglerEntries =
		wranglerConfig?.main === undefined
			? []
			: [
					resolve(
						wranglerConfig.configPath
							? dirname(wranglerConfig.configPath)
							: projectPath,
						wranglerConfig.main
					),
				];
	const entry = [...wranglerEntries, ...vitePluginEntries, ...defaultEntries]
		.map((file) => resolve(projectPath, file))
		.find((file) => existsSync(file));
	if (entry === undefined) {
		throw new AutoConfigFrameworkConfigurationError(
			`Could not find the ${app}'s entry file. cf looks for the \`entry\` given to its Vite plugins, or else ${defaultEntries.map((file) => `\`${file}\``).join(" or ")}.`,
			{ telemetryMessage: "autoconfig hono entry missing" }
		);
	}

	const entrypoint = relative(projectPath, entry).split(sep).join(posix.sep);
	if (!hasDefaultExport(entry)) {
		throw new AutoConfigFrameworkConfigurationError(
			`\`${entrypoint}\` doesn't export the ${app}, so it can't run as a Worker. Export the app with \`export default app\`, and start any Node.js server from a separate file.`,
			{ telemetryMessage: "autoconfig hono entry without default export" }
		);
	}

	return entrypoint;
}

function hasDefaultExport(file: string): boolean {
	return (
		parseFile(file)?.body.some(
			(statement) =>
				t.ExportDefaultDeclaration.check(statement) ||
				(t.ExportNamedDeclaration.check(statement) &&
					(statement.specifiers ?? []).some(
						(specifier) =>
							t.Identifier.check(specifier.exported) &&
							specifier.exported.name === "default"
					))
		) ?? false
	);
}
