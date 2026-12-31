import { describe, it } from "vitest";
import {
	getHostFromRoute,
	getHostFromUrl,
	getHostnameFromRoute,
	getWorkerRouteHostname,
	getWorkerZone,
} from "../src/route-utils";

describe("getWorkerZone", () => {
	it("uses the first domain before any fetch trigger", ({ expect }) => {
		expect(
			getWorkerZone({
				domains: [{ hostname: "app.example.com" }, "other.example.com"],
				triggers: [{ type: "fetch", pattern: "api.example.net/*" }],
			})
		).toBe("app.example.com");
	});

	it("uses the first fetch trigger's pattern", ({ expect }) => {
		expect(
			getWorkerZone({
				triggers: [
					{ type: "scheduled" },
					{ type: "fetch", pattern: "api.example.com/*", zone: "zone-id" },
					{ type: "fetch", pattern: "other.example.com/*" },
				],
			})
		).toBe("api.example.com");
	});

	it("uses a fetch trigger's zone when it is a zone name", ({ expect }) => {
		expect(
			getWorkerZone({
				triggers: [
					{ type: "fetch", pattern: "api.example.com/*", zone: "example.com" },
				],
			})
		).toBe("example.com");
	});

	it("returns undefined without a domain or fetch trigger", ({ expect }) => {
		expect(getWorkerZone({ triggers: [{ type: "queue" }] })).toBeUndefined();
	});
});

describe("getWorkerRouteHostname", () => {
	it("uses the first domain before any fetch trigger", ({ expect }) => {
		expect(
			getWorkerRouteHostname({
				domains: [{ hostname: "app.example.com" }],
				triggers: [{ type: "fetch", pattern: "api.example.net/*" }],
			})
		).toBe("app.example.com");
	});

	it("uses the fetch trigger's pattern rather than its zone", ({ expect }) => {
		expect(
			getWorkerRouteHostname({
				triggers: [
					{ type: "fetch", pattern: "api.example.com/*", zone: "example.com" },
				],
			})
		).toBe("api.example.com");
	});

	it("returns undefined without a domain or fetch trigger", ({ expect }) => {
		expect(
			getWorkerRouteHostname({ triggers: [{ type: "queue" }] })
		).toBeUndefined();
	});
});

describe("getHostnameFromRoute", () => {
	it("drops wildcards, paths and ports", ({ expect }) => {
		expect(getHostnameFromRoute("*.example.com:8080/images/*")).toBe(
			"example.com"
		);
		expect(
			getHostnameFromRoute({
				pattern: "app.example.com/*",
				zone_name: "example.com",
			})
		).toBe("app.example.com");
	});

	it("returns undefined for routes without a hostname", ({ expect }) => {
		expect(getHostnameFromRoute("*/*")).toBeUndefined();
	});
});

describe("getHostFromUrl", () => {
	it("returns the host of ordinary and wildcard-subdomain patterns", ({
		expect,
	}) => {
		expect(getHostFromUrl("https://www.example.com/*")).toBe("www.example.com");
		expect(getHostFromUrl("*.example.com/*")).toBe("example.com");
		expect(getHostFromUrl("HTTPS://www.example.com/*")).toBe("www.example.com");
		expect(getHostFromUrl("//www.example.com/*")).toBe("www.example.com");
	});

	for (const pattern of [
		"*/api/users",
		"http://*/api/users",
		"https://*/api/users",
		"HTTP://*/api/users",
		"HTTPS://*/api/users",
		"**/api/users",
		"*./api/users",
		"/api/users",
		"///api/users",
		"HTTP:///api/users",
	]) {
		it(`returns undefined for the hostless pattern ${pattern}`, ({
			expect,
		}) => {
			expect(getHostFromUrl(pattern)).toBeUndefined();
		});
	}

	it("falls back to the zone name for a hostless pattern", ({ expect }) => {
		expect(
			getHostFromRoute({
				pattern: "HTTP://*/api/users",
				zone_name: "example.com",
			})
		).toBe("example.com");
		expect(
			getHostFromRoute({ pattern: "**/api/users", zone_name: "example.com" })
		).toBe("example.com");
	});
});
