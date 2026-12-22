import { UserError } from "@cloudflare/workers-utils";
import dedent from "ts-dedent";
import { fetchResult } from "../../cfetch";
import { createCommand } from "../../core/create-command";
import { confirm } from "../../dialogs";
import { logger } from "../../logger";
import { requireAuth } from "../../user";
import { printResourceLocation } from "../../utils/is-local";
import { getDatabaseByNameOrBinding } from "../utils";
import { getBookmarkIdFromTimestamp, throwIfDatabaseIsAlpha } from "./utils";
import type { RestoreBookmarkResponse } from "./types";
import type { ComplianceConfig } from "@cloudflare/workers-utils";

export const d1TimeTravelRestoreCommand = createCommand({
	metadata: {
		description: "Restore a database back to a specific point-in-time",
		epilogue: dedent`
			This command acts on remote D1 Databases.

			For more information about Time Travel, see https://developers.cloudflare.com/d1/reference/time-travel/`,
		status: "stable",
		owner: "Product: D1",
	},
	behaviour: {
		supportTemporary: true,
		printBanner: (args) => !args.json,
	},
	args: {
		database: {
			type: "string",
			demandOption: true,
			description: "The name or binding of the DB",
		},
		bookmark: {
			type: "string",
			description: "Bookmark to use for time travel",
		},
		timestamp: {
			type: "string",
			description:
				"Unix (seconds since epoch) or RFC3339 timestamp (for example, 2023-07-13T08:46:42.228Z) to restore to. Use a timestamp within your plan's retention window: 7 days on Workers Free or 30 days on Workers Paid.",
		},
		json: {
			type: "boolean",
			description: "Return output as JSON",
			default: false,
		},
	},
	positionalArgs: ["database"],
	validateArgs(args) {
		if (args.timestamp && args.bookmark) {
			throw new UserError(
				"Cannot use --timestamp and --bookmark together. Provide only one: --timestamp to restore to a point in time, or --bookmark to restore to a specific bookmark.",
				{
					telemetryMessage:
						"d1 time travel restore conflicting timestamp and bookmark",
				}
			);
		} else if (!args.timestamp && !args.bookmark) {
			throw new UserError(
				"Missing required option --timestamp or --bookmark. Provide --timestamp to restore to a point in time (e.g. --timestamp=2023-07-13T08:46:42.228Z), or --bookmark to restore to a specific bookmark.",
				{
					telemetryMessage:
						"d1 time travel restore missing timestamp or bookmark",
				}
			);
		}
	},
	async handler({ database, json, timestamp, bookmark }, { config }) {
		// bookmark
		const accountId = await requireAuth(config);
		if (!json) {
			printResourceLocation("remote");
		}
		const db = await getDatabaseByNameOrBinding(config, accountId, database);
		await throwIfDatabaseIsAlpha(config, accountId, db.uuid);
		const searchParams = new URLSearchParams();

		if (timestamp) {
			const bookmarkResult = await getBookmarkIdFromTimestamp(
				config,
				accountId,
				db.uuid,
				timestamp
			);

			searchParams.set("bookmark", bookmarkResult.bookmark);
		} else if (bookmark) {
			searchParams.set("bookmark", bookmark);
		}

		if (json) {
			const result = await handleRestore(
				config,
				accountId,
				db.uuid,
				searchParams
			);
			logger.log(JSON.stringify(result, null, 2));
		} else {
			logger.log(`🚧 Restoring database ${database} from bookmark ${searchParams.get(
				"bookmark"
			)}
			`);
			logger.log(`⚠️ This will overwrite all data in database ${database}. \nIn-flight queries and transactions will be cancelled.
			`);
			if (await confirm("OK to proceed (y/N)", { defaultValue: false })) {
				logger.log("⚡️ Time travel in progress...");
				const result = await handleRestore(
					config,
					accountId,
					db.uuid,
					searchParams
				);
				logger.log(`✅ Database ${database} restored back to bookmark ${result.bookmark}
				`);
				logger.log(
					`↩️ To undo this operation, you can restore to the previous bookmark: ${result.previous_bookmark}`
				);
			}
		}
	},
});

const handleRestore = async (
	complianceConfig: ComplianceConfig,
	accountId: string,
	databaseId: string,
	searchParams: URLSearchParams
) => {
	return await fetchResult<RestoreBookmarkResponse>(
		complianceConfig,
		`/accounts/${accountId}/d1/database/${databaseId}/time_travel/restore?${searchParams.toString()}`,
		{
			headers: {
				"Content-Type": "application/json",
			},
			method: "POST",
		}
	);
};
