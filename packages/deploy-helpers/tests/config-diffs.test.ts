import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mapWorkerMetadataBindings } from "@cloudflare/workers-utils";
import { experimental_patchConfig } from "@cloudflare/workers-utils/config";
import { describe, it } from "vitest";
import {
	getConfigPatch,
	getRemoteConfigDiff,
} from "../src/deploy/helpers/config-diffs";
import type { Config, Route } from "@cloudflare/workers-utils/config";

function compareRoutes(remoteRoutes: Route[], localRoutes: Route[]) {
	return getRemoteConfigDiff({ routes: remoteRoutes }, {
		routes: localRoutes,
	} as Config);
}

const customDomain = { pattern: "app.example.com", custom_domain: true };
const workerRoute = { pattern: "example.com/*", zone_name: "example.com" };
const remoteCustomDomain = {
	...customDomain,
	zone_name: "example.com",
	enabled: true,
	previews_enabled: false,
};

describe("custom-domain remote config diffs", () => {
	it("ignores reordering routes and custom domains after normalization", ({
		expect,
	}) => {
		const remoteRoutes = [workerRoute, remoteCustomDomain];
		const localRoutes = [customDomain, workerRoute];
		expect(compareRoutes(remoteRoutes, localRoutes)).toEqual({
			diff: null,
			nonDestructive: true,
		});
		expect(remoteRoutes).toEqual([workerRoute, remoteCustomDomain]);
		expect(localRoutes).toEqual([customDomain, workerRoute]);
	});

	it("still detects a route change alongside reordering", ({ expect }) => {
		const result = compareRoutes(
			[workerRoute, remoteCustomDomain],
			[customDomain, { ...workerRoute, pattern: "example.com/api/*" }]
		);
		expect(result.diff?.toString()).toContain("example.com/api/*");
		expect(result.nonDestructive).toBe(false);
	});

	it("restores a changed route without overwriting the unchanged one", ({
		expect,
		onTestFinished,
	}) => {
		const unchangedRoute = { ...workerRoute, pattern: "example.com/other/*" };
		const localRoutes = [
			{ ...workerRoute, pattern: "example.com/new/*" },
			unchangedRoute,
		];
		const remoteRoutes = [workerRoute, unchangedRoute];
		const directory = mkdtempSync(join(tmpdir(), "restore-worker-routes-"));
		onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
		const configPath = join(directory, "wrangler.jsonc");
		writeFileSync(configPath, JSON.stringify({ routes: localRoutes }));

		const { diff } = compareRoutes(remoteRoutes, localRoutes);
		const patchedConfig = experimental_patchConfig(
			configPath,
			getConfigPatch(diff),
			false
		);

		expect(JSON.parse(patchedConfig)).toEqual({ routes: remoteRoutes });
	});

	it("does not hide repeated routes in the remote config", ({ expect }) => {
		const result = compareRoutes(
			[workerRoute, remoteCustomDomain, workerRoute],
			[customDomain, workerRoute]
		);
		expect(result.diff).not.toBeNull();
		expect(result.nonDestructive).toBe(false);
	});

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

	it("still reports a changed R2 jurisdiction", ({ expect }) => {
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
		expect(result.diff).not.toBeNull();
		expect(result.nonDestructive).toBe(false);
	});
});

describe("local-only `remote` flag", () => {
	it.for([
		{
			field: "oidc_tokens",
			metadata: {
				type: "oidc_token",
				name: "OIDC",
				audience: "https://example.com",
			},
			local: { binding: "OIDC", audience: "https://example.com" },
		},
		{
			field: "federated_credentials",
			metadata: {
				type: "federated_credential",
				name: "AWS",
				provider: "aws",
				role_arn: "arn:aws:iam::123456789012:role/example",
				region: "us-east-1",
			},
			local: {
				binding: "AWS",
				provider: "aws",
				role_arn: "arn:aws:iam::123456789012:role/example",
				region: "us-east-1",
			},
		},
	] as const)(
		"ignores `remote: true` on $field",
		({ field, metadata, local }, { expect }) => {
			const remote = mapWorkerMetadataBindings([metadata]);

			expect(
				getRemoteConfigDiff(remote, {
					[field]: [{ ...local, remote: true }],
				} as unknown as Config)
			).toEqual({ diff: null, nonDestructive: true });
		}
	);
});
