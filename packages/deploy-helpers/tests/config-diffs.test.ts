import { mapWorkerMetadataBindings } from "@cloudflare/workers-utils";
import { describe, it } from "vitest";
import { getRemoteConfigDiff } from "../src/deploy/helpers/config-diffs";
import type { Config, Route } from "@cloudflare/workers-utils/config";

function compareRoutes(remoteRoutes: Route[], localRoutes: Route[]) {
	return getRemoteConfigDiff({ routes: remoteRoutes }, {
		routes: localRoutes,
	} as Config);
}

const customDomain = { pattern: "app.example.com", custom_domain: true };
const remoteCustomDomain = {
	...customDomain,
	zone_name: "example.com",
	enabled: true,
	previews_enabled: false,
};

describe("custom-domain remote config diffs", () => {
	it("ignores inferred zone metadata and effective defaults", ({ expect }) => {
		expect(compareRoutes([remoteCustomDomain], [customDomain])).toEqual({
			diff: null,
			nonDestructive: true,
		});
	});

	it("ignores inferred metadata for an apex domain", ({ expect }) => {
		const local = { pattern: "example.com", custom_domain: true };
		expect(
			compareRoutes([{ ...local, zone_name: "example.com" }], [local]).diff
		).toBeNull();
	});

	it("compares defaults when they are omitted remotely", ({ expect }) => {
		expect(
			compareRoutes(
				[customDomain],
				[{ ...customDomain, enabled: true, previews_enabled: false }]
			).diff
		).toBeNull();
	});

	it.for([
		{ zone_name: "example.org" },
		{ zone_id: "explicit-zone-id" },
		{ enabled: false },
		{ previews_enabled: true },
	])("preserves explicit local changes: %j", (change, { expect }) => {
		const result = compareRoutes(
			[remoteCustomDomain],
			[{ ...customDomain, ...change }]
		);
		expect(result.diff).not.toBeNull();
		expect(result.nonDestructive).toBe(false);
	});

	it.for([{ enabled: false }, { previews_enabled: true }])(
		"preserves explicit remote flag changes: %j",
		(change, { expect }) => {
			expect(
				compareRoutes([{ ...remoteCustomDomain, ...change }], [customDomain])
					.diff
			).not.toBeNull();
		}
	);

	it("compares matching explicit zones without a diff", ({ expect }) => {
		expect(
			compareRoutes(
				[remoteCustomDomain],
				[{ ...customDomain, zone_name: "example.com" }]
			).diff
		).toBeNull();
	});

	it("keeps a remote zone that is not a parent of the domain", ({ expect }) => {
		expect(
			compareRoutes(
				[{ ...remoteCustomDomain, zone_name: "ample.com" }],
				[customDomain]
			).diff
		).not.toBeNull();
	});

	it("does not hide changes to explicit zone IDs", ({ expect }) => {
		expect(
			compareRoutes(
				[{ ...remoteCustomDomain, zone_id: "remote-zone-id" }],
				[{ ...customDomain, zone_id: "local-zone-id" }]
			).diff
		).not.toBeNull();
	});

	it("does not normalize ordinary Worker routes", ({ expect }) => {
		const route = { pattern: "app.example.com/*", zone_name: "example.com" };
		expect(
			compareRoutes(
				[route],
				[{ pattern: route.pattern, zone_name: "example.org" }]
			).diff
		).not.toBeNull();
		expect(compareRoutes([route], [route]).diff).toBeNull();
	});

	it("keeps string routes unchanged", ({ expect }) => {
		expect(compareRoutes(["example.com/*"], ["example.com/*"]).diff).toBeNull();
	});

	it("keeps unmatched custom domains in the diff", ({ expect }) => {
		const result = compareRoutes([remoteCustomDomain], []);
		expect(result.diff).not.toBeNull();
		expect(result.nonDestructive).toBe(false);
	});

	it("does not mutate the supplied routes", ({ expect }) => {
		const remote = { ...remoteCustomDomain };
		const local = { ...customDomain };
		compareRoutes([remote], [local]);
		expect(remote).toEqual(remoteCustomDomain);
		expect(local).toEqual(customDomain);
	});

	it("compares empty route lists without a diff", ({ expect }) => {
		expect(compareRoutes([], []).diff).toBeNull();
	});

	it("preserves absent routes", ({ expect }) => {
		expect(getRemoteConfigDiff({}, {} as Config).diff).toBeNull();
	});
});

describe("binding fields omitted by the API", () => {
	it("treats an absent R2 jurisdiction as unchanged", ({ expect }) => {
		const remote = mapWorkerMetadataBindings([
			{
				type: "r2_bucket",
				name: "EXAMPLE_BUCKET",
				bucket_name: "example-bucket",
			},
		]);
		const local = {
			r2_buckets: [
				{ binding: "EXAMPLE_BUCKET", bucket_name: "example-bucket" },
			],
		} as Config;

		expect(getRemoteConfigDiff(remote, local)).toEqual({
			diff: null,
			nonDestructive: true,
		});
	});

	it("treats optional fields that are undefined locally as absent", ({
		expect,
	}) => {
		const remote = mapWorkerMetadataBindings([
			{ type: "service", name: "AUTH", service: "auth-worker" },
		]);
		const local = {
			services: [
				{ binding: "AUTH", service: "auth-worker", entrypoint: undefined },
			],
		} as Config;

		expect(getRemoteConfigDiff(remote, local).diff).toBeNull();
	});

	it("allows a field added to an existing binding in the local config", ({
		expect,
	}) => {
		const remote = mapWorkerMetadataBindings([
			{
				type: "r2_bucket",
				name: "EXAMPLE_BUCKET",
				bucket_name: "example-bucket",
			},
		]);
		const local = {
			r2_buckets: [
				{
					binding: "EXAMPLE_BUCKET",
					bucket_name: "example-bucket",
					jurisdiction: "eu",
				},
			],
		} as Config;

		const result = getRemoteConfigDiff(remote, local);
		expect(result.diff).toMatchObject({
			r2_buckets: [["~", { jurisdiction__added: "eu" }]],
		});
		expect(result.nonDestructive).toBe(true);
	});

	it("still reports a field removed from an existing binding", ({ expect }) => {
		const remote = mapWorkerMetadataBindings([
			{
				type: "r2_bucket",
				name: "EXAMPLE_BUCKET",
				bucket_name: "example-bucket",
				jurisdiction: "eu",
			},
		]);
		const local = {
			r2_buckets: [
				{ binding: "EXAMPLE_BUCKET", bucket_name: "example-bucket" },
			],
		} as Config;

		const result = getRemoteConfigDiff(remote, local);
		expect(result.diff).toMatchObject({
			r2_buckets: [["~", { jurisdiction__deleted: "eu" }]],
		});
		expect(result.nonDestructive).toBe(false);
	});
});

describe("D1 remote config diffs", () => {
	const database = { binding: "DB", database_id: "existing-db-id" };
	const remote = mapWorkerMetadataBindings([
		{ type: "d1", name: database.binding, id: database.database_id },
	]);

	it("ignores migration and preview settings and an ID-backed database name", ({
		expect,
	}) => {
		const local = {
			d1_databases: [
				{
					...database,
					database_name: "example-db",
					migrations_dir: "db/migrations",
					migrations_table: "schema_migrations",
					migrations_pattern: "db/migrations/*/migration.sql",
					preview_database_id: "preview-db-id",
					remote: true,
				},
			],
		} as Config;

		expect(getRemoteConfigDiff(remote, local)).toEqual({
			diff: null,
			nonDestructive: true,
		});
	});

	it("keeps the name when the local binding has no database ID", ({
		expect,
	}) => {
		const local = {
			d1_databases: [{ binding: "DB", database_name: "example-db" }],
		} as Config;

		const result = getRemoteConfigDiff(remote, local);
		expect(result.diff).toMatchObject({
			d1_databases: [
				[
					"~",
					{
						database_id__deleted: database.database_id,
						database_name__added: "example-db",
					},
				],
			],
		});
		expect(result.nonDestructive).toBe(false);
	});

	it("still flags a database ID change as destructive", ({ expect }) => {
		const local = {
			d1_databases: [{ ...database, database_id: "another-db-id" }],
		} as Config;

		const result = getRemoteConfigDiff(remote, local);
		expect(result.diff).toMatchObject({
			d1_databases: [
				[
					"~",
					{
						database_id: {
							__old: database.database_id,
							__new: "another-db-id",
						},
					},
				],
			],
		});
		expect(result.nonDestructive).toBe(false);
	});

	it("still flags removal of a remote binding as destructive", ({ expect }) => {
		const localDatabases: Config["d1_databases"] = [];
		const result = getRemoteConfigDiff(remote, {
			d1_databases: localDatabases,
		} as Config);
		expect(result.diff).toMatchObject({ d1_databases: [["-", database]] });
		expect(result.nonDestructive).toBe(false);
	});
});
