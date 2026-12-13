import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { isFileLoadingAllowed, normalizePath } from "vite";
import { CONFIG_FILENAME } from "../plugin-config";
import { cleanUrl, createPlugin } from "../utils";

/**
 * Plugin to load the modules that `cloudflare.config.ts` imports when a Worker imports them in dev.
 *
 * The config plugin adds the config's imports to `server.fs.deny` so that the dev server doesn't
 * serve them over HTTP. Vite applies the same list when an environment reads a module from disk, so
 * without this plugin a Worker fails to load a module that it shares with the config. The `load`
 * hook runs after other plugins' and reads only the config's imports that Vite refuses to read.
 * It covers ordinary imports: Vite rejects denied files imported with queries such as `?raw` before
 * any `load` hook runs.
 */
export const configDependenciesPlugin = createPlugin(
	"config-dependencies",
	(ctx) => {
		return {
			apply: "serve",
			applyToEnvironment(environment) {
				return ctx.getWorkerConfig(environment.name) !== undefined;
			},
			load: {
				order: "post",
				async handler(id) {
					if (ctx.resolvedPluginConfig.type === "preview") {
						return;
					}

					const filePath = normalizePath(cleanUrl(id));
					const configPath = Array.from(
						ctx.resolvedPluginConfig.configPaths
					).find(
						(dependencyPath) => normalizePath(dependencyPath) === filePath
					);
					// Leave files that Vite is allowed to read to Vite's own loader
					if (
						configPath === undefined ||
						isFileLoadingAllowed(ctx.resolvedViteConfig, filePath)
					) {
						return;
					}

					// The config file itself stays denied; only the modules it imports are loaded here
					const configFilePath = path.resolve(
						ctx.resolvedViteConfig.root,
						CONFIG_FILENAME
					);
					const configFileRealPath = await fsp
						.realpath(configFilePath)
						.catch(() => configFilePath);
					if (
						filePath === normalizePath(configFilePath) ||
						filePath === normalizePath(configFileRealPath)
					) {
						return;
					}

					// Vite registers the files it reads with its watcher, so do the same
					this.addWatchFile(configPath);
					return fsp.readFile(configPath, "utf-8");
				},
			},
		};
	}
);
