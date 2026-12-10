import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePackageJSON } from "@cloudflare/workers-utils";
import { Framework } from "./framework-class";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";

/** The files Void reads its settings from: `void.config.ts`, or the legacy `void.json` */
const VOID_CONFIG_FILES = ["void.config.ts", "void.json"];

/**
 * The configuration files where Void apps add `voidPlugin()`: the Vite config, or the config of
 * a framework that sets its Vite plugins itself, such as Astro or Nuxt
 */
const PLUGIN_CONFIG_FILES = ["vite", "astro", "nuxt"].flatMap((name) =>
	["js", "mjs", "cjs", "ts", "mts", "cts"].map((ext) => `${name}.config.${ext}`)
);

/** An import of the `void` package itself, which exports `voidPlugin()` */
const VOID_IMPORT =
	/\bfrom\s*["']void["']|\b(?:import|require)\s*\(\s*["']void["']\s*\)/;

export const VOID_CONFIGURATION_DESCRIPTION =
	"Void builds, provisions and deploys this app with `void deploy --platform cloudflare`, so the project is left unchanged";

export const VOID_CF_BUILD_ERROR =
	"cf can't build or deploy Void apps. Void builds and deploys them itself: run `npx void deploy --platform cloudflare`.";

/**
 * Detects a Void app (https://void.cloud). Void wraps frameworks such as Nuxt, Astro and
 * SvelteKit, so a Void app is detected as Void even when it also uses one of them.
 *
 * The project must depend on `void` and also use it, through `void.config.ts`, `void.json`
 * or an import of `void` in its Vite or framework config, since an unrelated, older package
 * was published under the same name.
 *
 * @param projectPath The path of the project
 * @returns Whether the project is a Void app
 */
export function isVoidProject(projectPath: string): boolean {
	const packageJsonPath = join(projectPath, "package.json");
	if (!existsSync(packageJsonPath)) {
		return false;
	}
	try {
		const { dependencies, devDependencies } = parsePackageJSON(
			readFileSync(packageJsonPath, "utf8"),
			packageJsonPath
		);
		if (!("void" in { ...dependencies, ...devDependencies })) {
			return false;
		}
		return (
			VOID_CONFIG_FILES.some((file) => existsSync(join(projectPath, file))) ||
			PLUGIN_CONFIG_FILES.some((file) => {
				const configPath = join(projectPath, file);
				return (
					existsSync(configPath) &&
					VOID_IMPORT.test(readFileSync(configPath, "utf8"))
				);
			})
		);
	} catch {
		return false;
	}
}

/**
 * Void builds the app, provisions its resources, generates its own Wrangler configuration and
 * deploys it with `void deploy --platform cloudflare`. Setup only reports that command.
 */
export class Void extends Framework {
	configure({ packageManager }: ConfigurationOptions): ConfigurationResults {
		return {
			workerConfig: null,
			deployedByFramework: true,
			deployCommandOverride: `${packageManager.npx} void deploy --platform cloudflare`,
		};
	}

	configurationDescription = VOID_CONFIGURATION_DESCRIPTION;
}
