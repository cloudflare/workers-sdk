import { beforeEach, describe, it, vi } from "vitest";
import { getComplianceRegionFallback } from "../src/compliance";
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

describe("getComplianceRegionFallback", () => {
	beforeEach(() => {
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", undefined);
	});

	it.for([
		[undefined, undefined],
		["public", "public"],
		["fedramp-high", "fedramp_high"],
	] as const)(
		"returns a configured region of %s as %s",
		([configuredRegion, expected], { expect }) => {
			expect(getComplianceRegionFallback(configuredRegion)).toBe(expected);
		}
	);

	it.for([
		["fedramp-high", "public"],
		["public", "fedramp-high"],
	] as const)(
		"lets CLOUDFLARE_COMPLIANCE_REGION=%s take precedence over a configured region of %s",
		([region, configuredRegion], { expect }) => {
			vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", region);

			const complianceRegion = getComplianceRegionFallback(configuredRegion);

			expect(complianceRegion).toBeUndefined();
			expect(
				getCloudflareComplianceRegion({ compliance_region: complianceRegion })
			).toBe(region === "public" ? "public" : "fedramp_high");
		}
	);

	it("leaves an unknown region for the API helpers to reject", ({ expect }) => {
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", "fedramp");

		const complianceRegion = getComplianceRegionFallback("public");

		expect(complianceRegion).toBeUndefined();
		expect(() =>
			getCloudflareComplianceRegion({ compliance_region: complianceRegion })
		).toThrow(
			'Expected "fedramp" to be one of ["public","fedramp_high","fedramp-high"]'
		);
	});
});
