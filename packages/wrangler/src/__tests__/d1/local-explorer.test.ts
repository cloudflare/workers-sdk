import assert from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterEach, beforeEach, describe, it } from "vitest";
import { mockConsoleMethods } from "../helpers/mock-console";
import { useMockIsTTY } from "../helpers/mock-istty";
import { runWrangler } from "../helpers/run-wrangler";

const databaseId = "local-d1-parity";
const explorerDatabaseUrl = `http://localhost/cdn-cgi/local/explorer/api/d1/database/${databaseId}`;
const fixture = `
BEGIN TRANSACTION;
CREATE TABLE entries (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE audit (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
CREATE TRIGGER record_entry AFTER INSERT ON entries BEGIN
  INSERT INTO audit VALUES (NEW.id, NEW.value);
END;
INSERT INTO entries VALUES (1, 'Zoë; O''Brien'), (2, 'Log: BEGIN TRANSACTION; then COMMIT;');
COMMIT;
`;

function createMiniflare(resourcePersistencePath?: string) {
	return new Miniflare({
		...convertV4MiniflareOptions({
			modules: true,
			script: "export default {};",
			cf: false,
			d1Databases: { DATABASE: databaseId },
			resourcePersistencePath,
		}),
		unsafeLocalExplorer: true,
	});
}

type Database = Awaited<ReturnType<Miniflare["getD1Database"]>>;

async function readWranglerDatabase<T>(read: (db: Database) => Promise<T>) {
	const mf = createMiniflare(path.resolve(".wrangler", "state", "v3"));
	try {
		return await read(await mf.getD1Database("DATABASE"));
	} finally {
		await mf.dispose();
	}
}

function readSchema(db: Database) {
	// Explorer imports request a session bookmark, which creates this internal table.
	return db
		.prepare(
			"SELECT type, name, sql FROM sqlite_schema WHERE name != '_cf_METADATA' ORDER BY name"
		)
		.raw();
}

async function readDatabase(db: Database) {
	return {
		schema: await readSchema(db),
		entries: await db.prepare("SELECT * FROM entries ORDER BY id").raw(),
		audit: await db.prepare("SELECT * FROM audit ORDER BY id").raw(),
	};
}

async function postD1<T>(mf: Miniflare, operation: string, body: object) {
	const response = await mf.dispatchFetch(
		`${explorerDatabaseUrl}/${operation}`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}
	);
	assert.equal(response.status, 200);
	return ((await response.json()) as { result: T }).result;
}

async function importSql(mf: Miniflare, sql: string) {
	const etag = createHash("md5").update(sql).digest("hex");
	const { filename, upload_url } = await postD1<{
		filename: string;
		upload_url: string;
	}>(mf, "import", { action: "init", etag });
	const upload = await mf.dispatchFetch(upload_url, {
		method: "PUT",
		body: sql,
	});
	assert.equal(upload.status, 200);
	await upload.body?.cancel();
	return postD1<{ status: string; error?: string }>(mf, "import", {
		action: "ingest",
		etag,
		filename,
	});
}

describe("Local Explorer D1 transfer parity", () => {
	runInTempDir();
	mockConsoleMethods();
	const { setIsTTY } = useMockIsTTY();
	let explorer: Miniflare;

	beforeEach(() => {
		setIsTTY(false);
		writeWranglerConfig({
			d1_databases: [
				{ binding: "DATABASE", database_name: "db", database_id: databaseId },
			],
		});
		explorer = createMiniflare();
	});

	afterEach(async () => {
		await explorer.dispose();
	});

	it("matches Wrangler's imported schema, rows, and SQL dumps", async ({
		expect,
	}) => {
		writeFileSync("source.sql", fixture);
		await runWrangler("d1 execute db --local --file source.sql");
		expect(await importSql(explorer, fixture)).toMatchObject({
			status: "complete",
		});

		const wrangler = await readWranglerDatabase(readDatabase);
		const local = await readDatabase(await explorer.getD1Database("DATABASE"));
		expect(local).toEqual(wrangler);
		expect(local.entries).toEqual([
			[1, "Zoë; O'Brien"],
			[2, "Log: BEGIN TRANSACTION; then COMMIT;"],
		]);
		expect(local.audit).toEqual(local.entries);

		for (const { args, dumpOptions } of [
			{ args: "", dumpOptions: {} },
			{ args: "--no-data", dumpOptions: { no_data: true } },
			{ args: "--no-schema", dumpOptions: { no_schema: true } },
			{ args: "--table entries", dumpOptions: { tables: ["entries"] } },
		]) {
			await runWrangler(`d1 export db --local --output wrangler.sql ${args}`);
			const exported = await postD1<{
				status: string;
				result?: { signed_url: string };
			}>(explorer, "export", {
				output_format: "polling",
				dump_options: dumpOptions,
			});
			expect(exported.status).toBe("complete");
			assert(exported.result);
			const download = await explorer.dispatchFetch(exported.result.signed_url);
			expect(download.status).toBe(200);
			expect(
				Buffer.from(await download.arrayBuffer()),
				args || "full dump"
			).toEqual(readFileSync("wrangler.sql"));
		}
	});

	it("rolls back earlier statements like Wrangler when a later statement fails", async ({
		expect,
	}) => {
		const sql = fixture + "INSERT INTO missing VALUES (1);";
		writeFileSync("invalid.sql", sql);
		await expect(
			runWrangler("d1 execute db --local --file invalid.sql")
		).rejects.toThrow("no such table: missing");
		expect(await importSql(explorer, sql)).toMatchObject({
			status: "error",
			error: expect.stringContaining("no such table: missing"),
		});

		expect(await readWranglerDatabase(readSchema)).toEqual([]);
		expect(await readSchema(await explorer.getD1Database("DATABASE"))).toEqual(
			[]
		);
	});
});
