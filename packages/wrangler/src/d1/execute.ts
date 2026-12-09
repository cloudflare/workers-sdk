import assert from "node:assert";
import { randomUUID } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { spinnerWhile } from "@cloudflare/cli-shared-helpers/interactive";
import {
	APIError,
	createFatalError,
	JsonFriendlyFatalError,
	normalizeSqlLineEndings,
	readFileSync,
	splitSqlQuery,
	UserError,
} from "@cloudflare/workers-utils";
import { configFileName } from "@cloudflare/workers-utils/config";
import { fetch } from "@cloudflare/workers-utils/http-transport";
import chalk from "chalk";
import md5File from "md5-file";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { fetchResult } from "../cfetch";
import { createCommand } from "../core/create-command";
import { getLocalPersistencePath } from "../dev/get-local-persistence-path";
import { confirm } from "../dialogs";
import { logger } from "../logger";
import { readableRelative } from "../paths";
import { requireAuth } from "../user";
import { getDatabaseByNameOrBinding, getDatabaseInfoFromConfig } from "./utils";
import type {
	Database,
	ImportInitResponse,
	ImportPollingResponse,
	PollingFailure,
} from "./types";
import type { D1Result } from "@cloudflare/workers-types/experimental";
import type { ComplianceConfig } from "@cloudflare/workers-utils";
import type { Config } from "@cloudflare/workers-utils/config";

type D1Value = string | number | boolean | null | number[];

/** A result of local `D1Database.query()`: its columns and rows as arrays. */
type D1LocalRawResult = {
	meta?: { duration?: number };
	data: { columns: string[]; rows: D1Value[][] };
};

/** A result of the D1 REST API's `raw` endpoint: its columns and rows as arrays. */
type D1RemoteRawResult = {
	results?: { columns?: string[]; rows?: D1Value[][] };
	success: boolean;
	meta?: QueryResult["meta"];
};

/**
 * Runs the queries it's sent in one transaction, as `batch()` does, with
 * `D1Database.query()`, which the `d1_binding_jsrpc` compatibility flag
 * enables. Unlike `batch()`, it returns each result's columns and rows as
 * arrays, so columns that share a name, as in a JOIN, aren't merged into one
 * object key.
 *
 * Miniflare serves this Worker on a localhost port while it runs, so it only
 * answers requests that carry this run's random token: other processes on the
 * host can't run SQL through it.
 */
export const LOCAL_QUERY_SCRIPT = `
const encoder = new TextEncoder();
export default {
	async fetch(request, env) {
		const expected = encoder.encode("Bearer " + env.QUERY_TOKEN);
		const supplied = encoder.encode(request.headers.get("Authorization") ?? "");
		if (
			request.method !== "POST" ||
			supplied.byteLength !== expected.byteLength ||
			!crypto.subtle.timingSafeEqual(supplied, expected)
		) {
			return new Response(null, { status: 401 });
		}
		try {
			return Response.json(await env.DATABASE.query(await request.json()));
		} catch (e) {
			return Response.json({ error: (e.cause ?? e).message });
		}
	},
};
`;

/**
 * workerd's limit on a value passed over RPC, such as `D1Database.query()`'s
 * queries or results.
 */
const RPC_SIZE_LIMIT_BYTES = 32 * 1024 * 1024;

/**
 * workerd's message when a value passed over RPC is over its size limit.
 */
const RPC_SIZE_LIMIT_ERROR =
	/Serialized RPC arguments or return values are limited to/;

export type QueryResult = {
	results: Record<string, string | number | boolean | null>[];
	success: boolean;
	meta?: {
		duration?: number;
	};
	query?: string;
};

export const d1ExecuteCommand = createCommand({
	metadata: {
		description: "Execute a command or SQL file",
		status: "stable",
		owner: "Product: D1",
		epilogue:
			"You must provide either --command or --file for this command to run successfully.",
	},
	behaviour: {
		supportTemporary: true,
		printBanner: (args) => !args.json,
		printResourceLocation: (args) => !args.json,
	},
	args: {
		database: {
			type: "string",
			demandOption: true,
			description: "The name or binding of the DB",
		},
		command: {
			type: "string",
			description:
				"The SQL query you wish to execute, or multiple queries separated by ';'",
		},
		file: {
			type: "string",
			description: "A .sql file to ingest",
		},
		yes: {
			type: "boolean",
			description: 'Answer "yes" to any prompts',
			alias: "y",
		},
		local: {
			type: "boolean",
			description:
				"Execute commands/files against a local DB for use with wrangler dev (default)",
		},
		remote: {
			type: "boolean",
			description:
				"Execute commands/files against a remote D1 database for use with remote bindings or your deployed Worker",
		},
		"persist-to": {
			type: "string",
			description:
				"Specify directory to use for local persistence (for use with --local)",
			requiresArg: true,
		},
		json: {
			type: "boolean",
			description: "Return output as JSON",
			default: false,
		},
		preview: {
			type: "boolean",
			description: "Execute commands/files against a preview D1 database",
			default: false,
		},
	},
	positionalArgs: ["database"],
	async handler(args, { config }) {
		const {
			local,
			remote,
			database,
			yes,
			persistTo,
			file,
			command,
			json,
			preview,
		} = args;

		const existingLogLevel = logger.loggerLevel;
		if (json && existingLogLevel !== "none") {
			// set loggerLevel to error to avoid readConfig warnings appearing in JSON output
			logger.loggerLevel = "error";
		}

		if (file && command) {
			if (json) {
				logger.loggerLevel = existingLogLevel;
			}
			throw createFatalError(
				`Error: can't provide both --command and --file.`,
				json,
				{ telemetryMessage: "d1 execute conflicting command and file" }
			);
		}

		const isInteractive = process.stdout.isTTY;
		try {
			const response: QueryResult[] | null = await executeSql({
				local,
				remote,
				config,
				name: database,
				shouldPrompt: isInteractive && !yes && !json,
				persistTo,
				file,
				command,
				json,
				preview,
			});

			// Early exit if prompt rejected
			if (!response) {
				return;
			}

			if (isInteractive && !json) {
				for (const result of response) {
					if (!Array.isArray(result)) {
						const { results, query } = result;

						if (Array.isArray(results) && results.length > 0) {
							const shortQuery = shorten(query, 48);
							if (shortQuery) {
								logger.log(chalk.dim(shortQuery));
							}
							logger.table(
								results.map((r) =>
									Object.fromEntries(
										Object.entries(r).map(([k, v]) => [k, String(v)])
									)
								)
							);
						}
					}
				}
			} else {
				// set loggerLevel back to what it was before to actually output the JSON in stdout
				logger.loggerLevel = existingLogLevel;
				logger.log(JSON.stringify(response, null, 2));
			}
		} catch (error) {
			if (json && error instanceof Error) {
				const messageToDisplay =
					error.name === "APIError" ? error : { text: error.message };
				throw new JsonFriendlyFatalError(
					JSON.stringify({ error: messageToDisplay }, null, 2),
					{ telemetryMessage: "d1 execute query failed" }
				);
			} else {
				throw error;
			}
		} finally {
			// Always restore the log level, including on the throwing paths
			// above, so a singleton `logger` muted for `--json` output does not
			// leak `"error"` to anything else that reuses it.
			if (json) {
				logger.loggerLevel = existingLogLevel;
			}
		}
	},
});

type ExecuteInput =
	| { file: string; command: never }
	| { file: never; command: string };

export async function executeSql({
	local,
	remote,
	config,
	name,
	shouldPrompt,
	persistTo,
	file,
	command,
	json,
	preview,
}: {
	local: boolean | undefined;
	remote: boolean | undefined;
	config: Config;
	name: string;
	shouldPrompt: boolean | undefined;
	persistTo: string | undefined;
	file: string | undefined;
	command: string | undefined;
	json: boolean | undefined;
	preview: boolean | undefined;
}) {
	const existingLogLevel = logger.loggerLevel;
	if (json && existingLogLevel !== "none") {
		// set loggerLevel to error to avoid logs appearing in JSON output
		logger.loggerLevel = "error";
	}

	try {
		const input = file
			? ({ file } as ExecuteInput)
			: command
				? ({ command } as ExecuteInput)
				: null;
		if (!input) {
			throw new UserError(
				`Missing required option --command or --file. Provide a SQL command inline with --command="<SQL>", or a path to a SQL file with --file=<path>.`,
				{
					telemetryMessage: "d1 execute missing command or file",
				}
			);
		}
		if (local && remote) {
			throw new UserError(
				`Error: can't use --local and --remote at the same time`,
				{
					telemetryMessage: "d1 execute conflicting local and remote flags",
				}
			);
		}
		if (preview && !remote) {
			throw new UserError(
				`Cannot use --preview without --remote. The --preview flag targets a preview D1 database, which requires the --remote flag. Remove --preview or add --remote.`,
				{
					telemetryMessage: "d1 execute preview requires remote",
				}
			);
		}
		if (persistTo && !local) {
			throw new UserError(
				`Cannot use --persist-to without --local. The --persist-to flag specifies a local persistence directory, which requires the --local flag. Remove --persist-to or add --local.`,
				{
					telemetryMessage: "d1 execute persist-to requires local",
				}
			);
		}
		if (input.file) {
			await checkForSQLiteBinary(input.file);
		}

		return remote || preview
			? await executeRemotely({
					config,
					name,
					shouldPrompt,
					input,
					preview,
				})
			: await executeLocally({
					config,
					name,
					input,
					persistTo,
				});
	} finally {
		if (json) {
			logger.loggerLevel = existingLogLevel;
		}
	}
}

async function executeLocally({
	config,
	name,
	input,
	persistTo,
}: {
	config: Config;
	name: string;
	input: ExecuteInput;
	persistTo: string | undefined;
}) {
	const localDB = getDatabaseInfoFromConfig(config, name);
	if (!localDB) {
		throw new UserError(
			`Couldn't find a D1 DB with the name or binding '${name}' in your ${configFileName(config.configPath)} file.`,
			{ telemetryMessage: "d1 execute local database not found in config" }
		);
	}

	// TODO(#11870): Really we should prefer localDB.name here, but that would break users with existing local databases.
	const id = localDB.previewDatabaseUuid ?? localDB.uuid ?? localDB.binding;
	const persistencePath = getLocalPersistencePath(persistTo, config);
	const resourcePersistencePath = path.join(persistencePath, "v3");
	const d1Persist = path.join(resourcePersistencePath, "d1");

	logger.log(
		`🌀 Executing on local database ${name} (${id}) from ${readableRelative(
			d1Persist
		)}:`
	);
	logger.log(
		"🌀 To execute on your remote database, add a --remote flag to your wrangler command."
	);

	const token = randomUUID();
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: LOCAL_QUERY_SCRIPT,
			resourcePersistencePath,
			d1Databases: { DATABASE: id },
			bindings: { QUERY_TOKEN: token },
			compatibilityFlags: ["d1_binding_jsrpc"],
		})
	);

	const sql = input.file ? readFileSync(input.file) : input.command;
	const queries = splitSqlQuery(sql);

	let allResults: QueryResult[];
	try {
		allResults = fitsInRpc(queries)
			? await queryLocally(mf, token, queries)
			: await batchLocally(mf, queries);
	} finally {
		await mf.dispose();
	}
	if (allResults.every((r) => r.success)) {
		logger.log(
			`🚣 ${allResults.length} command${allResults.length === 1 ? "" : "s"} executed successfully.`
		);
	}
	return allResults;
}

/**
 * Whether `queries` fit in one RPC call to `D1Database.query()`, under
 * workerd's 32 MiB limit on serialized RPC values. V8 serializes a string
 * whose characters are all Latin-1 at 1 byte a character, and any other at 2.
 * Each statement's object takes a few more bytes, so it is allowed 64, and a
 * 1 MiB margin covers the rest of the request.
 *
 * @param queries The SQL statements to send
 * @returns Whether sending them over RPC can't go over the limit
 */
function fitsInRpc(queries: string[]): boolean {
	const bytes = queries.reduce(
		(total, query) =>
			total + (NOT_LATIN1.test(query) ? 2 : 1) * query.length + 64,
		0
	);
	return bytes <= RPC_SIZE_LIMIT_BYTES - 1024 * 1024;
}

/** Matches a character outside Latin-1, which V8 serializes in 2 bytes. */
const NOT_LATIN1 = /[\u0100-\uffff]/;

/**
 * Runs `queries` in one transaction with `D1Database.query()`, through
 * {@link LOCAL_QUERY_SCRIPT}, keeping every column of each result even when
 * several share a name.
 *
 * @param mf The Miniflare instance running {@link LOCAL_QUERY_SCRIPT}
 * @param token The token {@link LOCAL_QUERY_SCRIPT} expects
 * @param queries The SQL statements to run, which must fit in RPC
 * @returns Each statement's result
 */
async function queryLocally(
	mf: Miniflare,
	token: string,
	queries: string[]
): Promise<QueryResult[]> {
	const response = await mf.dispatchFetch("http://localhost/", {
		method: "POST",
		headers: { Authorization: `Bearer ${token}` },
		body: JSON.stringify({
			queries: queries.map((query) => ({ sql: query })),
		}),
	});
	const body = (await response.json()) as
		| { results: D1LocalRawResult[] }
		| { error: string };
	if ("error" in body) {
		if (RPC_SIZE_LIMIT_ERROR.test(body.error)) {
			// `fitsInRpc()` kept the request under the limit, so it is the
			// results that are over it. The database returns them once its
			// transaction commits, so any writes have already been saved.
			throw new UserError(
				`The results of these queries are too large to return: ${body.error}\nThe queries did run, and any changes they made to the database were saved. Select fewer rows or columns to see the results.`,
				{ telemetryMessage: "d1 execute local results too large" }
			);
		}
		throw new UserError(body.error, {
			telemetryMessage: "d1 execute local query failed",
		});
	}
	assert(Array.isArray(body.results));
	return body.results.map(({ meta, data }) => ({
		results: rowsToObjects(data.columns, data.rows, formatLocalValue),
		success: true,
		meta: { duration: meta?.duration },
	}));
}

/**
 * Runs `queries` in one transaction with `D1Database.batch()`, which has no
 * size limit, for SQL too large for {@link queryLocally}, such as a large
 * import. Of the columns in a result that share a name, only the last is
 * kept.
 *
 * @param mf The Miniflare instance with the `DATABASE` binding
 * @param queries The SQL statements to run
 * @returns Each statement's result
 */
async function batchLocally(
	mf: Miniflare,
	queries: string[]
): Promise<QueryResult[]> {
	const db = await mf.getD1Database("DATABASE");
	let results: D1Result<Record<string, D1Value>>[];
	try {
		results = await db.batch(queries.map((query) => db.prepare(query)));
	} catch (e: unknown) {
		const cause = ((e as { cause?: unknown })?.cause ?? e) as Error;
		throw new UserError(cause.message, {
			telemetryMessage: "d1 execute local query failed",
		});
	}
	assert(Array.isArray(results));
	return results.map((result) => ({
		results: (result.results ?? []).map((row) =>
			Object.fromEntries(
				Object.entries(row).map(([key, value]) => [
					key,
					formatLocalValue(value),
				])
			)
		),
		success: result.success,
		meta: { duration: result.meta?.duration },
	}));
}

/** Shows a BLOB, which local D1 returns as an array of bytes, as `[1, 2]`. */
function formatLocalValue(value: D1Value): string | number | boolean | null {
	return Array.isArray(value) ? `[${value.join(", ")}]` : value;
}

/**
 * Turns rows of values into objects keyed by column name, keeping every
 * column even when several share a name, as in a JOIN.
 *
 * @param columns The result's column names, in order
 * @param rows The result's rows, each with a value for each column
 * @param mapValue Converts each value as it is set on the row object
 * @returns The rows as objects, keyed by {@link uniqueColumnNames}
 */
function rowsToObjects<V, R>(
	columns: string[],
	rows: V[][],
	mapValue: (value: V) => R
): Record<string, R>[] {
	const names = uniqueColumnNames(columns);
	return rows.map((row) =>
		Object.fromEntries(row.map((value, i) => [names[i], mapValue(value)]))
	);
}

/**
 * Names each column uniquely, so a row object keeps every column: the first
 * column with a name keeps it, and later ones are numbered, as `id`, `id:1`.
 */
function uniqueColumnNames(columns: string[]): string[] {
	const taken = new Set(columns);
	const seen = new Set<string>();
	return columns.map((column) => {
		if (!seen.has(column)) {
			seen.add(column);
			return column;
		}
		let n = 1;
		while (taken.has(`${column}:${n}`)) {
			n++;
		}
		const name = `${column}:${n}`;
		taken.add(name);
		return name;
	});
}

async function executeRemotely({
	config,
	name,
	shouldPrompt,
	input,
	preview,
}: {
	config: Config;
	name: string;
	shouldPrompt: boolean | undefined;
	input: ExecuteInput;
	preview: boolean | undefined;
}) {
	if (input.file) {
		const warning = `⚠️ This process may take some time, during which your D1 database will be unavailable to serve queries.`;

		if (shouldPrompt) {
			const ok = await confirm(`${warning}\n  Ok to proceed?`);
			if (!ok) {
				return null;
			}
		} else {
			logger.warn(warning);
		}
	}

	const accountId = await requireAuth(config);
	const db: Database = await getDatabaseByNameOrBinding(
		config,
		accountId,
		name
	);
	if (preview) {
		if (!db.previewDatabaseUuid) {
			throw new UserError(
				`Please define a \`preview_database_id\` in your ${configFileName(config.configPath)} file to execute your queries against a preview database`,
				{ telemetryMessage: "d1 execute missing preview database id" }
			);
		}
		db.uuid = db.previewDatabaseUuid;
	}
	logger.log(
		`🌀 Executing on ${
			db.previewDatabaseUuid ? "preview" : "remote"
		} database ${name} (${db.uuid}):`
	);
	logger.log(
		"🌀 To execute on your local development database, remove the --remote flag from your wrangler command."
	);

	if (input.file) {
		// TODO: do we need to update hashing code if we upload in parts?
		const etag = await md5File(input.file);

		logger.log(
			chalk.gray(
				`Note: if the execution fails to complete, your DB will return to its original state and you can safely retry.`
			)
		);

		const initResponse = await spinnerWhile({
			promise: d1ApiPost<
				ImportInitResponse | ImportPollingResponse | PollingFailure
			>(config, accountId, db, "import", { action: "init", etag }),
			startMessage: "Checking if file needs uploading",
		});

		// An init response usually returns a {filename, upload_url} pair, except if we've detected that file
		// already exists and is valid, to save people reuploading. In which case `initResponse` has already
		// kicked the import process off.
		const uploadRequired = "upload_url" in initResponse;
		if (!uploadRequired) {
			logger.log(`🌀 File already uploaded. Processing.`);
		}
		const firstPollResponse = uploadRequired
			? // Upload the file to R2, then inform D1 to start processing it. The server delays before responding
				// in case the file is quite small and can be processed without a second round-trip.
				await uploadAndBeginIngestion(
					config,
					accountId,
					db,
					input.file,
					etag,
					initResponse
				)
			: initResponse;

		// If the file takes longer than the specified delay (~1s) to import, we'll need to continue polling
		// until it's complete. If it's already finished, this call will early-exit.
		const finalResponse = await pollUntilComplete(
			firstPollResponse,
			config,
			accountId,
			db
		);

		if (finalResponse.status !== "complete") {
			throw new APIError({
				text: `D1 reset before execute completed!`,
				telemetryMessage: false,
			});
		}

		const {
			result: { num_queries, final_bookmark, meta },
		} = finalResponse;
		logger.log(
			`🚣 Executed ${num_queries} queries in ${meta.duration.toFixed(
				2
			)}ms (${meta.rows_read} rows read, ${meta.rows_written} rows written)\n` +
				chalk.gray(`   Database is currently at bookmark ${final_bookmark}.`)
		);

		return [
			{
				results: [
					{
						"Total queries executed": num_queries,
						"Rows read": meta.rows_read,
						"Rows written": meta.rows_written,
						"Database size (MB)": (meta.size_after / 1_000_000).toFixed(2),
					},
				],
				success: true,
				finalBookmark: final_bookmark,
				meta,
			},
		];
	} else {
		// The D1 query API splits multi-statement SQL on `;` server-side, and
		// mishandles CRLF line endings inside compound statements such as a
		// `CREATE TRIGGER ... BEGIN ... END;` body (issue #14991). Normalize
		// structural line endings while preserving quoted SQL values.
		const sql = input.command && normalizeSqlLineEndings(input.command);
		// The `raw` endpoint returns each result's columns and rows as arrays,
		// unlike `query`, whose row objects keep only one of the columns that
		// share a name, as in a JOIN.
		const rawResults = await d1ApiPost<D1RemoteRawResult[]>(
			config,
			accountId,
			db,
			"raw",
			{ sql }
		);
		const result = rawResults.map<QueryResult>(
			({ results, success, meta }) => ({
				results: rowsToObjects(
					results?.columns ?? [],
					results?.rows ?? [],
					(value) => value as QueryResult["results"][number][string]
				),
				success,
				meta,
			})
		);
		logResult(result);
		return result;
	}
}

async function uploadAndBeginIngestion(
	complianceConfig: ComplianceConfig,
	accountId: string,
	db: Database,
	file: string,
	etag: string,
	initResponse: ImportInitResponse
) {
	const { upload_url, filename } = initResponse;

	const { size } = await fs.stat(file);

	const uploadResponse = await spinnerWhile({
		promise: fetch(upload_url, {
			method: "PUT",
			headers: {
				"Content-length": `${size}`,
			},
			body: createReadStream(file),
			duplex: "half", // required for NodeJS streams over .fetch ?
		}),
		startMessage: `🌀 Uploading ${filename}`,
		endMessage: `🌀 Uploading complete.`,
	});

	if (uploadResponse.status !== 200) {
		throw new UserError(
			`File could not be uploaded. Please retry.\nGot response: ${await uploadResponse.text()}`,
			{ telemetryMessage: "d1 execute import file upload failed" }
		);
	}

	const etagResponse = uploadResponse.headers.get("etag");
	if (!etagResponse) {
		throw new UserError(`File did not upload successfully. Please retry.`, {
			telemetryMessage: "d1 execute import upload missing etag",
		});
	}
	if (etag !== etagResponse.replace(/^"|"$/g, "")) {
		throw new UserError(
			`File contents did not upload successfully. Please retry.`,
			{ telemetryMessage: "d1 execute import upload etag mismatch" }
		);
	}

	return await d1ApiPost<ImportPollingResponse | PollingFailure>(
		complianceConfig,
		accountId,
		db,
		"import",
		{ action: "ingest", filename, etag }
	);
}

async function pollUntilComplete(
	response: ImportPollingResponse | PollingFailure,
	complianceConfig: ComplianceConfig,
	accountId: string,
	db: Database
): Promise<ImportPollingResponse> {
	if (!response.success) {
		throw new UserError(response.error, {
			telemetryMessage: "d1 execute import polling failed",
		});
	}

	response.messages.forEach((line) => {
		logger.log(`🌀 ${line}`);
	});

	if (response.status === "complete") {
		return response;
	} else if (response.status === "error") {
		throw new APIError({
			text: response.errors?.join("\n"),
			notes: response.messages.map((text) => ({ text })),
			telemetryMessage: false,
		});
	} else {
		const newResponse = await d1ApiPost<ImportPollingResponse | PollingFailure>(
			complianceConfig,
			accountId,
			db,
			"import",
			{
				action: "poll",
				current_bookmark: response.at_bookmark,
			}
		);
		return await pollUntilComplete(
			newResponse,
			complianceConfig,
			accountId,
			db
		);
	}
}

async function d1ApiPost<T>(
	complianceConfig: ComplianceConfig,
	accountId: string,
	db: Database,
	action: string,
	body: unknown
) {
	try {
		return await fetchResult<T>(
			complianceConfig,
			`/accounts/${accountId}/d1/database/${db.uuid}/${action}`,
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					...(db.internal_env ? { "x-d1-internal-env": db.internal_env } : {}),
				},
				body: JSON.stringify(body),
			}
		);
	} catch (x) {
		if (x instanceof APIError) {
			// API Errors here are most likely to be user errors - e.g. invalid SQL.
			// So we don't want to report those to Sentry.
			x.preventReport();
		}
		throw x;
	}
}

function logResult(r: QueryResult | QueryResult[]) {
	const commandsCount =
		Array.isArray(r) && r.length !== 1 ? `${r.length} commands` : "1 command";
	const durationMs = Array.isArray(r)
		? r
				.map((d: QueryResult) => d.meta?.duration || 0)
				.reduce((a, b) => a + b, 0)
		: (r.meta?.duration ?? 0);

	logger.log(`🚣 Executed ${commandsCount} in ${durationMs.toFixed(2)}ms`);
}

function shorten(query: string | undefined, length: number) {
	return query && query.length > length
		? query.slice(0, length) + "..."
		: query;
}

async function checkForSQLiteBinary(filename: string) {
	const buffer = Buffer.alloc(15);
	let fd: fs.FileHandle | undefined;

	try {
		fd = await fs.open(filename, "r");
		await fd.read(buffer, 0, 15);
	} catch {
		throw new UserError(
			`Unable to read SQL text file "${filename}". Please check the file path and try again.`,
			{ telemetryMessage: "d1 execute unable to read sql file" }
		);
	} finally {
		await fd?.close();
	}

	if (buffer.toString("utf8") === "SQLite format 3") {
		throw new UserError(
			"Provided file is a binary SQLite database file instead of an SQL text file. The execute command can only process SQL text files. Please export an SQL file from your SQLite database and try again.",
			{ telemetryMessage: "d1 execute provided sqlite binary file" }
		);
	}
}
