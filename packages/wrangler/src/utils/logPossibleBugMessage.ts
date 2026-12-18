import { logger } from "../logger";
import { updateCheck } from "../update-check";
import { fgGreenColor, resetColor } from "./constants";
import { isBun } from "./is-bun";
import { isOpenNextProject } from "./is-open-next-project";

/**
 * Write a message to the log that tells the user what they might do after we have reported an unexpected error.
 */
export async function logPossibleBugMessage() {
	if (isBun()) {
		logger.warn(
			`Wrangler does not support the Bun runtime. Please try this command again using Node.js via \`npm\` or \`pnpm\`. Alternatively, make sure you're not passing the \`--bun\` flag when running \`bun run wrangler ...\``
		);
		return;
	}
	const { issueUrl, hint } = await getBugReportInfo();
	logger.log(
		`${fgGreenColor}%s${resetColor}`,
		`If you think this is a bug then please create an issue at ${issueUrl}`
	);
	if (hint) {
		logger.warn(hint);
	}
	const result = await updateCheck();
	if (result.status === "update-available") {
		logger.log(
			`Note that there is a newer version of Wrangler available (${result.latest}). Consider checking whether upgrading resolves this error.`
		);
	}
}

/**
 * Create error notes pointing to the project's issue tracker, with framework guidance.
 */
export async function getPossibleBugNotes(): Promise<{ text: string }[]> {
	const { issueUrl, hint } = await getBugReportInfo();
	return [
		{
			text: `\nIf you think this is a bug, please open an issue at: ${issueUrl}`,
		},
		...(hint ? [{ text: hint }] : []),
	];
}

async function getBugReportInfo() {
	const isOpenNext = await isOpenNextProject(process.cwd());
	return {
		issueUrl: isOpenNext
			? "https://github.com/opennextjs/opennextjs-cloudflare/issues/new/choose"
			: "https://github.com/cloudflare/workers-sdk/issues/new/choose",
		hint: isOpenNext
			? "We recommend using vinext instead of OpenNext for Next.js applications on Cloudflare Workers. Learn more: https://github.com/cloudflare/vinext"
			: undefined,
	};
}
