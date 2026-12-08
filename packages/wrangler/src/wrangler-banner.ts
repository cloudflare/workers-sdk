import { stripVTControlCharacters } from "node:util";
import { getWranglerHideBanner } from "@cloudflare/workers-utils";
import chalk from "chalk";
import semiver from "semiver";
import supportsColor from "supports-color";
import { version as wranglerVersion } from "../package.json";
import { printCfMigrationNotice } from "./cf-migration-notice";
import { logger } from "./logger";
import { updateCheck } from "./update-check";
import { getActiveProfile, getAuthFromEnv } from "./user";
import type { NpmVersionCheckResult } from "@cloudflare/workers-utils";

const MIN_NODE_VERSION = "22.12.0";

// Grace period for a cached update-check result to settle. One event loop
// tick is enough for a /tmp readFile (<1 ms on SSD). On cache miss the
// timer fires and the banner prints instantly without blocking on the network.
const UPDATE_CHECK_GRACE_MS = 100;

// The WRANGLER_PRERELEASE_LABEL is provided at esbuild time as a `define` for beta releases.
// Otherwise it is left undefined, which signals that this isn't a prerelease
declare const WRANGLER_PRERELEASE_LABEL: string;

export async function printWranglerBanner(
	performUpdateCheck = true,
	showActiveProfile = true
) {
	if (getWranglerHideBanner()) {
		return;
	}

	let text =
		typeof WRANGLER_PRERELEASE_LABEL === "undefined"
			? ` ⛅️ wrangler ${wranglerVersion}`
			: ` ⛅️ wrangler ${wranglerVersion} (${chalk.blue(WRANGLER_PRERELEASE_LABEL)})`;
	let updateResult: NpmVersionCheckResult | undefined;
	if (performUpdateCheck) {
		// Race the update check against a short grace period. On a cache
		// hit the library's readFile I/O completes within the first event-
		// loop tick (<1 ms on SSD), so the result is almost always available.
		// On a cache miss or slow network the timer wins and the banner
		// prints immediately — no blocking.
		updateResult = await Promise.race([
			updateCheck(),
			new Promise<undefined>((resolve) => {
				const timer = setTimeout(
					() => resolve(undefined),
					UPDATE_CHECK_GRACE_MS
				);
				timer.unref();
			}),
		]);
		if (updateResult?.status === "update-available") {
			text += ` (update available ${chalk.green(updateResult.latest)})`;
		}
	}

	logger.log(
		"\n" +
			text +
			"\n" +
			(supportsColor.stdout
				? chalk.hex("#FF8800")(
						"─".repeat(stripVTControlCharacters(text).length)
					)
				: "─".repeat(text.length))
	);

	if (showActiveProfile && getAuthFromEnv() === undefined) {
		const resolvedProfile = getActiveProfile();
		if (resolvedProfile !== "default") {
			logger.log(`Active profile: ${chalk.blue(resolvedProfile)}`);
		}
	}

	if (semiver(process.versions.node, MIN_NODE_VERSION) < 0) {
		logger.warn(
			`Wrangler requires at least Node.js v${MIN_NODE_VERSION}. You are using v${process.versions.node}. Please update your version of Node.js.`
		);
	}

	// Log a slightly more noticeable message if this is a major bump
	if (updateResult?.status === "update-available") {
		const currentMajor = parseInt(wranglerVersion.split(".")[0]);
		const newMajor = parseInt(updateResult.latest.split(".")[0]);
		if (newMajor > currentMajor) {
			logger.warn(
				`The version of Wrangler you are using is now out-of-date.
Please update to the latest version to prevent critical errors.
Run \`npm install --save-dev wrangler@${newMajor}\` to update to the latest version.
After installation, run Wrangler with \`npx wrangler\`.`
			);
		}
	}

	if (process.stdout.isTTY) {
		printCfMigrationNotice("human");
	}
}
