import { createHash } from "node:crypto";
import { splitSqlQuery } from "@cloudflare/workers-utils";
import { D1_EXPORT_PRAGMA, D1ExportResponseSchema } from "../../d1/export";
import {
	D1RowsAndColumnsResponseSchema,
	D1_SESSION_COMMIT_TOKEN_HTTP_HEADER,
} from "../../d1/schemas";
import { errorResponse, wrapResponse } from "../common";
import { fetchD1Queries } from "./d1";
import type { D1Meta } from "../../d1/schemas";
import type { AppContext } from "../common";
import type {
	D1ExportDatabaseData,
	D1ExportDatabaseResponses,
	D1ImportDatabaseData,
	D1ImportDatabaseResponses,
} from "../generated";

// Wrangler also reads the nested errors array on import polling responses.
type ImportResult = NonNullable<D1ImportDatabaseResponses[200]["result"]> & {
	errors: string[];
};
type ExportResult = D1ExportDatabaseResponses[200]["result"];

type Transfer = {
	databaseId: string;
	expiresAt: number;
} & (
	| {
			type: "import";
			etag: string;
			state: "created" | "uploading" | "uploaded" | "ingesting" | "complete";
			result?: ImportResult;
	  }
	| { type: "export"; result: ExportResult }
);

// Reloading the Explorer isolate (e.g. via setOptions) invalidates outstanding
// transfer URLs. Any staged files left by that isolate are cleaned up with
// Miniflare's temporary directory on disposal.
const transfers = new Map<string, Transfer>();
const transferLifetime = 60 * 60 * 1000;

function fileUrl(filename: string): string {
	return `http://d1-transfers/${filename}`;
}

function transferUrl(c: AppContext, filename: string): string {
	const url = new URL(c.req.url);
	url.pathname += `/${filename}`;
	url.search = "";
	return url.href;
}

async function deleteFile(c: AppContext, filename: string): Promise<void> {
	const response = await c.env.MINIFLARE_D1_TRANSFER_DISK.fetch(
		fileUrl(filename),
		{ method: "DELETE" }
	);
	await response.body?.cancel();
}

function expireTransfers(c: AppContext): void {
	const now = Date.now();
	for (const [filename, transfer] of transfers) {
		if (transfer.expiresAt > now) {
			continue;
		}
		if (transfer.type === "import") {
			if (transfer.state === "uploading" || transfer.state === "ingesting") {
				continue;
			}
			if (transfer.state === "uploaded") {
				c.executionCtx.waitUntil(deleteFile(c, filename));
			}
		} else {
			c.executionCtx.waitUntil(deleteFile(c, filename));
		}
		transfers.delete(filename);
	}
}

function getTransfer<T extends Transfer["type"]>(
	type: T,
	databaseId: string,
	filename: string
): Extract<Transfer, { type: T }> | undefined {
	const transfer = transfers.get(filename);
	if (
		transfer?.type === type &&
		transfer.databaseId === databaseId &&
		transfer.expiresAt > Date.now()
	) {
		return transfer as Extract<Transfer, { type: T }>;
	}
}

function missingTransfer(): Response {
	return errorResponse(404, 10001, "D1 transfer not found or expired.");
}

function importError(bookmark: string, error: string): ImportResult {
	return {
		type: "import",
		success: true,
		status: "error",
		at_bookmark: bookmark,
		messages: [],
		errors: [error],
		error,
	};
}

function importMeta(results: { meta: D1Meta }[], last: D1Meta): D1Meta {
	return {
		...last,
		changed_db: results.some(({ meta }) => meta.changed_db),
		changes: results.reduce((sum, { meta }) => sum + meta.changes, 0),
		duration: results.reduce((sum, { meta }) => sum + meta.duration, 0),
		rows_read: results.reduce((sum, { meta }) => sum + meta.rows_read, 0),
		rows_written: results.reduce((sum, { meta }) => sum + meta.rows_written, 0),
	};
}

/** Implements the D1 import init, ingest, and poll actions for local databases. */
export async function importD1Database(
	c: AppContext,
	databaseId: string,
	body: D1ImportDatabaseData["body"]
): Promise<Response> {
	expireTransfers(c);
	if (body.action === "init") {
		if (!/^[a-f0-9]{32}$/i.test(body.etag)) {
			return errorResponse(400, 10001, "Expected an MD5 hash for the ETag.");
		}
		const filename = `${crypto.randomUUID()}.sql`;
		transfers.set(filename, {
			type: "import",
			databaseId,
			etag: body.etag.toLowerCase(),
			expiresAt: Date.now() + transferLifetime,
			state: "created",
		});
		return c.json(
			wrapResponse({ filename, upload_url: transferUrl(c, filename) })
		);
	}

	const filename =
		body.action === "poll" ? body.current_bookmark : body.filename;
	const transfer = getTransfer("import", databaseId, filename);
	if (!transfer) {
		return missingTransfer();
	}
	if (body.action === "ingest" && body.etag.toLowerCase() !== transfer.etag) {
		return errorResponse(400, 10001, "The SQL upload ETag does not match.");
	}
	if (transfer.state === "complete") {
		return c.json(wrapResponse(transfer.result));
	}
	if (transfer.state === "ingesting") {
		return c.json(
			wrapResponse({
				type: "import",
				success: true,
				status: "active",
				at_bookmark: filename,
				messages: [],
				errors: [],
			}),
			202
		);
	}
	if (body.action === "poll" || transfer.state !== "uploaded") {
		return errorResponse(
			409,
			10001,
			"Upload the SQL file before starting the import."
		);
	}

	transfer.state = "ingesting";
	try {
		transfer.result = await ingestSql(c, databaseId, filename);
	} catch (error) {
		transfer.result = importError(
			filename,
			error instanceof Error ? error.message : String(error)
		);
	}
	transfer.state = "complete";
	c.executionCtx.waitUntil(deleteFile(c, filename));
	return c.json(wrapResponse(transfer.result));
}

async function ingestSql(
	c: AppContext,
	databaseId: string,
	filename: string
): Promise<ImportResult> {
	const file = await c.env.MINIFLARE_D1_TRANSFER_DISK.fetch(fileUrl(filename));
	// Read the whole file for one atomic batch, like Wrangler.
	const sql = await file.text();
	if (!file.ok) {
		return importError(filename, "Unable to read the uploaded SQL file.");
	}

	const queries = splitSqlQuery(sql).map((sql) => ({ sql }));
	const response = await fetchD1Queries(c, databaseId, queries, true);
	const body = D1RowsAndColumnsResponseSchema.parse(await response.json());
	if (!Array.isArray(body)) {
		return importError(filename, body.error);
	}

	const last = body.at(-1);
	if (!last) {
		return importError(filename, "No SQL statements detected.");
	}
	return {
		type: "import",
		success: true,
		status: "complete",
		at_bookmark: filename,
		messages: [],
		errors: [],
		result: {
			final_bookmark:
				response.headers.get(D1_SESSION_COMMIT_TOKEN_HTTP_HEADER) ?? undefined,
			num_queries: body.length,
			meta: importMeta(body, last.meta),
		},
	};
}

/** Receives the SQL file at the temporary URL returned by import init. */
export async function uploadD1Import(
	c: AppContext,
	databaseId: string,
	filename: string
): Promise<Response> {
	const transfer = getTransfer("import", databaseId, filename);
	if (!transfer) {
		return missingTransfer();
	}
	if (transfer.state !== "created") {
		return errorResponse(409, 10001, "This D1 import already has an upload.");
	}
	if (c.req.raw.body === null) {
		return errorResponse(400, 10001, "Expected an SQL file upload.");
	}

	transfer.state = "uploading";
	try {
		const hash = createHash("md5");
		const hashingStream = new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				hash.update(chunk);
				controller.enqueue(chunk);
			},
		});
		const stored = await c.env.MINIFLARE_D1_TRANSFER_DISK.fetch(
			fileUrl(filename),
			{
				method: "PUT",
				body: c.req.raw.body.pipeThrough(hashingStream),
			}
		);
		await stored.body?.cancel();
		if (!stored.ok) {
			return errorResponse(
				500,
				10001,
				"Unable to store the uploaded SQL file."
			);
		}
		const etag = hash.digest("hex");
		if (etag !== transfer.etag) {
			await deleteFile(c, filename);
			return errorResponse(400, 10001, "The SQL upload ETag does not match.");
		}
		transfer.state = "uploaded";
		return new Response(null, { headers: { ETag: `"${etag}"` } });
	} finally {
		if (transfer.state === "uploading") {
			transfer.state = "created";
		}
	}
}

/** Exports a local SQL snapshot and returns a temporary download URL. */
export async function exportD1Database(
	c: AppContext,
	databaseId: string,
	body: D1ExportDatabaseData["body"]
): Promise<Response> {
	expireTransfers(c);
	if (body.current_bookmark !== undefined) {
		const transfer = getTransfer("export", databaseId, body.current_bookmark);
		return transfer ? c.json(wrapResponse(transfer.result)) : missingTransfer();
	}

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
		const result: ExportResult = {
			type: "export",
			success: true,
			status: "error",
			messages: [],
			error: dump.error,
		};
		return c.json(wrapResponse(result));
	}

	const filename = `${crypto.randomUUID()}.sql`;
	const stored = await c.env.MINIFLARE_D1_TRANSFER_DISK.fetch(
		fileUrl(filename),
		{
			method: "PUT",
			body: dump.results[0].join("\n"),
		}
	);
	await stored.body?.cancel();
	if (!stored.ok) {
		return errorResponse(500, 10001, "Unable to store the exported SQL file.");
	}
	const result: ExportResult = {
		type: "export",
		success: true,
		status: "complete",
		at_bookmark: filename,
		messages: [],
		result: { filename, signed_url: transferUrl(c, filename) },
	};
	transfers.set(filename, {
		type: "export",
		databaseId,
		expiresAt: Date.now() + transferLifetime,
		result,
	});
	return c.json(wrapResponse(result));
}

/** Serves a SQL snapshot to the holder of its temporary download URL. */
export async function downloadD1Export(
	c: AppContext,
	databaseId: string,
	filename: string
): Promise<Response> {
	if (!getTransfer("export", databaseId, filename)) {
		return missingTransfer();
	}
	const response = await c.env.MINIFLARE_D1_TRANSFER_DISK.fetch(
		fileUrl(filename)
	);
	if (!response.ok) {
		await response.body?.cancel();
		return missingTransfer();
	}
	return new Response(response.body, {
		headers: {
			"Content-Type": "application/sql",
			"Cache-Control": "no-store",
		},
	});
}
