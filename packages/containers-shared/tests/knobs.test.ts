import { afterEach, describe, it, vi } from "vitest";
import {
	getCloudflareContainerRegistries,
	getCloudflareContainerRegistry,
	getCloudflareContainerRegistryConfigMode,
	isCloudflareContainerRegistry,
} from "./../src/knobs";

describe("getCloudflareContainerRegistry", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("should return the managed registry", ({ expect }) => {
		expect(getCloudflareContainerRegistry()).toBe("registry.cloudflare.com");
		vi.stubEnv("WRANGLER_API_ENVIRONMENT", "production");
		expect(getCloudflareContainerRegistry()).toBe("registry.cloudflare.com");
	});

	it("should return the staging registry", ({ expect }) => {
		vi.stubEnv("WRANGLER_API_ENVIRONMENT", "staging");
		expect(getCloudflareContainerRegistry()).toBe(
			"staging.registry.cloudflare.com"
		);
	});

	it("should return the FedRAMP High registry from the environment", ({
		expect,
	}) => {
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", "fedramp_high");
		expect(getCloudflareContainerRegistry()).toBe(
			"registry.fed.cloudflare.com"
		);
	});

	it("should return the FedRAMP High registry from Wrangler config", ({
		expect,
	}) => {
		expect(
			getCloudflareContainerRegistry({ compliance_region: "fedramp_high" })
		).toBe("registry.fed.cloudflare.com");
	});

	it("should return the staging FedRAMP High registry", ({ expect }) => {
		vi.stubEnv("WRANGLER_API_ENVIRONMENT", "staging");
		expect(
			getCloudflareContainerRegistry({ compliance_region: "fedramp_high" })
		).toBe("staging.registry.fed.cloudflare.com");
	});

	it("should allow an explicit registry override", ({ expect }) => {
		vi.stubEnv("CLOUDFLARE_CONTAINER_REGISTRY", "registry.example.com");
		vi.stubEnv("WRANGLER_API_ENVIRONMENT", "staging");
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", "fedramp_high");
		expect(
			getCloudflareContainerRegistry({ compliance_region: "public" })
		).toBe("registry.example.com");
	});
});

describe("getCloudflareContainerRegistries", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("returns the default and jurisdictional registries for public production", ({
		expect,
	}) => {
		expect(getCloudflareContainerRegistries()).toEqual([
			"registry.cloudflare.com",
			"us.registry.cloudflare.com",
			"eu.registry.cloudflare.com",
			"frm.registry.cloudflare.com",
		]);
	});

	it("returns only the environment registry for staging, FedRAMP High, and overrides", ({
		expect,
	}) => {
		vi.stubEnv("WRANGLER_API_ENVIRONMENT", "staging");
		expect(getCloudflareContainerRegistries()).toEqual([
			"staging.registry.cloudflare.com",
		]);

		vi.unstubAllEnvs();
		expect(
			getCloudflareContainerRegistries({ compliance_region: "fedramp_high" })
		).toEqual(["registry.fed.cloudflare.com"]);

		vi.stubEnv("CLOUDFLARE_CONTAINER_REGISTRY", "registry.example.com");
		expect(getCloudflareContainerRegistries()).toEqual([
			"registry.example.com",
		]);
	});
});

describe("isCloudflareContainerRegistry", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("recognizes default and jurisdictional registries case-insensitively in public production", ({
		expect,
	}) => {
		for (const domain of [
			"registry.cloudflare.com",
			"us.registry.cloudflare.com",
			"eu.registry.cloudflare.com",
			"frm.registry.cloudflare.com",
			"US.REGISTRY.CLOUDFLARE.COM",
		]) {
			expect(isCloudflareContainerRegistry(domain)).toBe(true);
		}
		expect(isCloudflareContainerRegistry("docker.io")).toBe(false);
		expect(
			isCloudflareContainerRegistry("us.registry.cloudflare.com.evil.com")
		).toBe(false);
	});

	it("does not recognize jurisdictional registries in staging or FedRAMP High", ({
		expect,
	}) => {
		expect(
			isCloudflareContainerRegistry("us.registry.cloudflare.com", {
				compliance_region: "fedramp_high",
			})
		).toBe(false);

		vi.stubEnv("WRANGLER_API_ENVIRONMENT", "staging");
		expect(isCloudflareContainerRegistry("eu.registry.cloudflare.com")).toBe(
			false
		);
		expect(isCloudflareContainerRegistry("frm.registry.cloudflare.com")).toBe(
			false
		);
		expect(
			isCloudflareContainerRegistry("staging.registry.cloudflare.com")
		).toBe(true);
	});
});

describe("getCloudflareContainerRegistryConfigMode", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("classifies public production managed registries", ({ expect }) => {
		expect(
			getCloudflareContainerRegistryConfigMode("registry.cloudflare.com")
		).toBe("default");
		expect(
			getCloudflareContainerRegistryConfigMode("us.registry.cloudflare.com")
		).toBe("configurable");
		expect(
			getCloudflareContainerRegistryConfigMode("EU.REGISTRY.CLOUDFLARE.COM")
		).toBe("configurable");
		expect(
			getCloudflareContainerRegistryConfigMode("frm.registry.cloudflare.com")
		).toBe("non-configurable");
		expect(getCloudflareContainerRegistryConfigMode("docker.io")).toBe(
			undefined
		);
	});

	it("only classifies the active default registry outside public production", ({
		expect,
	}) => {
		expect(
			getCloudflareContainerRegistryConfigMode("registry.fed.cloudflare.com", {
				compliance_region: "fedramp_high",
			})
		).toBe("default");
		expect(
			getCloudflareContainerRegistryConfigMode("us.registry.cloudflare.com", {
				compliance_region: "fedramp_high",
			})
		).toBe(undefined);

		vi.stubEnv("WRANGLER_API_ENVIRONMENT", "staging");
		expect(
			getCloudflareContainerRegistryConfigMode(
				"staging.registry.cloudflare.com"
			)
		).toBe("default");
		expect(
			getCloudflareContainerRegistryConfigMode("frm.registry.cloudflare.com")
		).toBe(undefined);
	});
});
