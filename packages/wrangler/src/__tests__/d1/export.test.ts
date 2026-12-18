import fs from "node:fs";
import { setTimeout } from "node:timers/promises";
import {
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
import { describe, it } from "vitest";
import { mockAccountId, mockApiToken } from "../helpers/mock-account-id";
import { mockConsoleMethods } from "../helpers/mock-console";
import { mockConfirm } from "../helpers/mock-dialogs";
import { useMockIsTTY } from "../helpers/mock-istty";
import { getMswSuccessMembershipHandlers } from "../helpers/msw";
import { msw } from "../helpers/msw";
import { runWrangler } from "../helpers/run-wrangler";

describe("export", () => {
	mockAccountId({ accountId: null });
	mockApiToken();
	const std = mockConsoleMethods();
	runInTempDir();
	const { setIsTTY } = useMockIsTTY();

	it("should throw if output is missing", async ({ expect }) => {
		await expect(runWrangler("d1 export db")).rejects.toThrow(
			`Missing required argument: output`
		);
	});

	it("should throw if output is a directory", async ({ expect }) => {
		fs.mkdirSync("test-dir");

		await expect(runWrangler("d1 export db --output test-dir")).rejects.toThrow(
			`Please specify a file path for --output, not a directory.`
		);
	});

	it("should throw if local and remote are both set", async ({ expect }) => {
		await expect(
			runWrangler("d1 export db --local --remote --output test-local.sql")
		).rejects.toThrow("Arguments local and remote are mutually exclusive");
	});

	it("should handle local", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		// Verify the basic command works with an empty DB
		await runWrangler("d1 export db --output test-local.sql");
		expect(fs.readFileSync("test-local.sql", "utf8")).toBe(
			"PRAGMA defer_foreign_keys=TRUE;"
		);

		// Fill with data
		fs.writeFileSync(
			"data.sql",
			`
				CREATE TABLE foo(id INTEGER PRIMARY KEY, value TEXT);
				CREATE TABLE bar(id INTEGER PRIMARY KEY, value TEXT);
				INSERT INTO foo (value) VALUES ('xxx'),('yyy'),('zzz');
				INSERT INTO bar (value) VALUES ('aaa'),('bbb'),('ccc');
			`
		);
		await runWrangler("d1 execute db --file data.sql");

		// SQL output expectations
		const create_foo = "CREATE TABLE foo(id INTEGER PRIMARY KEY, value TEXT);";
		const create_bar = "CREATE TABLE bar(id INTEGER PRIMARY KEY, value TEXT);";
		const insert_foo = [
			`INSERT INTO "foo" ("id","value") VALUES(1,'xxx');`,
			`INSERT INTO "foo" ("id","value") VALUES(2,'yyy');`,
			`INSERT INTO "foo" ("id","value") VALUES(3,'zzz');`,
		];
		const insert_bar = [
			`INSERT INTO "bar" ("id","value") VALUES(1,'aaa');`,
			`INSERT INTO "bar" ("id","value") VALUES(2,'bbb');`,
			`INSERT INTO "bar" ("id","value") VALUES(3,'ccc');`,
		];

		// Full export
		await runWrangler("d1 export db --output test-full.sql");
		expect(fs.readFileSync("test-full.sql", "utf8")).toBe(
			[
				"PRAGMA defer_foreign_keys=TRUE;",
				create_foo,
				...insert_foo,
				create_bar,
				...insert_bar,
			].join("\n")
		);

		// Schema only
		await runWrangler("d1 export db --output test-schema.sql --no-data");
		expect(fs.readFileSync("test-schema.sql", "utf8")).toBe(
			["PRAGMA defer_foreign_keys=TRUE;", create_foo, create_bar].join("\n")
		);

		// Data only
		await runWrangler("d1 export db --output test-data.sql --no-schema");
		expect(fs.readFileSync("test-data.sql", "utf8")).toBe(
			["PRAGMA defer_foreign_keys=TRUE;", ...insert_foo, ...insert_bar].join(
				"\n"
			)
		);

		// The default d1 compatibility gives the same local export
		await runWrangler(
			"d1 export db --output test-data.sql --no-schema --compatibility d1"
		);
		expect(fs.readFileSync("test-data.sql", "utf8")).toBe(
			["PRAGMA defer_foreign_keys=TRUE;", ...insert_foo, ...insert_bar].join(
				"\n"
			)
		);

		// Foo only
		await runWrangler("d1 export db --output test-data.sql --table foo");
		expect(fs.readFileSync("test-data.sql", "utf8")).toBe(
			["PRAGMA defer_foreign_keys=TRUE;", create_foo, ...insert_foo].join("\n")
		);
	});

	it("should handle remote", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});
		msw.use(
			...getMswSuccessMembershipHandlers([
				{ id: "some-account-id", name: "test-account" },
			])
		);
		const mockSqlContent = "PRAGMA defer_foreign_keys=TRUE;";

		mockResponses();

		msw.use(
			http.get("https://example.com/xxxx-yyyy.sql", async () => {
				return HttpResponse.text(mockSqlContent, { status: 200 });
			})
		);

		await runWrangler("d1 export db --remote --output test-remote.sql");
		expect(fs.readFileSync("test-remote.sql", "utf8")).toBe(mockSqlContent);
	});

	it.for([
		["", {}],
		["--compatibility sqlite3_cli_only", { compatibility: "sqlite3_cli_only" }],
		[
			"--skip-unsupported-virtual-tables",
			{ skip_unsupported_virtual_tables: true },
		],
		["--skip-unsupported-virtual-tables=false", {}],
	] as const)(
		"should send the dump options on every poll (%s)",
		async ([flags, options], { expect }) => {
			setIsTTY(false);
			writeWranglerConfig({
				d1_databases: [
					{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
				],
			});
			msw.use(
				...getMswSuccessMembershipHandlers([
					{ id: "some-account-id", name: "test-account" },
				])
			);
			const requestBodies: Record<string, unknown>[] = [];
			mockResponses(requestBodies);
			msw.use(
				http.get("https://example.com/xxxx-yyyy.sql", async () => {
					return HttpResponse.text("PRAGMA defer_foreign_keys=TRUE;", {
						status: 200,
					});
				})
			);

			await runWrangler(
				`d1 export db --remote --output test-remote.sql ${flags}`
			);

			expect(requestBodies).toHaveLength(2);
			for (const request of requestBodies) {
				expect(request.dump_options).toEqual({
					no_schema: false,
					no_data: false,
					tables: [],
					...options,
				});
			}
			if ("skip_unsupported_virtual_tables" in options) {
				expect(std.warn).toMatch(/complete\s+backup/);
			} else {
				expect(std.warn).not.toMatch(/complete\s+backup/);
			}
		}
	);

	it("should reject skipping virtual tables in the SQLite CLI format", async ({
		expect,
	}) => {
		await expect(
			runWrangler(
				"d1 export db --remote --output export.sql --compatibility sqlite3_cli_only --skip-unsupported-virtual-tables"
			)
		).rejects.toThrow(
			"Cannot combine --skip-unsupported-virtual-tables with --compatibility sqlite3_cli_only."
		);
	});

	it("should export and restore the supported part of a local database on request", async ({
		expect,
	}) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
				{ binding: "RESTORE", database_name: "restore", database_id: "yyyy" },
			],
		});
		fs.writeFileSync(
			"data.sql",
			`
			CREATE TABLE documents (body TEXT);
			CREATE VIRTUAL TABLE search_fts USING fts5(body);
			CREATE TABLE search_fts_notes (body TEXT);
			CREATE TRIGGER populate_search AFTER INSERT ON documents BEGIN INSERT INTO search_fts VALUES (NEW.body); END;
			CREATE VIEW search_view AS SELECT body FROM "SEARCH_FTS";
			CREATE VIEW search_alias AS SELECT body FROM search_view;
			CREATE VIEW document_view AS SELECT body FROM documents;
			INSERT INTO documents VALUES ('keep me');
			INSERT INTO search_fts_notes VALUES ('keep this too');
		`
		);
		await runWrangler("d1 execute db --local --file data.sql");
		const command = "d1 export db --local --output export.sql";
		for (const flag of ["", "--skip-unsupported-virtual-tables=false"]) {
			await expect(runWrangler(`${command} ${flag}`)).rejects.toThrow(
				"Add --skip-unsupported-virtual-tables"
			);
		}
		expect(fs.existsSync("export.sql")).toBe(false);
		await runWrangler(`${command} --skip-unsupported-virtual-tables`);
		const [notice, ...dump] = fs.readFileSync("export.sql", "utf8").split("\n");
		expect(notice).toMatch(/^-- Partial D1 export:/);
		expect(dump).toEqual([
			"PRAGMA defer_foreign_keys=TRUE;",
			"CREATE TABLE documents (body TEXT);",
			`INSERT INTO "documents" ("body") VALUES('keep me');`,
			"CREATE TABLE search_fts_notes (body TEXT);",
			`INSERT INTO "search_fts_notes" ("body") VALUES('keep this too');`,
			"CREATE VIEW document_view AS SELECT body FROM documents;",
		]);
		await runWrangler("d1 execute restore --local --file export.sql");
		await runWrangler(
			'd1 execute restore --local --command "SELECT body FROM document_view"'
		);
		expect(std.out).toContain("keep me");
	});

	it("should throw if compatibility sqlite3_cli_only is used for a local export", async ({
		expect,
	}) => {
		await expect(
			runWrangler(
				"d1 export db --local --output test-local.sql --compatibility sqlite3_cli_only"
			)
		).rejects.toThrowErrorMatchingInlineSnapshot(
			`[Error: --compatibility sqlite3_cli_only is only supported for remote exports. Add the --remote flag.]`
		);
	});

	it.for(["--no-schema", "--no-data"])(
		"should throw if compatibility sqlite3_cli_only is used with %s",
		async (flag, { expect }) => {
			await expect(
				runWrangler(
					`d1 export db --remote --output test-remote.sql --compatibility sqlite3_cli_only ${flag}`
				)
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Cannot use --no-schema or --no-data with --compatibility sqlite3_cli_only. The SQLite CLI dump always includes the schema and the data.]`
			);
		}
	);

	it("should throw if compatibility has an unknown value", async ({
		expect,
	}) => {
		await expect(
			runWrangler(
				"d1 export db --remote --output test-remote.sql --compatibility foo"
			)
		).rejects.toThrow("Invalid values");
	});

	it("should prompt for confirmation when exporting remotely in interactive mode", async ({
		expect,
	}) => {
		setIsTTY(true);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});
		msw.use(
			...getMswSuccessMembershipHandlers([
				{ id: "some-account-id", name: "test-account" },
			])
		);
		const mockSqlContent = "PRAGMA defer_foreign_keys=TRUE;";

		mockConfirm({
			text: `⚠️ This process may take some time, during which your D1 database will be unavailable to serve queries.\n  Ok to proceed?`,
			result: true,
		});

		mockResponses();

		msw.use(
			http.get("https://example.com/xxxx-yyyy.sql", async () => {
				return HttpResponse.text(mockSqlContent, { status: 200 });
			})
		);

		await runWrangler("d1 export db --remote --output test-remote.sql");
		expect(fs.readFileSync("test-remote.sql", "utf8")).toBe(mockSqlContent);
	});

	it("should not export when confirmation is rejected", async ({ expect }) => {
		setIsTTY(true);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		mockConfirm({
			text: `⚠️ This process may take some time, during which your D1 database will be unavailable to serve queries.\n  Ok to proceed?`,
			result: false,
		});

		await runWrangler("d1 export db --remote --output test-remote.sql");
		expect(std.out).toContain("Not exporting.");
		expect(fs.existsSync("test-remote.sql")).toBe(false);
	});

	it("should skip confirmation when --skip-confirmation flag is used", async ({
		expect,
	}) => {
		setIsTTY(true);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});
		msw.use(
			...getMswSuccessMembershipHandlers([
				{ id: "some-account-id", name: "test-account" },
			])
		);
		const mockSqlContent = "PRAGMA defer_foreign_keys=TRUE;";

		mockResponses();

		msw.use(
			http.get("https://example.com/xxxx-yyyy.sql", async () => {
				return HttpResponse.text(mockSqlContent, { status: 200 });
			})
		);

		await runWrangler(
			"d1 export db --remote --skip-confirmation --output test-remote.sql"
		);
		expect(fs.readFileSync("test-remote.sql", "utf8")).toBe(mockSqlContent);
	});

	it("should handle remote presigned URL errors", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});
		msw.use(
			...getMswSuccessMembershipHandlers([
				{ id: "some-account-id", name: "test-account" },
			])
		);

		mockResponses();

		msw.use(
			http.get("https://example.com/xxxx-yyyy.sql", async () => {
				return HttpResponse.text(
					`<?xml version="1.0" encoding="UTF-8"?><Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>`,
					{ status: 403 }
				);
			})
		);

		await expect(
			runWrangler("d1 export db --remote --output test-remote.sql")
		).rejects.toThrow(
			/There was an error while downloading from the presigned URL with status code: 403/
		);
	});

	it("should export locally without database_id", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [{ binding: "D1", database_name: "D1" }],
		});

		await runWrangler("d1 export D1 --output test-remote.sql");
		expect(std.out).toContain("Exporting SQL to test-remote.sql...");
	});

	it("should fail when database_id absent from config and not found in API", async ({
		expect,
	}) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [{ binding: "D1", database_name: "D1" }],
		});
		msw.use(
			...getMswSuccessMembershipHandlers([
				{ id: "some-account-id", name: "test-account" },
			]),
			http.get("*/accounts/:accountId/d1/database/:name", () => {
				return HttpResponse.json(
					{ success: false, errors: [{ code: 7404, message: "Not Found" }] },
					{ status: 404 }
				);
			})
		);

		await expect(
			runWrangler("d1 export D1 --output test-remote.sql --remote")
		).rejects.toThrowErrorMatchingInlineSnapshot(
			`[Error: Couldn't find a D1 DB named 'D1' (bound as 'D1') in the API. Run 'wrangler d1 create D1' to create it.]`
		);
	});

	it("should handle multiple tables", async ({ expect }) => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: "xxxx" },
			],
		});

		// Fill with data
		fs.writeFileSync(
			"data.sql",
			`
				CREATE TABLE foo(id INTEGER PRIMARY KEY, value TEXT);
				CREATE TABLE bar(id INTEGER PRIMARY KEY, value TEXT);
				CREATE TABLE baz(id INTEGER PRIMARY KEY, value TEXT);
				INSERT INTO foo (value) VALUES ('xxx'),('yyy'),('zzz');
				INSERT INTO bar (value) VALUES ('aaa'),('bbb'),('ccc');
				INSERT INTO baz (value) VALUES ('111'),('222'),('333');
			`
		);
		await runWrangler("d1 execute db --file data.sql");

		await runWrangler(
			"d1 export db --output test-multiple.sql --table foo --table baz"
		);
		expect(fs.readFileSync("test-multiple.sql", "utf8")).toBe(
			[
				"PRAGMA defer_foreign_keys=TRUE;",
				"CREATE TABLE foo(id INTEGER PRIMARY KEY, value TEXT);",
				'INSERT INTO "foo" ("id","value") VALUES(1,\'xxx\');',
				'INSERT INTO "foo" ("id","value") VALUES(2,\'yyy\');',
				'INSERT INTO "foo" ("id","value") VALUES(3,\'zzz\');',
				"CREATE TABLE baz(id INTEGER PRIMARY KEY, value TEXT);",
				'INSERT INTO "baz" ("id","value") VALUES(1,\'111\');',
				'INSERT INTO "baz" ("id","value") VALUES(2,\'222\');',
				'INSERT INTO "baz" ("id","value") VALUES(3,\'333\');',
			].join("\n")
		);
	});
});

function mockResponses(requestBodies?: Record<string, unknown>[]) {
	msw.use(
		http.post(
			"*/accounts/:accountId/d1/database/:databaseId/export",
			async ({ request }) => {
				// This endpoint is polled recursively. If we respond immediately,
				// the callstack builds up quickly leading to a hard-to-debug OOM error.
				// This timeout ensures that if the endpoint is accidently polled infinitely
				// the test will timeout before breaching available memory
				await setTimeout(10);

				const body = (await request.json()) as Record<string, unknown>;
				requestBodies?.push(body);

				// First request, initiates a new task
				if (!body.current_bookmark) {
					return HttpResponse.json(
						{
							success: true,
							result: {
								success: true,
								type: "export",
								at_bookmark: "yyyy",
								status: "active",
								messages: [
									"Generating xxxx-yyyy.sql",
									"Uploaded part 2", // out-of-order uploads ok
									"Uploaded part 1",
								],
							},
						},
						{ status: 202 }
					);
				}
				// Subsequent request, sees that it is complete
				else {
					return HttpResponse.json(
						{
							success: true,
							result: {
								success: true,
								type: "export",
								at_bookmark: "yyyy",
								status: "complete",
								result: {
									filename: "xxxx-yyyy.sql",
									signed_url: "https://example.com/xxxx-yyyy.sql",
								},
								messages: [
									"Uploaded part 3",
									"Uploaded part 4",
									"Finished uploading xxxx-yyyy.sql in 4 parts.",
								],
							},
						},
						{ status: 200 }
					);
				}
			}
		)
	);
}
