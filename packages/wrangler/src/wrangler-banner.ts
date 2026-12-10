import { createHash } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
	getGlobalWranglerCachePath,
	getWranglerHideBanner,
} from "@cloudflare/workers-utils";
import chalk from "chalk";
import semiver from "semiver";
import supportsColor from "supports-color";
import { version as wranglerVersion } from "../package.json";
import { LOGGER_LEVELS, logger } from "./logger";
import { updateCheck } from "./update-check";
import { getActiveProfile, getAuthFromEnv } from "./user";
import { detectAgent } from "./utils/detect-agent";

const MIN_NODE_VERSION = "22.19.0";

// Grace period for a cached update-check result to settle. One event loop
// tick is enough for a /tmp readFile (<1 ms on SSD). On cache miss the
// timer fires and the banner prints instantly without blocking on the network.
const UPDATE_CHECK_GRACE_MS = 100;

const CF_NOTICE_FALLBACK_TTL_MS = 24 * 60 * 60 * 1000;
const AGENT_SESSION_ENV_VARS = new Map([
	["codex", "CODEX_THREAD_ID"],
	["opencode", "OPENCODE_SESSION_ID"],
	["claude-code", "CLAUDE_CODE_SESSION_ID"],
]);
const CF_DOCS = "Read the docs at https://developers.cloudflare.com/cf/";
const CF_RECOMMENDATION = `\`cf\` 1.0 is now Cloudflare's recommended default CLI.
Use it alongside Wrangler for account and platform resource tasks, and find commands in plain language.
For Workers, \`cf\` offers typed configuration and reusable builds.`;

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
	if (performUpdateCheck) {
		// Race the update check against a short grace period. On a cache
		// hit the library's readFile I/O completes within the first event-
		// loop tick (<1 ms on SSD), so the result is almost always available.
		// On a cache miss or slow network the timer wins and the banner
		// prints immediately — no blocking.
		const updateResult = await Promise.race([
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

	const agent = detectAgent();
	if (agent.isAgent) {
		if (
			LOGGER_LEVELS[logger.loggerLevel] >= LOGGER_LEVELS.warn &&
			(await claimCfNotice(agent.id))
		) {
			logger.warn(
				`USE \`cf\`, THE CLOUDFLARE CLI
${CF_RECOMMENDATION}

Global install (\`npm install -g cf@latest\`) or read-only migration preview (\`npx cf migrate --dry-run\`).
Each option requires explicit user approval before running or installing \`cf\` or changing the project.
${CF_DOCS}
This notice is shown once per session (or set WRANGLER_HIDE_BANNER=true).`
			);
		}
	} else if (process.stderr.isTTY) {
		logger.warn(
			`${CF_RECOMMENDATION}
Install globally with \`npm install -g cf@latest\`.
Preview migrating this Worker with \`npx cf migrate --dry-run\`.
${CF_DOCS}`
		);
	}
}

async function claimCfNotice(agentId: string | null): Promise<boolean> {
	const sessionEnvVar = agentId && AGENT_SESSION_ENV_VARS.get(agentId);
	const sessionId = sessionEnvVar && process.env[sessionEnvVar];
	try {
		const cacheDir = path.join(getGlobalWranglerCachePath(), "cf-notice");
		await mkdir(cacheDir, { recursive: true });
		const key = createHash("sha256")
			.update(
				JSON.stringify([
					agentId,
					sessionId || null,
					sessionId ? null : process.cwd(),
				])
			)
			.digest("hex");
		let marker = key;

		if (!sessionId) {
			const now = Date.now();
			const day = Math.floor(now / CF_NOTICE_FALLBACK_TTL_MS);
			// The previous day's marker may still be inside the rolling 24-hour window.
			const previous = await stat(
				path.join(cacheDir, `${key}-${day - 1}`)
			).catch(() => undefined);
			if (previous && now - previous.mtimeMs < CF_NOTICE_FALLBACK_TTL_MS) {
				return false;
			}
			marker = `${key}-${day}`;
		}

		// Claim the notice atomically across Wrangler processes in the same session.
		return await writeFile(path.join(cacheDir, marker), "", {
			flag: "wx",
		}).then(
			() => true,
			(error: unknown) =>
				!(error instanceof Error && "code" in error && error.code === "EEXIST")
		);
	} catch {
		// Keep the notice available if the cache cannot be written.
		return true;
	}
}
