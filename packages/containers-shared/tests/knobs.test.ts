import { splitContainerImageRegistry } from "@cloudflare/workers-utils/compliance";
import { afterEach, describe, it, vi } from "vitest";
import {
	getCloudflareContainerRegistries,
	getCloudflareContainerRegistry,
	getCloudflareContainerRegistryConfigMode,
	getContainerImageRegistryConfigs,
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
		expect(getCloudflareContainerRegistry({ jurisdiction: "fedramp" })).toBe(
			"registry.example.com"
		);
	});

	it("should return the FedRAMP Moderate registry for fedramp images", ({
		expect,
	}) => {
		expect(getCloudflareContainerRegistry({ jurisdiction: "fedramp" })).toBe(
			"frm.registry.cloudflare.com"
		);
		expect(
			getCloudflareContainerRegistry({
				compliance_region: "public",
				jurisdiction: "fedramp",
			})
		).toBe("frm.registry.cloudflare.com");
	});

	it.for([
		{ jurisdiction: "eu", registry: "eu.registry.cloudflare.com" },
		{ jurisdiction: "us", registry: "us.registry.cloudflare.com" },
	])(
		"should return the $registry registry for $jurisdiction images",
		({ jurisdiction, registry }, { expect }) => {
			expect(getCloudflareContainerRegistry({ jurisdiction })).toBe(registry);
		}
	);

	it.for(["eu", "fedramp", "us"])(
		"should return the staging registry for %s images",
		(jurisdiction, { expect }) => {
			vi.stubEnv("WRANGLER_API_ENVIRONMENT", "staging");
			expect(getCloudflareContainerRegistry({ jurisdiction })).toBe(
				"staging.registry.cloudflare.com"
			);
		}
	);

	it("should return the retail registry for retail images", ({ expect }) => {
		expect(getCloudflareContainerRegistry({ jurisdiction: "retail" })).toBe(
			"registry.cloudflare.com"
		);
		vi.stubEnv("WRANGLER_API_ENVIRONMENT", "staging");
		expect(getCloudflareContainerRegistry({ jurisdiction: "retail" })).toBe(
			"staging.registry.cloudflare.com"
		);
	});

	it("should ignore unknown jurisdictions", ({ expect }) => {
		expect(getCloudflareContainerRegistry({ jurisdiction: "toString" })).toBe(
			"registry.cloudflare.com"
		);
	});

	it.for(["eu", "fedramp", "us"])(
		"should keep the FedRAMP High registry for %s images",
		(jurisdiction, { expect }) => {
			expect(
				getCloudflareContainerRegistry({
					compliance_region: "fedramp_high",
					jurisdiction,
				})
			).toBe("registry.fed.cloudflare.com");
		}
	);
});

describe("getContainerImageRegistryConfigs", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("should select one registry per jurisdiction", ({ expect }) => {
		expect(
			getContainerImageRegistryConfigs({ compliance_region: "public" }, [
				"fedramp",
			])
		).toEqual([{ compliance_region: "public", jurisdiction: "fedramp" }]);
	});

	it("should select one registry per distinct registry", ({ expect }) => {
		expect(
			getContainerImageRegistryConfigs({ compliance_region: "public" }, [
				"retail",
				"fedramp",
			])
		).toEqual([
			{ compliance_region: "public", jurisdiction: "retail" },
			{ compliance_region: "public", jurisdiction: "fedramp" },
		]);
	});

	it("should select the single staging registry", ({ expect }) => {
		vi.stubEnv("WRANGLER_API_ENVIRONMENT", "staging");
		expect(
			getContainerImageRegistryConfigs({ compliance_region: "public" }, [
				"eu",
				"retail",
			])
		).toEqual([{ compliance_region: "public", jurisdiction: "eu" }]);
	});

	it("should drop jurisdictions that share a registry", ({ expect }) => {
		vi.stubEnv("CLOUDFLARE_CONTAINER_REGISTRY", "registry.example.com");
		expect(
			getContainerImageRegistryConfigs({}, ["eu", "us", "retail"])
		).toEqual([{ compliance_region: undefined, jurisdiction: "eu" }]);
	});

	it.for([undefined, []])(
		"should select the default registry without jurisdictions: %j",
		(jurisdictions, { expect }) => {
			expect(getContainerImageRegistryConfigs({}, jurisdictions)).toEqual([
				{ compliance_region: undefined },
			]);
		}
	);
});

describe("splitContainerImageRegistry", () => {
	it.for([
		{
			image: "registry.cloudflare.com/acct/app@sha256:abc",
			expected: {
				registry: "registry.cloudflare.com",
				path: "acct/app@sha256:abc",
			},
		},
		{
			image: "localhost:5000/app:latest",
			expected: { registry: "localhost:5000", path: "app:latest" },
		},
		{
			image: "localhost/app:latest",
			expected: { registry: "localhost", path: "app:latest" },
		},
		{ image: "acct/app@sha256:abc", expected: { path: "acct/app@sha256:abc" } },
		{ image: "app:latest", expected: { path: "app:latest" } },
	])("should split $image", ({ image, expected }, { expect }) => {
		expect(splitContainerImageRegistry(image)).toEqual(expected);
	});
});

describe("getCloudflareContainerRegistries", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("should list the default and jurisdiction registries", ({ expect }) => {
		expect(getCloudflareContainerRegistries()).toEqual([
			"registry.cloudflare.com",
			"eu.registry.cloudflare.com",
			"frm.registry.cloudflare.com",
			"us.registry.cloudflare.com",
		]);
	});

	it("should list only the staging registry", ({ expect }) => {
		vi.stubEnv("WRANGLER_API_ENVIRONMENT", "staging");
		expect(getCloudflareContainerRegistries()).toEqual([
			"staging.registry.cloudflare.com",
		]);
	});

	it("should list only the FedRAMP High registry", ({ expect }) => {
		expect(
			getCloudflareContainerRegistries({ compliance_region: "fedramp_high" })
		).toEqual(["registry.fed.cloudflare.com"]);
	});

	it("should list an explicit registry override once", ({ expect }) => {
		vi.stubEnv("CLOUDFLARE_CONTAINER_REGISTRY", "registry.example.com");
		expect(getCloudflareContainerRegistries()).toEqual([
			"registry.example.com",
		]);

		vi.stubEnv("WRANGLER_API_ENVIRONMENT", "staging");
		vi.stubEnv("CLOUDFLARE_CONTAINER_REGISTRY", "registry.cloudflare.com");
		expect(getCloudflareContainerRegistries()).toEqual([
			"registry.cloudflare.com",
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

	it("does not recognize jurisdictional registries in staging, FedRAMP High, or with an override", ({
		expect,
	}) => {
		expect(
			isCloudflareContainerRegistry("us.registry.cloudflare.com", {
				compliance_region: "fedramp_high",
			})
		).toBe(false);
		expect(
			isCloudflareContainerRegistry("frm.registry.cloudflare.com", {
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

		vi.stubEnv("CLOUDFLARE_CONTAINER_REGISTRY", "registry.cloudflare.com");
		expect(isCloudflareContainerRegistry("registry.cloudflare.com")).toBe(true);
		expect(isCloudflareContainerRegistry("eu.registry.cloudflare.com")).toBe(
			false
		);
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
		expect(
			getCloudflareContainerRegistryConfigMode("us.registry.cloudflare.com", {
				compliance_region: "public",
				jurisdiction: "us",
			} as Parameters<typeof getCloudflareContainerRegistry>[0])
		).toBe("configurable");
		expect(getCloudflareContainerRegistryConfigMode("docker.io")).toBe(
			undefined
		);
	});

	it("only classifies the active default registry outside public production or with an override", ({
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

		vi.stubEnv("CLOUDFLARE_CONTAINER_REGISTRY", "registry.cloudflare.com");
		expect(
			getCloudflareContainerRegistryConfigMode("registry.cloudflare.com")
		).toBe("default");
		expect(
			getCloudflareContainerRegistryConfigMode("eu.registry.cloudflare.com")
		).toBe(undefined);
	});
});
