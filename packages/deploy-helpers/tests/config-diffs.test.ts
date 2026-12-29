import { writeFileSync } from "node:fs";
import { mapWorkerMetadataBindings } from "@cloudflare/workers-utils";
import {
	defaultWranglerConfig,
	experimental_patchConfig,
} from "@cloudflare/workers-utils/config";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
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

describe("JSON string bindings", () => {
	runInTempDir();

	it("detects changes to the binding type even if the value is unchanged", ({
		expect,
	}) => {
		const observability = { enabled: false };
		const json = { vars: {}, json_vars: { EXAMPLE: "hello" }, observability };
		const text = { vars: { EXAMPLE: "hello" }, observability };
		const jsonConfig = { ...defaultWranglerConfig, ...json };
		const textConfig = { ...defaultWranglerConfig, ...text };
		expect(getRemoteConfigDiff(json, jsonConfig).diff).toBeNull();
		expect(getRemoteConfigDiff(json, textConfig).nonDestructive).toBe(false);
		expect(getRemoteConfigDiff(text, jsonConfig).nonDestructive).toBe(false);
	});

	it("treats a local-only binding with a diff suffix as an addition", ({
		expect,
	}) => {
		const remote = { vars: { MODE: "live" } };
		const result = getRemoteConfigDiff(remote, {
			...defaultWranglerConfig,
			vars: { ...remote.vars, MODE__deleted: "local" },
			observability: undefined,
		});
		expect(result.nonDestructive).toBe(true);
		expect(result.variablePatch).toBeUndefined();
	});

	const localOnlyVars = { REGION: "west", LIMITS: { sites: 3 } };
	it.for([
		{
			remote: { json_vars: { MODE: "live" } },
			local: { vars: localOnlyVars },
			expected: { vars: localOnlyVars, json_vars: { MODE: "live" } },
		},
		{
			remote: { json_vars: { MODE: "live" } },
			local: { vars: { ...localOnlyVars, MODE: { old: true } } },
			expected: { vars: localOnlyVars, json_vars: { MODE: "live" } },
		},
		{
			remote: { vars: { MODE: { live: true } } },
			local: {
				vars: localOnlyVars,
				json_vars: { MODE: "old", EXTRA: "east" },
			},
			expected: {
				vars: { ...localOnlyVars, MODE: { live: true } },
				json_vars: { EXTRA: "east" },
			},
		},
		{
			remote: { vars: { MODE: { live: true } }, json_vars: { NAME: "live" } },
			local: {
				vars: { ...localOnlyVars, MODE: { live: false, old: true } },
				json_vars: { NAME: "old" },
			},
			expected: {
				vars: { ...localOnlyVars, MODE: { live: true } },
				json_vars: { NAME: "live" },
			},
		},
		{
			remote: { vars: { MODE: { live: true } } },
			local: { vars: { MODE: { live: true, extra: true } } },
			expected: { vars: { MODE: { live: true } } },
			additive: true,
		},
		{
			remote: { vars: { REGIONS: ["east"] } },
			local: { vars: { REGIONS: ["east", "west"] } },
			expected: { vars: { REGIONS: ["east"] } },
			additive: true,
		},
		{
			remote: { vars: { REGIONS: ["east", "west"] } },
			local: { vars: { REGIONS: ["west"] } },
			expected: { vars: { REGIONS: ["east", "west"] } },
		},
		{
			remote: {
				vars: { MODE: localOnlyVars, MODE__deleted: "live", RENAMED: "live" },
				json_vars: { LABEL: "keep", LABEL__added: "live" },
			},
			local: {
				vars: {
					MODE: localOnlyVars,
					MODE__deleted: "test",
					RENAMED_LOCALLY: "live",
				},
				json_vars: { LABEL: "keep", LABEL__added: "test" },
			},
			expected: {
				vars: {
					MODE: localOnlyVars,
					MODE__deleted: "live",
					RENAMED: "live",
					RENAMED_LOCALLY: "live",
				},
				json_vars: { LABEL: "keep", LABEL__added: "live" },
			},
		},
	])(
		"restores remote variables without changing unrelated local variables (%#)",
		({ remote, local, expected, additive = false }, { expect }) => {
			const { diff, nonDestructive, variablePatch } = getRemoteConfigDiff(
				remote,
				{
					...defaultWranglerConfig,
					...local,
					observability: undefined,
				}
			);
			expect(nonDestructive).toBe(additive);
			writeFileSync("wrangler.jsonc", JSON.stringify(local));
			const restored = experimental_patchConfig(
				"wrangler.jsonc",
				getConfigPatch(diff, undefined, variablePatch),
				false,
				{ replaceVariableValues: true }
			);
			expect(JSON.parse(restored)).toEqual(expected);

			const topLevel = { vars: { GLOBAL: "keep" } };
			writeFileSync(
				"wrangler.jsonc",
				JSON.stringify({ ...topLevel, env: { staging: local } })
			);
			const restoredEnv = experimental_patchConfig(
				"wrangler.jsonc",
				getConfigPatch(diff, "staging", variablePatch),
				false,
				{ replaceVariableValues: true }
			);
			expect(JSON.parse(restoredEnv)).toEqual({
				...topLevel,
				env: { staging: expected },
			});
		}
	);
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
