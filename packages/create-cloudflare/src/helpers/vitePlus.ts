import { existsSync } from "node:fs";
import { join } from "node:path";
import { warn } from "@cloudflare/cli-shared-helpers";
import { brandColor, dim } from "@cloudflare/cli-shared-helpers/colors";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { CancelError } from "@cloudflare/cli-shared-helpers/error";
import semver from "semver";
import { readFile, readJSON, writeFile } from "./files";
import { detectPackageManager } from "./packageManagers";
import { appendYamlBlock } from "./packageOverrides";
import { isRemoteTemplate, isThirdPartyRemoteTemplate } from "./remoteTemplate";
import type { C3Context, PackageJson } from "types";

/**
 * The `vite-plus` release that the built-in starters pin. Update
 * `VITE_PLUS_NODE_VERSION` whenever this changes.
 */
export const VITE_PLUS_VERSION = "1.8.0";

/**
 * The Node.js versions supported by `VITE_PLUS_VERSION`, taken from its
 * `engines.node` field.
 */
export const VITE_PLUS_NODE_VERSION = "^22.18.0 || ^24.11.0 || >=26.0.0";

/**
 * Files that C3 writes or rewrites after copying a template. Template files
 * are already formatted, and other files may belong to the user, so only these
 * files are formatted.
 */
const C3_WRITTEN_FILES = [
	".yarnrc.yml",
	"AGENTS.md",
	"package.json",
	"pnpm-workspace.yaml",
	"tsconfig.json",
	"wrangler.json",
	"wrangler.jsonc",
];

/**
 * Checks whether the project at `projectPath` depends on Vite+.
 *
 * @param projectPath - The directory containing the project's `package.json`
 * @returns Whether `vite-plus` is listed in `dependencies` or `devDependencies`
 */
export function usesVitePlus(projectPath: string): boolean {
	const pkgJsonPath = join(projectPath, "package.json");
	if (!existsSync(pkgJsonPath)) {
		return false;
	}
	const { dependencies, devDependencies } = readJSON(
		pkgJsonPath
	) as PackageJson;
	return Boolean(dependencies?.["vite-plus"] ?? devDependencies?.["vite-plus"]);
}

/**
 * Throws if the built-in template in `templatePath` uses Vite+ and the current
 * Node.js version is not supported by Vite+. Call this before copying any
 * files so that C3 fails before it leaves a partially created project behind.
 * Remote templates may pin a different Vite+ release with a different Node.js
 * range, so they are not checked.
 *
 * @param ctx - The C3 context of the project being created
 * @param templatePath - The directory of the template files to be copied
 */
export function assertVitePlusNodeVersion(
	ctx: C3Context,
	templatePath: string
): void {
	const nodeVersion = process.versions.node;
	if (
		isRemoteTemplate(ctx) ||
		!usesVitePlus(templatePath) ||
		semver.satisfies(nodeVersion, VITE_PLUS_NODE_VERSION)
	) {
		return;
	}
	throw new Error(
		`${ctx.template.displayName} uses Vite+, which requires Node.js ${VITE_PLUS_NODE_VERSION}. You are using Node.js ${nodeVersion}. Please upgrade Node.js and try again.`
	);
}

/**
 * Vite+ does not support Yarn Plug'n'Play, which Yarn 2+ uses by default.
 * Configure the `node-modules` linker before the first install, keeping any
 * other settings in an existing `.yarnrc.yml`. A linker that the project
 * already configures is left unchanged.
 *
 * @param ctx - The C3 context of the project being created
 */
export function writeYarnNodeLinker(ctx: C3Context): void {
	if (ctx.template.frameworkCli || !usesVitePlus(ctx.project.path)) {
		return;
	}

	const { npm, version } = detectPackageManager();
	if (npm !== "yarn" || semver.lt(version, "2.0.0")) {
		return;
	}

	const yarnrcPath = join(ctx.project.path, ".yarnrc.yml");
	const original = existsSync(yarnrcPath) ? readFile(yarnrcPath) : "";
	const linker = original.match(/^nodeLinker:\s*["']?([\w-]+)/m)?.[1];
	if (linker === undefined) {
		writeFile(
			yarnrcPath,
			appendYamlBlock(original, ["nodeLinker: node-modules"])
		);
	} else if (linker !== "node-modules") {
		warn(
			`Vite+ does not support Yarn's \`${linker}\` linker. Set \`nodeLinker: node-modules\` in \`.yarnrc.yml\` and run \`yarn install\` again.`
		);
	}
}

/**
 * C3 rewrites files such as `package.json`, `wrangler.jsonc` and
 * `tsconfig.json` after copying a template. Format those files with Vite+ so
 * that `vp check` passes on a freshly created project. Formatting loads the
 * project's Vite config, so third-party remote templates are skipped to
 * avoid running their code during scaffolding.
 *
 * @param ctx - The C3 context of the project being created
 */
export async function formatVitePlusProject(ctx: C3Context): Promise<void> {
	if (
		ctx.template.frameworkCli ||
		isThirdPartyRemoteTemplate(ctx) ||
		!usesVitePlus(ctx.project.path)
	) {
		return;
	}

	const files = C3_WRITTEN_FILES.filter((file) =>
		existsSync(join(ctx.project.path, file))
	);
	if (files.length === 0) {
		return;
	}

	const { npx } = detectPackageManager();
	const fmtCmd = [npx, "vp", "fmt", ...files];
	try {
		await runCommand(fmtCmd, {
			cwd: ctx.project.path,
			silent: true,
			startText: "Formatting your application with Vite+",
			doneText: `${brandColor("formatted")} ${dim(`via \`${fmtCmd.join(" ")}\``)}`,
		});
	} catch (error) {
		if (error instanceof CancelError) {
			throw error;
		}
		warn(
			`Failed to format your application. Run \`${fmtCmd.join(" ")}\` to format it.`
		);
	}
}
