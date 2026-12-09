import fs from "node:fs";
import { join } from "node:path";
import { UserError } from "@cloudflare/workers-utils";
import {
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, it } from "vitest";
import { LOCAL_QUERY_SCRIPT } from "../../d1/execute";
import { mockAccountId, mockApiToken } from "../helpers/mock-account-id";
import { mockConsoleMethods } from "../helpers/mock-console";
import { useMockIsTTY } from "../helpers/mock-istty";
import { createFetchResult, msw } from "../helpers/msw";
import { getMswSuccessMembershipHandlers } from "../helpers/msw/";
import { runWrangler } from "../helpers/run-wrangler";

describe("execute", () => {
	const std = mockConsoleMethods();
	runInTempDir();
	const { setIsTTY } = useMockIsTTY();

	// We turn on SENTRY reporting so that we can prove that Wrangler will not attempt to report user errors.
	useSentry();

	it("should require login when running against prod", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		await expect(
			runWrangler("d1 execute db --command 'select 1;' --remote")
		).rejects.toThrow(
			`In a non-interactive environment, it's necessary to set a CLOUDFLARE_API_TOKEN environment variable for wrangler to work. Please go to https://developers.cloudflare.com/fundamentals/api/get-started/create-token/ for instructions on how to create an api token, and assign its value to CLOUDFLARE_API_TOKEN.

To continue without logging in, rerun this command with \`--temporary\`. Wrangler will use a temporary account and print a claim URL.`
		);
	});

	it("should expect either --command or --file", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		await expect(runWrangler("d1 execute db")).rejects.toThrow(
			`Missing required option --command or --file. Provide a SQL command inline with --command="<SQL>", or a path to a SQL file with --file=<path>.`
		);
	});

	it("should reject use of both --command and --file", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		await expect(
			runWrangler(
				"d1 execute db --command='SELECT * FROM CUSTOMERS' --file=query.sql"
			)
		).rejects.toThrowErrorMatchingInlineSnapshot(
			`[Error: Error: can't provide both --command and --file.]`
		);
		expect(std.out).not.toMatch(
			"Would you like to report this error to Cloudflare?"
		);
	});

	it("should reject the use of --remote with --local", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		await expect(
			runWrangler(`d1 execute db --command "select;" --local --remote`)
		).rejects.toThrow(`Error: can't use --local and --remote at the same time`);
	});

	it("should reject the use of --preview with --local", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		await expect(
			runWrangler(`d1 execute db --command "select;" --local --preview`)
		).rejects.toThrow(
			`Cannot use --preview without --remote. The --preview flag targets a preview D1 database, which requires the --remote flag. Remove --preview or add --remote.`
		);
	});

	it("should reject the use of --preview with --local with --json", async ({
		expect,
	}) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		await expect(
			runWrangler(`d1 execute db --command "select;" --local --preview --json`)
		).rejects.toThrow(
			JSON.stringify(
				{
					error: {
						text: "Cannot use --preview without --remote. The --preview flag targets a preview D1 database, which requires the --remote flag. Remove --preview or add --remote.",
					},
				},
				null,
				2
			)
		);
	});

	it("should reject a binary SQLite DB", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});
		const path = join(__dirname, "fixtures", "db.sqlite3");
		fs.copyFileSync(path, "db.sqlite3");

		await expect(
			runWrangler(`d1 execute db --file db.sqlite3 --local --json`)
		).rejects.toThrow(
			JSON.stringify(
				{
					error: {
						text: "Provided file is a binary SQLite database file instead of an SQL text file. The execute command can only process SQL text files. Please export an SQL file from your SQLite database and try again.",
					},
				},
				null,
				2
			)
		);
	});

	it("should throw a UserError if file does not exist", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		await expect(runWrangler(`d1 execute db --file missing.sql --local --json`))
			.rejects.toThrowErrorMatchingInlineSnapshot(`
			[Error: {
			  "error": {
			    "text": "Unable to read SQL text file /"missing.sql/". Please check the file path and try again."
			  }
			}]
		`);
	});

	it("should treat SQLite constraint errors as UserErrors", async ({
		expect,
	}) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		// First create a table with a foreign key constraint
		const setupSQL = `
			CREATE TABLE users (id INTEGER PRIMARY KEY);
			CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER, FOREIGN KEY(user_id) REFERENCES users(id));
		`;
		fs.writeFileSync("setup.sql", setupSQL);
		await runWrangler("d1 execute db --file setup.sql --local");

		// Now try to violate the foreign key constraint
		const violationSQL = `INSERT INTO posts (id, user_id) VALUES (1, 999);`;
		fs.writeFileSync("violation.sql", violationSQL);

		await expect(
			runWrangler("d1 execute db --file violation.sql --local")
		).rejects.toThrow(UserError);
	});

	it("should show banner by default", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		await runWrangler("d1 execute db --command 'select 1;'");
		expect(std.out).toContain("⛅️ wrangler x.x.x");
	});

	it("should execute locally without database_id", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [{ binding: "D1", database_name: "D1" }],
		});

		await runWrangler("d1 execute D1 --command 'select 1;' --local");
		expect(std.out).toContain("1 command executed successfully");
	});

	it("should output valid JSON with --json flag", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		await runWrangler("d1 execute db --command 'select 1;' --json");
		expect(JSON.parse(std.out)).toMatchObject([
			{
				results: [{ "1": 1 }],
				success: true,
			},
		]);
	});

	it("should output JSON null for SQL NULL values with --json flag", async ({
		expect,
	}) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		await runWrangler(
			"d1 execute db --command 'SELECT 1 as id, null as name;' --json"
		);
		const parsed = JSON.parse(std.out);
		expect(parsed[0].results[0].name).toBeNull();
	});

	it("should not drop columns that share a name when joining tables (#3160)", async ({
		expect,
	}) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		await runWrangler(
			"d1 execute db --local --json --command 'CREATE TABLE users (id INTEGER); CREATE TABLE posts (id INTEGER, owner INTEGER); INSERT INTO users VALUES (1); INSERT INTO posts VALUES (10, 1); SELECT users.id, posts.id FROM users LEFT JOIN posts ON posts.owner = users.id;'"
		);
		const parsed = JSON.parse(std.out);
		// Both `id` columns are kept; the later one is numbered
		expect(parsed[parsed.length - 1].results).toEqual([{ id: 1, "id:1": 10 }]);
	});

	it("should not reuse a column name a query already selects when numbering duplicates (#3160)", async ({
		expect,
	}) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		await runWrangler(
			`d1 execute db --local --json --command 'SELECT 1 AS id, 2 AS id, 3 AS "id:1";'`
		);
		const parsed = JSON.parse(std.out);
		// `id:1` is the query's own alias, so the second `id` becomes `id:2`
		expect(parsed[0].results).toEqual([{ id: 1, "id:2": 2, "id:1": 3 }]);
	});

	it("should say that local queries ran when their results are too large to return", async ({
		expect,
	}) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		// 400 rows of 90,000 characters is over the 32 MiB that results may take
		await expect(
			runWrangler(
				`d1 execute db --local --command "CREATE TABLE t (v TEXT); WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 400) INSERT INTO t SELECT printf('%.*c', 90000, 'x') FROM c RETURNING v;"`
			)
		).rejects.toThrow(
			"The queries did run, and any changes they made to the database were saved."
		);

		const outBefore = std.out.length;
		await runWrangler(
			`d1 execute db --local --json --command "SELECT count(*) AS n FROM t;"`
		);
		expect(JSON.parse(std.out.slice(outBefore))[0].results).toEqual([
			{ n: 400 },
		]);
	});

	it("should run local SQL files too large to send over RPC", async ({
		expect,
	}) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});
		// 400 inserts of 90,000 characters each is over the 32 MiB RPC limit
		const value = "x".repeat(90_000);
		fs.writeFileSync(
			"seed.sql",
			"CREATE TABLE t (v TEXT);\n" +
				`INSERT INTO t VALUES ('${value}');\n`.repeat(400)
		);

		await runWrangler("d1 execute db --local --file seed.sql");
		expect(std.out).toContain("401 commands executed successfully.");

		const outBefore = std.out.length;
		await runWrangler(
			`d1 execute db --local --json --command "SELECT count(*) AS n FROM t;"`
		);
		expect(JSON.parse(std.out.slice(outBefore))[0].results).toEqual([
			{ n: 400 },
		]);
	});

	it("should keep same-named columns from local SQL files that fit in RPC (#3160)", async ({
		expect,
	}) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});
		// 210 inserts of 90,000 ASCII characters each is about 18 MiB, under
		// the 32 MiB RPC limit
		const value = "x".repeat(90_000);
		fs.writeFileSync(
			"seed.sql",
			"CREATE TABLE t (v TEXT);\n" +
				`INSERT INTO t VALUES ('${value}');\n`.repeat(210) +
				"SELECT 1 AS id, 2 AS id;\n"
		);

		await runWrangler("d1 execute db --local --json --file seed.sql");
		const parsed = JSON.parse(std.out);
		expect(parsed[parsed.length - 1].results).toEqual([{ id: 1, "id:1": 2 }]);
	});

	it("should count Latin-1 SQL at 1 byte a character when choosing how to run it (#3160)", async ({
		expect,
	}) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});
		// 380 inserts of 45,000 "é"s is about 33 MiB in UTF-8, but V8
		// serializes "é" in 1 byte, so it fits in RPC and keeps both columns
		const value = "é".repeat(45_000);
		fs.writeFileSync(
			"seed.sql",
			"CREATE TABLE t (v TEXT);\n" +
				`INSERT INTO t VALUES ('${value}');\n`.repeat(380) +
				"SELECT 1 AS id, 2 AS id;\n"
		);

		await runWrangler("d1 execute db --local --json --file seed.sql");
		const parsed = JSON.parse(std.out);
		expect(parsed[parsed.length - 1].results).toEqual([{ id: 1, "id:1": 2 }]);
	});

	it("should count SQL outside Latin-1 at 2 bytes a character when choosing how to run it", async ({
		expect,
	}) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});
		// 600 inserts of 30,000 "€"s is 18M characters, which V8 serializes in
		// 2 bytes each, over the 32 MiB RPC limit, so it must run with batch()
		const value = "€".repeat(30_000);
		fs.writeFileSync(
			"seed.sql",
			"CREATE TABLE t (v TEXT);\n" +
				`INSERT INTO t VALUES ('${value}');\n`.repeat(600)
		);

		await runWrangler("d1 execute db --local --file seed.sql");
		expect(std.out).toContain("601 commands executed successfully.");
	});

	it("should only run local queries sent with the run's token", async ({
		expect,
	}) => {
		const mf = new Miniflare(
			convertV4MiniflareOptions({
				modules: true,
				script: LOCAL_QUERY_SCRIPT,
				d1Databases: { DATABASE: "xxxx" },
				bindings: { QUERY_TOKEN: "the-token" },
				compatibilityFlags: ["d1_binding_jsrpc"],
			})
		);
		try {
			const body = JSON.stringify({ queries: [{ sql: "SELECT 1 AS one;" }] });
			for (const headers of [
				{},
				{ Authorization: "Bearer another-token" },
				{ Authorization: "Bearer the-token-and-more" },
			]) {
				const response = await mf.dispatchFetch("http://localhost/", {
					method: "POST",
					headers,
					body,
				});
				expect(response.status).toBe(401);
				await response.arrayBuffer();
			}

			const response = await mf.dispatchFetch("http://localhost/", {
				method: "POST",
				headers: { Authorization: "Bearer the-token" },
				body,
			});
			expect(await response.json()).toMatchObject({
				results: [{ data: { columns: ["one"], rows: [[1]] } }],
			});
		} finally {
			await mf.dispose();
		}
	});

	describe("remote", () => {
		mockAccountId({ accountId: "some-account-id" });
		mockApiToken();

		it("should not drop columns that share a name when joining tables (#3160)", async ({
			expect,
		}) => {
			setIsTTY(false);
			writeWranglerConfig({
				d1_databases: [
					{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
				],
			});
			msw.use(
				...getMswSuccessMembershipHandlers([
					{ id: "some-account-id", name: "test-account" },
				]),
				http.get("*/accounts/:accountId/d1/database", async () => {
					return HttpResponse.json(
						createFetchResult([
							{ uuid: "xxxx", name: "db", created_at: "", version: "alpha" },
						])
					);
				}),
				http.post(
					"*/accounts/:accountId/d1/database/:databaseId/raw",
					async () => {
						return HttpResponse.json(
							createFetchResult([
								{
									results: {
										columns: ["id", "id", "title"],
										rows: [
											[1, 10, "first"],
											[1, 11, "second"],
										],
									},
									success: true,
									meta: { duration: 1, rows_read: 4 },
								},
							])
						);
					}
				)
			);

			await runWrangler(
				"d1 execute db --remote --json --command 'SELECT users.id, posts.id, posts.title FROM users JOIN posts ON posts.owner = users.id;'"
			);
			expect(JSON.parse(std.out)).toEqual([
				{
					results: [
						{ id: 1, "id:1": 10, title: "first" },
						{ id: 1, "id:1": 11, title: "second" },
					],
					success: true,
					meta: { duration: 1, rows_read: 4 },
				},
			]);
		});
	});

	describe("duration formatting", () => {
		mockAccountId({ accountId: "some-account-id" });
		mockApiToken();

		it("should format duration to 2 decimal places in milliseconds for remote execution", async ({
			expect,
		}) => {
			setIsTTY(false);
			writeWranglerConfig({
				d1_databases: [
					{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
				],
			});

			msw.use(
				...getMswSuccessMembershipHandlers([
					{
						id: "some-account-id",
						name: "test-account",
					},
				])
			);

			msw.use(
				http.get("*/accounts/:accountId/d1/database", async () => {
					return HttpResponse.json(
						createFetchResult([
							{ uuid: "xxxx", name: "db", created_at: "", version: "alpha" },
						])
					);
				}),
				http.post(
					"*/accounts/:accountId/d1/database/:databaseId/raw",
					async () => {
						return HttpResponse.json(
							createFetchResult([
								{
									results: { columns: ["result"], rows: [[1]] },
									success: true,
									meta: { duration: 123.456 },
								},
							])
						);
					}
				)
			);

			await runWrangler("d1 execute db --command 'select 1;' --remote");
			expect(std.out).toMatch("🚣 Executed 1 command in 123.46ms");
		});

		it("should preserve quoted CRLF when normalizing commands sent to the remote query API", async ({
			expect,
		}) => {
			setIsTTY(false);
			writeWranglerConfig({
				d1_databases: [
					{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
				],
			});

			msw.use(
				...getMswSuccessMembershipHandlers([
					{
						id: "some-account-id",
						name: "test-account",
					},
				])
			);

			let sentSql: string | undefined;
			msw.use(
				http.get("*/accounts/:accountId/d1/database", async () => {
					return HttpResponse.json(
						createFetchResult([
							{ uuid: "xxxx", name: "db", created_at: "", version: "alpha" },
						])
					);
				}),
				http.post(
					"*/accounts/:accountId/d1/database/:databaseId/raw",
					async ({ request }) => {
						sentSql = ((await request.json()) as { sql: string }).sql;
						return HttpResponse.json(
							createFetchResult([
								{
									results: { columns: ["result"], rows: [[1]] },
									success: true,
									meta: { duration: 100 },
								},
							])
						);
					}
				)
			);

			await runWrangler(
				"d1 execute db --remote --command \"CREATE TRIGGER trg BEFORE DELETE ON probe_z\r\nBEGIN\r\n  SELECT RAISE(ABORT, 'no\r\nchange');\r\nEND;\""
			);

			expect(sentSql).toBe(
				"CREATE TRIGGER trg BEFORE DELETE ON probe_z\nBEGIN\n  SELECT RAISE(ABORT, 'no\r\nchange');\nEND;"
			);
		});

		it("should format batch execution duration with 2 decimal places", async ({
			expect,
		}) => {
			setIsTTY(false);
			writeWranglerConfig({
				d1_databases: [
					{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
				],
			});

			msw.use(
				...getMswSuccessMembershipHandlers([
					{
						id: "some-account-id",
						name: "test-account",
					},
				])
			);

			msw.use(
				http.get("*/accounts/:accountId/d1/database", async () => {
					return HttpResponse.json(
						createFetchResult([
							{ uuid: "xxxx", name: "db", created_at: "", version: "alpha" },
						])
					);
				}),
				http.post(
					"*/accounts/:accountId/d1/database/:databaseId/raw",
					async () => {
						return HttpResponse.json(
							createFetchResult([
								{
									results: { columns: ["result"], rows: [[1]] },
									success: true,
									meta: { duration: 100 },
								},
								{
									results: { columns: ["result"], rows: [[2]] },
									success: true,
									meta: { duration: 200.5 },
								},
								{
									results: { columns: ["result"], rows: [[3]] },
									success: true,
									meta: { duration: 50.25 },
								},
							])
						);
					}
				)
			);

			await runWrangler(
				"d1 execute db --command 'select 1; select 2; select 3;' --remote"
			);
			// Total: 100 + 200.5 + 50.25 = 350.75ms (with 2 decimal places)
			expect(std.out).toMatch("🚣 Executed 3 commands in 350.75ms");
		});
	});
});

function useSentry() {
	// @ts-expect-error TS does not know about SENTRY_DSN
	const oldSentryDsn = global.SENTRY_DSN;
	beforeEach(() => {
		// @ts-expect-error TS does not know about SENTRY_DSN
		global.SENTRY_DSN = "FAKE_VALUE";
	});
	afterEach(() => {
		// @ts-expect-error TS does not know about SENTRY_DSN
		global.SENTRY_DSN = oldSentryDsn;
	});
}
