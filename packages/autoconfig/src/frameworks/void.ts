import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFile } from "@cloudflare/shared-ast-primitives";
import { parsePackageJSON } from "@cloudflare/workers-utils";
import * as recast from "recast";
import { Framework } from "./framework-class";
import { getInstalledPackageVersion } from "./utils/packages";
import type { AutoConfigFrameworkPackageInfo } from ".";
import type { AutoConfigContext } from "../context";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";

const VOID_CONFIG_FILES = ["void.config.ts", "void.json"];

/** Astro and Nuxt set Vite plugins in their own config, so Void apps on them add `voidPlugin()` there */
const PLUGIN_CONFIG_FILES = ["vite", "astro", "nuxt"].flatMap((name) =>
	["js", "mjs", "cjs", "ts", "mts", "cts"].map((ext) => `${name}.config.${ext}`)
);

export const VOID_CONFIGURATION_DESCRIPTION =
	"Void builds, provisions and deploys this app with `void deploy --platform cloudflare`, so the project is left unchanged";

/**
 * Parses the config rather than searching its text, so a commented-out or quoted import of `void`
 * doesn't make the project a Void app.
 *
 * @param configPath The path of a Vite or framework configuration file
 * @returns Whether the file imports or requires the `void` package
 */
function importsVoid(configPath: string): boolean {
	const program = parseFile(configPath);
	if (!program) {
		return false;
	}
	const isVoidSource = (node: unknown) =>
		typeof node === "object" &&
		node !== null &&
		"value" in node &&
		node.value === "void";
	let found = false;
	recast.visit(program, {
		visitImportDeclaration(path) {
			found ||= isVoidSource(path.node.source);
			return false;
		},
		visitImportExpression(path) {
			found ||= isVoidSource(path.node.source);
			this.traverse(path);
		},
		visitCallExpression(path) {
			const { callee, arguments: args } = path.node;
			const isRequireOrImport =
				callee.type === "Import" ||
				(callee.type === "Identifier" && callee.name === "require");
			found ||= isRequireOrImport && isVoidSource(args[0]);
			this.traverse(path);
		},
	});
	return found;
}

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
				return existsSync(configPath) && importsVoid(configPath);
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
	/**
	 * Void's setup only reports its deploy command, so it doesn't need Void installed: a fresh
	 * checkout is still set up. An installed Void is checked against the supported versions.
	 *
	 * @param projectPath The path of the project
	 * @param frameworkPackageInfo The `void` package's supported versions
	 * @param context The autoconfig context
	 */
	validateFrameworkVersion(
		projectPath: string,
		frameworkPackageInfo: AutoConfigFrameworkPackageInfo,
		context: AutoConfigContext
	) {
		if (getInstalledPackageVersion(frameworkPackageInfo.name, projectPath)) {
			super.validateFrameworkVersion(
				projectPath,
				frameworkPackageInfo,
				context
			);
		}
	}

	configure({ packageManager }: ConfigurationOptions): ConfigurationResults {
		return {
			workerConfig: null,
			deployedByFramework: true,
			deployCommandOverride: `${packageManager.npx} void deploy --platform cloudflare`,
			versionCommandOverride: null,
		};
	}

	configurationDescription = VOID_CONFIGURATION_DESCRIPTION;
}
