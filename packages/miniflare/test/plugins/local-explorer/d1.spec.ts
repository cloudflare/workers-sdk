import { createHash } from "node:crypto";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, test } from "vitest";
import { CorePaths } from "../../../src/workers/core/constants";
import {
	zD1ApiResponseCommonFailure,
	zD1ExportDatabaseResponse,
	zD1ImportDatabaseResponse,
	zD1ListDatabasesResponse,
	zD1RawDatabaseQueryResponse,
} from "../../../src/workers/local-explorer/generated/zod.gen";
import {
	dispatchFetchWithRetry,
	disposeWithRetry,
	singleModuleManifest,
} from "../../test-shared";
import {
	createSharedStorageExplorerPair,
	createUnboundStorageExplorer,
	expectValidResponse,
} from "./helpers";
import type { ExpectStatic } from "vitest";

const BASE_URL = `http://localhost${CorePaths.EXPLORER}/api`;

describe("D1 API", () => {
	let mf: Miniflare;

	beforeAll(async () => {
		mf = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
			upstream: "https://upstream.invalid/worker/base/",
			workers: [
				{
					config: {
						name: "",
						compatibilityDate: "2026-01-01",
						manifest: singleModuleManifest(
							`export default { fetch() { return new Response("user worker"); } }`
						),
						env: {
							TEST_DB: { type: "d1", id: "test-db-id" },
							ANOTHER_DB: { type: "d1", id: "another-db-id" },
						},
					},
				},
			],
		});

		// Create a test table in the `TEST_DB`
		const db = await mf.getD1Database("TEST_DB");
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS users (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	name TEXT NOT NULL,
	email TEXT NOT NULL
)`
			)
			.run();
		await db
			.prepare(
				`
INSERT INTO users (name, email) VALUES ('Alice', 'alice@example.com');
INSERT INTO users (name, email) VALUES ('Bob', 'bob@example.com');
`
			)
			.run();
	});

	afterAll(async () => {
		await disposeWithRetry(mf);
	});

	describe("GET /d1/database", () => {
		test("lists all available D1 databases", async ({ expect }) => {
			const response = await mf.dispatchFetch(`${BASE_URL}/d1/database`);

			expect(response.headers.get("Content-Type")).toBe("application/json");

			const data = await expectValidResponse(
				response,
				zD1ListDatabasesResponse,
				expect
			);

			expect(data.success).toBe(true);
			expect(data.result).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ uuid: "test-db-id", name: "TEST_DB" }),
					expect.objectContaining({
						uuid: "another-db-id",
						name: "ANOTHER_DB",
					}),
				])
			);
			expect(data.result_info).toMatchObject({
				count: 2,
			});
		});

		test("name filter works", async ({ expect }) => {
			const response = await mf.dispatchFetch(
				`${BASE_URL}/d1/database?name=TEST`
			);

			expect(response.headers.get("Content-Type")).toBe("application/json");

			const data = await expectValidResponse(
				response,
				zD1ListDatabasesResponse,
				expect
			);

			expect(data).toMatchObject({
				result: [expect.objectContaining({ uuid: "test-db-id" })],
				result_info: {
					count: 1,
				},
				success: true,
			});
		});
	});

	async function postD1(databaseId: string, operation: string, body: object) {
		const { origin } = await mf.ready;
		return fetch(
			`${origin}${CorePaths.EXPLORER}/api/d1/database/${databaseId}/${operation}`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}
		);
	}

	async function startImport(
		databaseId: string,
		sql: string,
		expect: ExpectStatic
	) {
		const etag = createHash("md5").update(sql).digest("hex");
		const response = await postD1(databaseId, "import", {
			action: "init",
			etag,
		});
		const init = await expectValidResponse(
			response,
			zD1ImportDatabaseResponse,
			expect
		);
		const result = init.result;
		if (
			!result ||
			!("upload_url" in result) ||
			!result.upload_url ||
			!result.filename
		) {
			throw new Error("Expected a D1 upload URL and filename.");
		}
		return { etag, uploadUrl: result.upload_url, filename: result.filename };
	}

	test("exports a SQL snapshot and imports it into another local database", async ({
		expect,
	}) => {
		const response = await postD1("test-db-id", "export", {
			output_format: "polling",
			dump_options: { tables: ["users"] },
		});
		const exported = await expectValidResponse(
			response,
			zD1ExportDatabaseResponse,
			expect
		);
		expect(exported.result?.status).toBe("complete");
		const downloadUrl =
			exported.result?.status === "complete"
				? exported.result.result?.signed_url
				: undefined;
		if (!downloadUrl) {
			throw new Error("Expected a D1 download URL.");
		}
		expect(new URL(downloadUrl).origin).toBe((await mf.ready).origin);
		const download = await fetch(downloadUrl);
		const sql = await download.text();
		expect(download.status).toBe(200);
		expect(sql).toContain("CREATE TABLE users");
		expect(sql).toContain("'alice@example.com'");

		const { etag, uploadUrl, filename } = await startImport(
			"restored-db-id",
			sql,
			expect
		);

		expect(new URL(uploadUrl).origin).toBe((await mf.ready).origin);
		const upload = await fetch(uploadUrl, {
			method: "PUT",
			body: sql,
		});
		expect(await upload.text()).toBe("");
		expect(upload.status).toBe(200);
		expect(upload.headers.get("ETag")).toBe(`"${etag}"`);

		const ingest = await postD1("restored-db-id", "import", {
			action: "ingest",
			etag,
			filename,
		});
		const imported = await expectValidResponse(
			ingest,
			zD1ImportDatabaseResponse,
			expect
		);
		expect(imported.result).toMatchObject({
			status: "complete",
			result: { final_bookmark: expect.any(String), num_queries: 4 },
		});
		const poll = await postD1("restored-db-id", "import", {
			action: "poll",
			current_bookmark: imported.result?.at_bookmark,
		});
		expect(
			await expectValidResponse(poll, zD1ImportDatabaseResponse, expect)
		).toEqual(imported);
		const replay = await postD1("restored-db-id", "import", {
			action: "ingest",
			etag,
			filename,
		});
		expect(
			await expectValidResponse(replay, zD1ImportDatabaseResponse, expect)
		).toEqual(imported);

		const query = await postD1("restored-db-id", "raw", {
			sql: "SELECT name, email FROM users ORDER BY name",
		});
		const data = await expectValidResponse(
			query,
			zD1RawDatabaseQueryResponse,
			expect
		);
		expect(data.result?.[0]?.results?.rows).toEqual([
			["Alice", "alice@example.com"],
			["Bob", "bob@example.com"],
		]);
	});

	test("rejects uploads with a different checksum and rolls back failed imports", async ({
		expect,
	}) => {
		const sql =
			"CREATE TABLE rollback_test (id INTEGER); INSERT INTO missing_table VALUES (1);";
		const { etag, uploadUrl, filename } = await startImport(
			"rollback-db-id",
			sql,
			expect
		);

		const upload = await mf.dispatchFetch(uploadUrl, {
			method: "PUT",
			body: "SELECT 1;",
		});
		const invalid = await expectValidResponse(
			upload,
			zD1ApiResponseCommonFailure,
			expect,
			400
		);
		expect(invalid.errors[0]?.message).toBe(
			"The SQL upload ETag does not match."
		);
		const valid = await mf.dispatchFetch(uploadUrl, {
			method: "PUT",
			body: sql,
		});
		expect(await valid.text()).toBe("");
		expect(valid.status).toBe(200);

		const wrongDatabase = await postD1("another-db-id", "import", {
			action: "ingest",
			etag,
			filename,
		});
		expect(wrongDatabase.status).toBe(404);
		await wrongDatabase.body?.cancel();

		const ingest = await postD1("rollback-db-id", "import", {
			action: "ingest",
			etag,
			filename,
		});
		expect(ingest.status).toBe(200);
		expect(await ingest.json()).toMatchObject({
			result: {
				status: "error",
				error: expect.stringContaining("no such table: missing_table"),
				errors: [expect.stringContaining("no such table: missing_table")],
			},
		});
		const query = await postD1("rollback-db-id", "raw", {
			sql: "SELECT name FROM sqlite_schema WHERE name = 'rollback_test'",
		});
		const data = await expectValidResponse(
			query,
			zD1RawDatabaseQueryResponse,
			expect
		);
		expect(data.result?.[0]?.results?.rows).toEqual([]);
	});

	test("honours export dump options and returns the same snapshot when polled", async ({
		expect,
	}) => {
		const response = await postD1("test-db-id", "export", {
			output_format: "polling",
			dump_options: { no_data: true, tables: ["users"] },
		});
		const data = await expectValidResponse(
			response,
			zD1ExportDatabaseResponse,
			expect
		);
		expect(data.result?.status).toBe("complete");
		const signedUrl =
			data.result?.status === "complete"
				? data.result.result?.signed_url
				: undefined;
		if (!signedUrl) {
			throw new Error("Expected a D1 download URL.");
		}
		const poll = await postD1("test-db-id", "export", {
			output_format: "polling",
			current_bookmark: data.result?.at_bookmark,
		});
		expect(await poll.json()).toEqual(data);
		const download = await mf.dispatchFetch(signedUrl);
		const sql = await download.text();
		expect(download.status).toBe(200);
		expect(sql).toContain("CREATE TABLE users");
		expect(sql).not.toContain("INSERT INTO");
	});

	test("returns a terminal export error for unsupported virtual tables", async ({
		expect,
	}) => {
		const setup = await postD1("virtual-table-db", "raw", {
			sql: "CREATE VIRTUAL TABLE documents USING fts5(title)",
		});
		await expectValidResponse(setup, zD1RawDatabaseQueryResponse, expect);

		const response = await postD1("virtual-table-db", "export", {
			output_format: "polling",
		});
		const data = await expectValidResponse(
			response,
			zD1ExportDatabaseResponse,
			expect
		);
		expect(data.result).toMatchObject({
			status: "error",
			error:
				"D1 Export error: cannot export databases with Virtual Tables (fts5)",
		});
	});

	describe("POST /d1/database/:database_id/raw", () => {
		test("returns results as arrays with column names", async ({ expect }) => {
			const response = await mf.dispatchFetch(
				`${BASE_URL}/d1/database/test-db-id/raw`,
				{
					body: JSON.stringify({
						sql: "SELECT id, name FROM users WHERE id = 1",
					}),
					headers: {
						"Content-Type": "application/json",
					},
					method: "POST",
				}
			);

			expect(response.headers.get("Content-Type")).toBe("application/json");

			const data = await expectValidResponse(
				response,
				zD1RawDatabaseQueryResponse,
				expect
			);

			expect(data.success).toBe(true);
			expect(data.result).toHaveLength(1);
			expect(data.result?.[0]).toMatchObject({
				results: {
					columns: ["id", "name"],
					rows: [[1, "Alice"]],
				},
				success: true,
			});
		});

		test("handles query with parameters", async ({ expect }) => {
			const response = await mf.dispatchFetch(
				`${BASE_URL}/d1/database/test-db-id/raw`,
				{
					method: "POST",
					headers: {
						"Content-Type": "application/json",
					},
					body: JSON.stringify({
						sql: "SELECT name, email FROM users WHERE name = ?",
						params: ["Bob"],
					}),
				}
			);

			expect(response.headers.get("Content-Type")).toBe("application/json");

			const data = await expectValidResponse(
				response,
				zD1RawDatabaseQueryResponse,
				expect
			);

			expect(data).toMatchObject({
				result: [
					{
						results: {
							columns: ["name", "email"],
							rows: [["Bob", "bob@example.com"]],
						},
						success: true,
					},
				],
				success: true,
			});
		});

		test("handles batch queries", async ({ expect }) => {
			const response = await mf.dispatchFetch(
				`${BASE_URL}/d1/database/test-db-id/raw`,
				{
					body: JSON.stringify({
						batch: [
							{ sql: "SELECT id FROM users WHERE id = 1" },
							{ sql: "SELECT name FROM users WHERE id = 2" },
						],
					}),
					headers: {
						"Content-Type": "application/json",
					},
					method: "POST",
				}
			);

			expect(response.headers.get("Content-Type")).toBe("application/json");

			const data = await expectValidResponse(
				response,
				zD1RawDatabaseQueryResponse,
				expect
			);

			expect(data).toMatchObject({
				result: [
					{
						results: {
							columns: ["id"],
							rows: [[1]],
						},
						success: true,
					},
					{
						results: {
							columns: ["name"],
							rows: [["Bob"]],
						},
						success: true,
					},
				],
				success: true,
			});
		});

		test("addresses an unlisted database", async ({ expect }) => {
			const response = await mf.dispatchFetch(
				`${BASE_URL}/d1/database/non-existent-id/raw`,
				{
					body: JSON.stringify({
						sql: "SELECT 1",
					}),
					headers: {
						"Content-Type": "application/json",
					},
					method: "POST",
				}
			);

			expect(response.headers.get("Content-Type")).toBe("application/json");

			const data = await expectValidResponse(
				response,
				zD1RawDatabaseQueryResponse,
				expect
			);

			expect(data).toMatchObject({
				result: [
					{
						results: { columns: ["1"], rows: [[1]] },
						success: true,
					},
				],
				success: true,
			});
		});

		test("returns error for invalid SQL", async ({ expect }) => {
			const response = await mf.dispatchFetch(
				`${BASE_URL}/d1/database/test-db-id/raw`,
				{
					body: JSON.stringify({
						sql: "INVALID SQL STATEMENT",
					}),
					headers: {
						"Content-Type": "application/json",
					},
					method: "POST",
				}
			);

			expect(response.headers.get("Content-Type")).toBe("application/json");

			const data = await expectValidResponse(
				response,
				zD1ApiResponseCommonFailure,
				expect,
				500
			);

			expect(data).toMatchObject({
				errors: [expect.objectContaining({ code: 10001 })],
				success: false,
			});
		});
	});

	describe("validation", () => {
		test("returns 400 for invalid batch item", async ({ expect }) => {
			const response = await mf.dispatchFetch(
				`${BASE_URL}/d1/database/test-db-id/raw`,
				{
					body: JSON.stringify({
						batch: [{ sql: 123 }], // sql in batch should be a string
					}),
					headers: {
						"Content-Type": "application/json",
					},
					method: "POST",
				}
			);

			expect(response.headers.get("Content-Type")).toBe("application/json");

			const data = await expectValidResponse(
				response,
				zD1ApiResponseCommonFailure,
				expect,
				400
			);

			expect(data).toMatchObject({
				errors: [expect.objectContaining({ code: 10001 })],
				success: false,
			});
		});

		test("returns 400 for empty object body", async ({ expect }) => {
			const response = await mf.dispatchFetch(
				`${BASE_URL}/d1/database/test-db-id/raw`,
				{
					body: JSON.stringify({}),
					headers: {
						"Content-Type": "application/json",
					},
					method: "POST",
				}
			);

			expect(response.headers.get("Content-Type")).toBe("application/json");

			const data = await expectValidResponse(
				response,
				zD1ApiResponseCommonFailure,
				expect,
				400
			);

			expect(data).toMatchObject({
				errors: [
					expect.objectContaining({
						code: 10001,
						message: "Invalid input",
					}),
				],
				success: false,
			});
		});
	});
});

test("addresses arbitrary database IDs without a D1 binding", async ({
	expect,
}) => {
	const mf = createUnboundStorageExplorer();

	try {
		await mf.ready;
		const queryUrl = `${BASE_URL}/d1/database/arbitrary-database/raw`;
		const writeResponse = await dispatchFetchWithRetry(mf, queryUrl, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				batch: [
					{ sql: "CREATE TABLE entries (value TEXT NOT NULL)" },
					{ sql: "INSERT INTO entries VALUES ('unbound-content')" },
				],
			}),
		});
		expect(writeResponse.status).toBe(200);
		expect(await writeResponse.json()).toMatchObject({ success: true });

		const readResponse = await dispatchFetchWithRetry(mf, queryUrl, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ sql: "SELECT value FROM entries" }),
		});
		expect(readResponse.status).toBe(200);
		expect(await readResponse.json()).toMatchObject({
			result: [
				{
					results: {
						columns: ["value"],
						rows: [["unbound-content"]],
					},
				},
			],
			success: true,
		});
	} finally {
		await disposeWithRetry(mf);
	}
});

test("routes arbitrary database IDs through the shared-storage owner", async ({
	expect,
}) => {
	const { owner, client } = await createSharedStorageExplorerPair();

	try {
		await client.ready;
		const queryUrl = `${BASE_URL}/d1/database/arbitrary-database/raw`;
		const writeResponse = await dispatchFetchWithRetry(client, queryUrl, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				batch: [
					{ sql: "CREATE TABLE entries (value TEXT NOT NULL)" },
					{ sql: "INSERT INTO entries VALUES ('written-through-client')" },
				],
			}),
		});
		expect(writeResponse.status).toBe(200);
		expect(await writeResponse.json()).toMatchObject({ success: true });

		const readResponse = await dispatchFetchWithRetry(owner, queryUrl, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ sql: "SELECT value FROM entries" }),
		});
		expect(readResponse.status).toBe(200);
		expect(await readResponse.json()).toMatchObject({
			result: [
				{
					results: {
						columns: ["value"],
						rows: [["written-through-client"]],
					},
				},
			],
			success: true,
		});
	} finally {
		await Promise.all([disposeWithRetry(client), disposeWithRetry(owner)]);
	}
});
