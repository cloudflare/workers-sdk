import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, test } from "vitest";
import { CorePaths } from "../../../src/workers/core/constants";
import {
	zD1ApiResponseCommonFailure,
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

const BASE_URL = `http://localhost${CorePaths.EXPLORER}/api`;

describe("D1 API", () => {
	let mf: Miniflare;

	beforeAll(async () => {
		mf = new Miniflare({
			inspectorPort: 0,
			unsafeLocalExplorer: true,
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

test.for([
	// Headers lose leading and trailing spaces
	" spaced-db ",
	// A literal percent escape must not be decoded
	"tenant%2Bdev",
])("addresses the database ID %j exactly", async (id, { expect }) => {
	const mf = new Miniflare({
		inspectorPort: 0,
		unsafeLocalExplorer: true,
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2026-01-01",
					manifest: singleModuleManifest(
						`export default { fetch() { return new Response("user worker"); } }`
					),
					env: { DB: { type: "d1", id } },
				},
			},
		],
	});

	try {
		const db = await mf.getD1Database("DB");
		await db.prepare("CREATE TABLE entries (value TEXT NOT NULL)").run();
		await db.prepare("INSERT INTO entries VALUES ('from-binding')").run();

		// The explorer must open the binding's database, not one with a similar ID
		const response = await dispatchFetchWithRetry(
			mf,
			`${BASE_URL}/d1/database/${encodeURIComponent(id)}/raw`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ sql: "SELECT value FROM entries" }),
			}
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			result: [{ results: { columns: ["value"], rows: [["from-binding"]] } }],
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
