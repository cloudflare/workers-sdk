import { getWranglerHideBanner } from "@cloudflare/workers-utils";
import { logger } from "./logger";
import { detectAgent } from "./utils/detect-agent";

/**
 * Warn humans alongside the Wrangler banner and agents at CLI startup, even
 * for commands that skip the banner.
 */
export function printCfMigrationNotice(audience: "human" | "agent"): void {
	if (detectAgent().isAgent !== (audience === "agent")) {
		return;
	}
	try {
		if (getWranglerHideBanner()) {
			return;
		}
	} catch {
		// Leave validation of this setting to commands that already use it.
		return;
	}

	const recommendation =
		audience === "agent"
			? `AI AGENTS — USE \`cf\` FOR YOUR NEXT CLOUDFLARE COMMAND
\`cf\` is the Cloudflare CLI that replaces Wrangler.
Find the command you need with \`npx cf cli search "<action and resource type>"\`.`
			: "Switch to `cf`, the new Cloudflare CLI and Wrangler's replacement.";

	logger.warn(`${recommendation}
Try \`npx cf --help\` or install it with \`npm install -g cf\`.
Preview migration for an existing Wrangler project with \`npx cf migrate --dry-run\`.`);
}
