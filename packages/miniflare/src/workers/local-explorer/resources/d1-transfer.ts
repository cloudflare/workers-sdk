import { createHash } from "node:crypto";
import { splitSqlQuery } from "@cloudflare/workers-utils";
import { CorePaths } from "../../core/constants";
import { D1_EXPORT_PRAGMA, D1ExportResponseSchema } from "../../d1/export";
import {
	D1RowsAndColumnsResponseSchema,
	D1_SESSION_COMMIT_TOKEN_HTTP_HEADER,
} from "../../d1/schemas";
import { getPublicUrl } from "../../shared/public-url";
import { errorResponse, wrapResponse } from "../common";
import { fetchD1Queries } from "./d1";
import type { AppContext } from "../common";
import type {
	D1ExportDatabaseData,
	D1ExportDatabaseResponses,
	D1ImportDatabaseData,
	D1ImportDatabaseResponses,
} from "../generated";

// Wrangler reads the nested errors array on failed imports.
type ImportResult = NonNullable<D1ImportDatabaseResponses[200]["result"]> & {
	errors: string[];
};
type ImportTransfer = { sql?: string } | { result: ImportResult };

// Transfers finish synchronously and their URLs live for the Explorer isolate.
const imports = new Map<string, ImportTransfer>();
const dumps = new Map<string, string>();

function transferKey(databaseId: string, filename: string): string {
	return `${encodeURIComponent(databaseId)}/${filename}`;
}

async function transferUrl(
	c: AppContext,
	databaseId: string,
	operation: "import" | "export",
	filename: string
): Promise<string> {
	const base = await getPublicUrl(c.env.MINIFLARE_LOOPBACK);
	const path = `${CorePaths.EXPLORER}/api/d1/database/${encodeURIComponent(databaseId)}/${operation}/${filename}`;
	return new URL(path, base).href;
}

function missingTransfer(): Response {
	return errorResponse(404, 10001, "D1 transfer not found.");
}

/** Implements D1 import init, ingest, and poll using the local SQL batch. */
export async function importD1Database(
	c: AppContext,
	databaseId: string,
	body: D1ImportDatabaseData["body"]
): Promise<Response> {
	if (body.action === "init") {
		const filename = `${crypto.randomUUID()}.sql`;
		const upload_url = await transferUrl(c, databaseId, "import", filename);
		imports.set(transferKey(databaseId, filename), {});
		return c.json(wrapResponse({ filename, upload_url }));
	}

	const filename =
		body.action === "poll" ? body.current_bookmark : body.filename;
	const key = transferKey(databaseId, filename);
	const transfer = imports.get(key);
	if (!transfer) {
		return missingTransfer();
	}
	if ("result" in transfer) {
		return c.json(wrapResponse(transfer.result));
	}
	if (body.action === "poll" || transfer.sql === undefined) {
		return errorResponse(409, 10001, "Upload the SQL file before ingesting.");
	}

	const { sql } = transfer;
	imports.delete(key);
	const result = await ingestSql(c, databaseId, filename, sql);
	imports.set(key, { result });
	return c.json(wrapResponse(result));
}

async function ingestSql(
	c: AppContext,
	databaseId: string,
	filename: string,
	sql: string
): Promise<ImportResult> {
	const responseFields = {
		type: "import",
		success: true,
		at_bookmark: filename,
	} as const;

	try {
		const queries = splitSqlQuery(sql).map((sql) => ({ sql }));
		const response = await fetchD1Queries(c, databaseId, queries, true);
		const results = D1RowsAndColumnsResponseSchema.parse(await response.json());
		if (!Array.isArray(results)) {
			throw new Error(results.error);
		}
		const last = results.at(-1);
		if (!last) {
			throw new Error("No SQL statements detected.");
		}
		return {
			...responseFields,
			messages: [],
			status: "complete",
			errors: [],
			result: {
				final_bookmark:
					response.headers.get(D1_SESSION_COMMIT_TOKEN_HTTP_HEADER) ??
					undefined,
				num_queries: results.length,
				meta: {
					...last.meta,
					changed_db: results.some(({ meta }) => meta.changed_db),
					changes: results.reduce((sum, { meta }) => sum + meta.changes, 0),
					duration: results.reduce((sum, { meta }) => sum + meta.duration, 0),
					rows_read: results.reduce((sum, { meta }) => sum + meta.rows_read, 0),
					rows_written: results.reduce(
						(sum, { meta }) => sum + meta.rows_written,
						0
					),
				},
			},
		};
	} catch (cause) {
		const error = cause instanceof Error ? cause.message : String(cause);
		return {
			...responseFields,
			messages: [],
			status: "error",
			error,
			errors: [error],
		};
	}
}

/** Receives the SQL upload and returns the ETag checked by D1 clients. */
export async function uploadD1Import(
	c: AppContext,
	databaseId: string,
	filename: string
): Promise<Response> {
	const transfer = imports.get(transferKey(databaseId, filename));
	if (!transfer || "result" in transfer) {
		return missingTransfer();
	}
	const bytes = await c.req.arrayBuffer();
	transfer.sql = new TextDecoder().decode(bytes);
	const etag = createHash("md5").update(new Uint8Array(bytes)).digest("hex");
	return new Response(null, { headers: { ETag: `"${etag}"` } });
}

/** Exports a local SQL snapshot or polls an already completed export. */
export async function exportD1Database(
	c: AppContext,
	databaseId: string,
	body: D1ExportDatabaseData["body"]
): Promise<Response> {
	const filename = body.current_bookmark ?? `${crypto.randomUUID()}.sql`;
	const key = transferKey(databaseId, filename);
	const responseFields = { type: "export", success: true } as const;

	if (body.current_bookmark === undefined) {
		const {
			no_schema = false,
			no_data = false,
			tables = [],
		} = body.dump_options ?? {};
		const response = await fetchD1Queries(c, databaseId, [
			{
				sql: D1_EXPORT_PRAGMA,
				params: [Number(no_schema), Number(no_data), ...tables],
			},
		]);
		const dump = D1ExportResponseSchema.parse(await response.json());
		if (!dump.success) {
			return c.json(
				wrapResponse({
					...responseFields,
					messages: [],
					status: "error",
					error: dump.error,
				} satisfies D1ExportDatabaseResponses[200]["result"])
			);
		}
		dumps.set(key, dump.results[0].join("\n"));
	} else if (!dumps.has(key)) {
		return missingTransfer();
	}

	return c.json(
		wrapResponse({
			...responseFields,
			messages: [],
			status: "complete",
			at_bookmark: filename,
			result: {
				filename,
				signed_url: await transferUrl(c, databaseId, "export", filename),
			},
		} satisfies D1ExportDatabaseResponses[200]["result"])
	);
}

/** Serves the SQL snapshot at the URL returned by export. */
export function downloadD1Export(
	databaseId: string,
	filename: string
): Response {
	const sql = dumps.get(transferKey(databaseId, filename));
	return sql === undefined
		? missingTransfer()
		: new Response(sql, { headers: { "Content-Type": "application/sql" } });
}
