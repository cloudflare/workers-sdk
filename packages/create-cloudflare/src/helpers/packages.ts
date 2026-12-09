import { existsSync } from "node:fs";
import nodePath from "node:path";
import { updateStatus } from "@cloudflare/cli-shared-helpers";
import { brandColor, dim, red } from "@cloudflare/cli-shared-helpers/colors";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { CancelError } from "@cloudflare/cli-shared-helpers/error";
import {
	inputPrompt,
	spinner,
} from "@cloudflare/cli-shared-helpers/interactive";
import * as cliPackages from "@cloudflare/cli-shared-helpers/packages";
import { fetch } from "@cloudflare/workers-utils/http-transport";
import { detectPackageManager } from "./packageManagers";
import {
	extractIgnoredBuildPackages,
	IgnoredBuildsError,
	isPnpmIgnoredBuildsError,
} from "./pnpmBuildApprovals";
import type { C3Context } from "types";

type InstallConfig = {
	startText?: string;
	doneText?: string;
	dev?: boolean;
	force?: boolean;
	isWorkspaceRoot?: boolean;
};

/**
 * The `@cloudflare/vite-plugin` specifier for templates that use a Wrangler
 * configuration file. v2 doesn't load Wrangler configuration files, so these
 * templates install v1. The floor is the latest v1 release known to work with
 * the templates, because older v1 releases lack Vite 8 support.
 */
export const WRANGLER_VITE_PLUGIN_PACKAGE = "@cloudflare/vite-plugin@^1.72.1";

/**
 * Install a list of packages to the local project directory.
 * Automatically detects the package manager from the environment.
 */
export const installPackages = async (
	packages: string[],
	config: InstallConfig = {}
) => {
	const { npm } = detectPackageManager();
	return cliPackages.installPackages(npm, packages, config);
};

/**
 * Installs the latest version of wrangler in the project directory.
 * Automatically detects the package manager from the environment.
 */
export async function installWrangler() {
	const { npm } = detectPackageManager();
	return cliPackages.installWrangler(npm, false);
}

/**
 * Installs the latest version of the `cf` CLI in the project directory.
 * Automatically detects the package manager from the environment.
 */
export async function installCf() {
	const { npm } = detectPackageManager();
	// Like Wrangler, install the latest version even if the framework CLI already installed `cf`
	await installPackages(["cf@latest"], {
		dev: true,
		startText: `Installing cf ${dim("The Cloudflare CLI")}`,
		doneText: `${brandColor("installed")} ${dim(
			`via \`${npm} install cf --save-dev\``
		)}`,
	});
}

/**
 * Install dependencies in the project directory via `npm install` or its equivalent.
 */
export const npmInstall = async (ctx: C3Context) => {
	// Skip this step if packages have already been installed
	const nodeModulesPath = nodePath.join(ctx.project.path, "node_modules");
	if (existsSync(nodeModulesPath)) {
		return;
	}

	const { npm } = detectPackageManager();

	if (npm === "pnpm") {
		await pnpmInstallWithBuildApprovalRetry(npm);
		return;
	}

	await runCommand([npm, "install"], {
		silent: true,
		startText: "Installing dependencies",
		doneText: `${brandColor("installed")} ${dim(`via \`${npm} install\``)}`,
	});
};

/**
 * Run `pnpm install` under our own spinner so that on failure we don't dump
 * the captured pnpm transcript into the spinner's stop line.
 */
const runPnpmInstallQuiet = async (
	npm: string,
	startText: string
): Promise<void> => {
	const s = spinner();
	s.start(startText);
	try {
		await runCommand([npm, "install"], { silent: true, useSpinner: false });
		s.stop(`${brandColor("installed")} ${dim(`via \`${npm} install\``)}`);
	} catch (err) {
		s.stop(red("install failed"));
		throw err;
	}
};

const pnpmInstallWithBuildApprovalRetry = async (
	npm: string
): Promise<void> => {
	try {
		await runPnpmInstallQuiet(npm, "Installing dependencies");
		return;
	} catch (err) {
		if (!isPnpmIgnoredBuildsError(err)) {
			throw err;
		}
		await recoverFromIgnoredBuilds(npm, err);
	}
};

// Sentinel for "stdin closed before the prompt was answered", to
// distinguish from a normal `CancelError`. Both map to `IgnoredBuildsError`.
const STDIN_EOF_MARKER = "__c3_stdin_eof__";
const isStdinEOFError = (err: unknown): boolean =>
	err instanceof Error && err.message === STDIN_EOF_MARKER;

/**
 * Race the approve-builds confirm prompt against stdin's `end` event. In a
 * TTY the event never fires; in the e2e harness the prompt resolves first;
 * in a fully non-interactive shell (no TTY, stdin at EOF) we reject with a
 * sentinel so the caller can convert it to `IgnoredBuildsError` instead of
 * letting the process exit silently with code 0.
 */
const promptOrEOF = async (packages: string[]): Promise<boolean> => {
	const prompt = inputPrompt<boolean>({
		type: "confirm",
		question: `Run \`pnpm approve-builds ${packages.join(" ")}\` and retry the install?`,
		label: "approve-builds",
		defaultValue: true,
		throwOnError: true,
	});

	// A real terminal won't EOF on its own; no need for the race.
	if (process.stdin.isTTY) {
		return prompt;
	}

	let onEnd: (() => void) | undefined;
	const eof = new Promise<boolean>((_, reject) => {
		onEnd = () => reject(new Error(STDIN_EOF_MARKER));
		process.stdin.once("end", onEnd);
		// Keep the event loop alive so the `end` event can fire.
		process.stdin.resume();
	});

	// Swallow late prompt rejections (e.g. after EOF wins the race) so they
	// don't surface as unhandled rejections.
	prompt.catch(() => {});

	try {
		return await Promise.race([prompt, eof]);
	} finally {
		if (onEnd) {
			process.stdin.removeListener("end", onEnd);
		}
	}
};

const recoverFromIgnoredBuilds = async (
	npm: string,
	originalErr: Error
): Promise<void> => {
	const packages = extractIgnoredBuildPackages(originalErr);

	if (packages.length === 0) {
		// Flagged ignored builds but couldn't parse the list — bail out
		// rather than guess.
		throw new IgnoredBuildsError([], originalErr);
	}

	updateStatus(
		`${red("pnpm refused to run build scripts for:")} ${packages.join(", ")}`
	);

	let approve: boolean;
	try {
		approve = await promptOrEOF(packages);
	} catch (promptErr) {
		if (promptErr instanceof CancelError || isStdinEOFError(promptErr)) {
			throw new IgnoredBuildsError(packages, originalErr);
		}
		throw promptErr;
	}

	if (!approve) {
		throw new IgnoredBuildsError(packages, originalErr);
	}

	// Non-interactive when packages are listed explicitly.
	await runCommand([npm, "approve-builds", ...packages], {
		silent: true,
		startText: "Approving dependency build scripts",
		doneText: `${brandColor("approved")} ${dim(packages.join(", "))}`,
	});

	try {
		await runPnpmInstallQuiet(npm, "Re-running install");
	} catch (retryErr) {
		if (isPnpmIgnoredBuildsError(retryErr)) {
			throw new IgnoredBuildsError(
				extractIgnoredBuildPackages(retryErr),
				retryErr
			);
		}
		throw retryErr;
	}
};

type NpmInfoResponse = {
	"dist-tags": { latest: string };
};

/**
 * Get the latest version of an npm package by making a request to the npm REST API.
 */
export async function getLatestPackageVersion(packageSpecifier: string) {
	const resp = await fetch(`https://registry.npmjs.org/${packageSpecifier}`);
	const npmInfo = (await resp.json()) as NpmInfoResponse;
	return npmInfo["dist-tags"].latest;
}
