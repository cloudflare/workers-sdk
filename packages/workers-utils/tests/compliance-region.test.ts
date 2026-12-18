import { beforeEach, describe, it, vi } from "vitest";
import { resolveCfComplianceRegion } from "../src/compliance";
import {
	getCloudflareApiBaseUrl,
	getCloudflareComplianceRegion,
} from "../src/environment-variables/misc-variables";

describe("getCloudflareComplianceRegion", () => {
	beforeEach(() => {
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", undefined);
		vi.stubEnv("CLOUDFLARE_API_BASE_URL", undefined);
		vi.stubEnv("CF_API_BASE_URL", undefined);
		vi.stubEnv("WRANGLER_API_ENVIRONMENT", undefined);
	});

	it("defaults to public", ({ expect }) => {
		expect(getCloudflareComplianceRegion({})).toBe("public");
		expect(getCloudflareApiBaseUrl({})).toBe(
			"https://api.cloudflare.com/client/v4"
		);
	});

	it.for(["fedramp_high", "fedramp-high"])(
		"reads CLOUDFLARE_COMPLIANCE_REGION=%s as fedramp_high",
		(region, { expect }) => {
			vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", region);

			expect(getCloudflareComplianceRegion({})).toBe("fedramp_high");
			expect(getCloudflareApiBaseUrl({})).toBe(
				"https://api.fed.cloudflare.com/client/v4"
			);
		}
	);

	it("accepts fedramp-high when the config sets fedramp_high", ({ expect }) => {
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", "fedramp-high");

		expect(
			getCloudflareComplianceRegion({ compliance_region: "fedramp_high" })
		).toBe("fedramp_high");
	});

	it("rejects fedramp-high when the config sets public", ({ expect }) => {
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", "fedramp-high");

		expect(() =>
			getCloudflareComplianceRegion({ compliance_region: "public" })
		).toThrow(
			"`CLOUDFLARE_COMPLIANCE_REGION` environment variable: `fedramp-high`"
		);
	});

	it("rejects an unknown region", ({ expect }) => {
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", "fedramp");

		expect(() => getCloudflareComplianceRegion({})).toThrow(
			'Expected "fedramp" to be one of ["public","fedramp_high","fedramp-high"]'
		);
	});
});

describe("resolveCfComplianceRegion", () => {
	beforeEach(() => {
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", undefined);
	});

	it.for([
		[undefined, "public"],
		["public", "public"],
		["fedramp-high", "fedramp_high"],
	] as const)(
		"resolves a configured region of %s to %s",
		([configuredRegion, expected], { expect }) => {
			expect(resolveCfComplianceRegion(configuredRegion)).toBe(expected);
		}
	);

	it.for([
		["fedramp-high", "public", "fedramp_high"],
		["fedramp_high", "public", "fedramp_high"],
		["public", "fedramp-high", "public"],
	] as const)(
		"lets CLOUDFLARE_COMPLIANCE_REGION=%s take precedence over a configured region of %s",
		([region, configuredRegion, expected], { expect }) => {
			vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", region);

			const complianceRegion = resolveCfComplianceRegion(configuredRegion);

			expect(complianceRegion).toBe(expected);
			// The API helpers take the result as the configured region
			expect(
				getCloudflareComplianceRegion({ compliance_region: complianceRegion })
			).toBe(expected);
		}
	);

	it("rejects an invalid CLOUDFLARE_COMPLIANCE_REGION", ({ expect }) => {
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", "fedramp");

		expect(() => resolveCfComplianceRegion("public")).toThrow(
			'Expected "fedramp" to be one of ["public","fedramp_high","fedramp-high"]'
		);
	});
});
