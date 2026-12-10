import { statSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {
	spinner,
	spinnerWhile,
} from "@cloudflare/cli-shared-helpers/interactive";
import { APIError, UserError } from "@cloudflare/workers-utils";
import { configFileName } from "@cloudflare/workers-utils/config";
import { fetch } from "@cloudflare/workers-utils/http-transport";
import chalk from "chalk";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { fetchResult } from "../cfetch";
import { createCommand } from "../core/create-command";
import { getLocalPersistencePath } from "../dev/get-local-persistence-path";
import { confirm } from "../dialogs";
import { logger } from "../logger";
import { readableRelative } from "../paths";
import { requireAuth } from "../user";
import { getDatabaseByNameOrBinding, getDatabaseInfoFromConfig } from "./utils";
import type { Database, ExportPollingResponse, PollingFailure } from "./types";
import type { ComplianceConfig } from "@cloudflare/workers-utils";
import type { Config } from "@cloudflare/workers-utils/config";

/**
 * Dump formats that the D1 export API accepts as `dump_options.compatibility`.
 * `d1` is the default. `sqlite3_cli_only` includes virtual tables, but D1 cannot import it.
 */
const DUMP_COMPATIBILITY_CHOICES = ["d1", "sqlite3_cli_only"] as const;
type DumpCompatibility = (typeof DUMP_COMPATIBILITY_CHOICES)[number];

export const d1ExportCommand = createCommand({
	metadata: {
		description:
			"Export the contents or schema of your database as a .sql file",
		status: "stable",
		owner: "Product: D1",
	},
	behaviour: {
		supportTemporary: true,
		printResourceLocation: true,
	},
	args: {
		name: {
			type: "string",
			demandOption: true,
			description: "The name of the D1 database to export",
		},
		local: {
			type: "boolean",
			description:
				"Export from your local DB you use with wrangler dev (default)",
			conflicts: "remote",
		},
		remote: {
			type: "boolean",
			description: "Export from a remote D1 database",
			conflicts: "local",
		},
		"skip-confirmation": {
			type: "boolean",
			description: "Skip confirmation",
			alias: "y",
			default: false,
		},
		output: {
			type: "string",
			description: "Path to the SQL file for your export",
			demandOption: true,
		},
		table: {
			type: "string",
			description: "Specify which tables to include in export",
			array: true,
		},
		"no-schema": {
			type: "boolean",
			description: "Only output table contents, not the DB schema",
			conflicts: "no-data",
		},
		"no-data": {
			type: "boolean",
			description:
				"Only output table schema, not the contents of the DBs themselves",
			conflicts: "no-schema",
		},
		"skip-unsupported-virtual-tables": {
			type: "boolean",
			description:
				"Omit unsupported virtual tables, their data, and dependent schema objects from a D1-format export",
		},
		compatibility: {
			type: "string",
			choices: DUMP_COMPATIBILITY_CHOICES,
			description:
				"Dump format. sqlite3_cli_only matches the output of the sqlite3 .dump command, including virtual tables, but cannot be imported into D1",
			requiresArg: true,
		},
		// For --no-schema and --no-data to work, we need their positive versions
		// to be defined. But keep them hidden as they default to true
		schema: {
			type: "boolean",
			hidden: true,
			default: true,
		},
		data: {
			type: "boolean",
			hidden: true,
			default: true,
		},
	},
	positionalArgs: ["name"],
	async handler(args, { config }) {
		const {
			remote,
			name,
			output,
			schema,
			data,
			table,
			skipConfirmation,
			compatibility,
			skipUnsupportedVirtualTables = false,
		} = args;

		if (!schema && !data) {
			throw new UserError(
				`Cannot use --no-schema and --no-data together. At least one of schema or data must be included in the export. Remove one of the flags.`,
				{
					telemetryMessage: "d1 export conflicting no-schema and no-data flags",
				}
			);
		}

		if (compatibility === "sqlite3_cli_only" && !remote) {
			throw new UserError(
				`--compatibility sqlite3_cli_only is only supported for remote exports. Add the --remote flag.`,
				{ telemetryMessage: "d1 export sqlite3 cli compatibility used locally" }
			);
		}

		if (compatibility === "sqlite3_cli_only" && (!schema || !data)) {
			throw new UserError(
				`Cannot use --no-schema or --no-data with --compatibility sqlite3_cli_only. The SQLite CLI dump always includes the schema and the data.`,
				{
					telemetryMessage:
						"d1 export sqlite3 cli compatibility with no-schema or no-data",
				}
			);
		}
		if (compatibility === "sqlite3_cli_only" && skipUnsupportedVirtualTables) {
			throw new UserError(
				"Cannot combine --skip-unsupported-virtual-tables with --compatibility sqlite3_cli_only. Use D1 format to skip virtual tables, or remove the skip flag to export them for the SQLite CLI.",
				{ telemetryMessage: "d1 export conflicting virtual table options" }
			);
		}

		const stats = statSync(output, { throwIfNoEntry: false });
		if (stats?.isDirectory()) {
			throw new UserError(
				`Please specify a file path for --output, not a directory.`,
				{ telemetryMessage: "d1 export output path is directory" }
			);
		}

		// Allow multiple --table x --table y flags or none
		const tables = table ?? [];

		if (remote) {
			if (!skipConfirmation) {
				const response = await confirm(
					`⚠️ This process may take some time, during which your D1 database will be unavailable to serve queries.\n  Ok to proceed?`
				);
				if (!response) {
					logger.log(`Not exporting.`);
					return;
				}
			}

			await exportRemotely(
				config,
				name,
				output,
				tables,
				!schema,
				!data,
				compatibility,
				skipUnsupportedVirtualTables
			);
		} else {
			await exportLocal(
				config,
				name,
				output,
				tables,
				!schema,
				!data,
				skipUnsupportedVirtualTables
			);
		}
		if (skipUnsupportedVirtualTables) {
			logger.warn(
				"With --skip-unsupported-virtual-tables, the export leaves out unsupported virtual tables, their shadow tables and data, and may leave out dependent indexes, triggers, and views. Do not rely on it as a complete backup."
			);
		}
	},
});

async function exportLocal(
	config: Config,
	name: string,
	output: string,
	tables: string[],
	noSchema: boolean,
	noData: boolean,
	skipUnsupportedVirtualTables: boolean
) {
	const localDB = getDatabaseInfoFromConfig(config, name);
	if (!localDB) {
		throw new UserError(
			`Couldn't find a D1 DB with the name or binding '${name}' in your ${configFileName(config.configPath)} file.`,
			{ telemetryMessage: "d1 export local database not found in config" }
		);
	}

	// TODO(#11870): Really we should prefer localDB.name here, but that would break users with existing local databases.
	const id = localDB.previewDatabaseUuid ?? localDB.uuid ?? localDB.binding;

	// TODO: should we allow customising persistence path?
	// Should it be --persist-to for consistency (even though this isn't persisting anything)?
	const persistencePath = getLocalPersistencePath(undefined, config);
	const resourcePersistencePath = path.join(persistencePath, "v3");
	const d1Persist = path.join(resourcePersistencePath, "d1");

	logger.log(
		`🌀 Exporting local database ${name} (${id}) from ${readableRelative(
			d1Persist
		)}:`
	);
	logger.log(
		"🌀 To export your remote database, add a --remote flag to your wrangler command."
	);

	const mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default {}",
			resourcePersistencePath,
			d1Databases: { DATABASE: id },
		})
	);
	const db = await mf.getD1Database("DATABASE");
	logger.log(`🌀 Exporting SQL to ${output}...`);

	try {
		// Special local-only export pragma. Query must be exactly this string to work.
		const dump = await db
			.prepare(
				skipUnsupportedVirtualTables
					? "PRAGMA miniflare_d1_export_skip_unsupported_virtual_tables(?,?,?);"
					: "PRAGMA miniflare_d1_export(?,?,?);"
			)
			.bind(noSchema, noData, ...tables)
			.raw();
		await fs.writeFile(output, dump[0].join("\n"));
	} catch (e) {
		throw new UserError((e as Error).message, {
			telemetryMessage: "d1 export local export failed",
		});
	} finally {
		await mf.dispose();
	}

	logger.log(`Done!`);
}

async function exportRemotely(
	config: Config,
	name: string,
	output: string,
	tables: string[],
	noSchema: boolean,
	noData: boolean,
	compatibility: DumpCompatibility | undefined,
	skipUnsupportedVirtualTables: boolean
) {
	const accountId = await requireAuth(config);
	const db: Database = await getDatabaseByNameOrBinding(
		config,
		accountId,
		name
	);

	logger.log(`🌀 Executing on remote database ${name} (${db.uuid}):`);
	const dumpOptions = {
		no_schema: noSchema,
		no_data: noData,
		tables,
		compatibility,
		skip_unsupported_virtual_tables: skipUnsupportedVirtualTables || undefined,
	};

	const s = spinner();
	const finalResponse = await spinnerWhile<ExportPollingResponse>({
		spinner: s,
		promise: () => pollExport(s, config, accountId, db, dumpOptions, undefined),
		startMessage: `Creating export`,
	});

	if (finalResponse.status !== "complete") {
		throw new APIError({
			text: `D1 reset before export completed!`,
			telemetryMessage: false,
		});
	}

	logger.log(
		chalk.gray(
			`You can also download your export from the following URL manually. This link will be valid for one hour: ${finalResponse.result.signed_url}`
		)
	);

	await spinnerWhile({
		startMessage: `Downloading SQL to ${output}`,
		async promise() {
			const contents = await fetch(finalResponse.result.signed_url);
			if (!contents.ok) {
				throw new Error(
					`There was an error while downloading from the presigned URL with status code: ${contents.status}`
				);
			}
			await fs.writeFile(output, contents.body || "");
		},
	});
	logger.log(`🌀 Downloaded to ${output} successfully!`);
}

async function pollExport(
	s: ReturnType<typeof spinner>,
	complianceConfig: ComplianceConfig,
	accountId: string,
	db: Database,
	dumpOptions: {
		tables: string[];
		no_schema?: boolean;
		no_data?: boolean;
		compatibility?: DumpCompatibility;
		skip_unsupported_virtual_tables?: boolean;
	},
	currentBookmark: string | undefined,
	num_parts_uploaded = 0
): Promise<ExportPollingResponse> {
	const response = await fetchResult<ExportPollingResponse | PollingFailure>(
		complianceConfig,
		`/accounts/${accountId}/d1/database/${db.uuid}/export`,
		{
			method: "POST",
			headers: {
				...(db.internal_env ? { "x-d1-internal-env": db.internal_env } : {}),
				"content-type": "application/json",
			},
			body: JSON.stringify({
				output_format: "polling",
				dump_options: dumpOptions,
				current_bookmark: currentBookmark,
			}),
		}
	);

	if (!response.success) {
		throw new Error(response.error);
	}

	response.messages.forEach((line) => {
		if (line.startsWith(`Uploaded part`)) {
			// Part numbers can be reported as complete out-of-order which looks confusing to a user. But their ID has no
			// special meaning, so just make them sequential.
			s.update(`Uploaded part ${++num_parts_uploaded}`);
		} else {
			s.update(line);
		}
	});

	if (response.status === "complete") {
		return response;
	} else if (response.status === "error") {
		throw new APIError({
			text: response.error,
			notes: response.messages.map((text) => ({ text })),
			telemetryMessage: false,
		});
	} else {
		return await pollExport(
			s,
			complianceConfig,
			accountId,
			db,
			dumpOptions,
			response.at_bookmark,
			num_parts_uploaded
		);
	}
}
