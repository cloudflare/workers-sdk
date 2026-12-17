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

const workerRoute = { pattern: "example.com/*", zone_name: "example.com" };
const otherRoute = { pattern: "other.example.com/*", zone_name: "example.com" };
const domainRoute = {
	pattern: "worker.example.com",
	custom_domain: true,
	enabled: true,
	previews_enabled: false,
};

describe("route order in remote config diffs", () => {
	it("compares a changed route with the local route in its place", ({
		expect,
	}) => {
		const { diff } = compareRoutes(
			[{ ...domainRoute, enabled: false }, workerRoute],
			[domainRoute, workerRoute]
		);
		expect(getConfigPatch(diff)).toEqual({
			routes: [{ enabled: false }, {}],
		});
	});

	it("compares a changed route with the local route in its place when another route is removed", ({
		expect,
	}) => {
		const secondDomainRoute = {
			...domainRoute,
			pattern: "second.example.com",
		};
		const { diff } = compareRoutes(
			[
				otherRoute,
				workerRoute,
				{ ...domainRoute, enabled: false },
				secondDomainRoute,
			],
			[workerRoute, domainRoute, secondDomainRoute]
		);
		expect(getConfigPatch(diff)).toEqual({
			routes: [{}, { enabled: false }, {}, otherRoute],
		});
	});

	it("compares a changed route with its local route when other routes are reordered", ({
		expect,
	}) => {
		const domain = (pattern: string, enabled = true) => ({
			...domainRoute,
			pattern,
			enabled,
		});
		const { diff } = compareRoutes(
			[
				domain("a.example.com"),
				domain("b.example.com"),
				domain("c.example.com"),
			],
			[
				domain("b.example.com"),
				domain("c.example.com", false),
				domain("a.example.com"),
			]
		);
		expect(getConfigPatch(diff)).toEqual({
			routes: [{}, { enabled: true }, domain("a.example.com")],
		});
	});

	it("still reports a changed route when routes are also reordered", ({
		expect,
	}) => {
		const result = compareRoutes(
			[workerRoute, otherRoute, { ...domainRoute, enabled: false }],
			[domainRoute, otherRoute, workerRoute]
		);
		expect(result.diff).not.toBeNull();
		expect(result.nonDestructive).toBe(false);
	});

	it("reports a route that is duplicated locally", ({ expect }) => {
		const result = compareRoutes(
			["a.example.com/*"],
			["a.example.com/*", "a.example.com/*"]
		);
		expect(result.diff).not.toBeNull();
		expect(result.nonDestructive).toBe(true);
	});

	it("reports a route that is duplicated remotely", ({ expect }) => {
		const result = compareRoutes(
			["a.example.com/*", "a.example.com/*"],
			["a.example.com/*"]
		);
		expect(result.diff).not.toBeNull();
		expect(result.nonDestructive).toBe(false);
	});

	it("treats reordered duplicate routes as unchanged", ({ expect }) => {
		expect(
			compareRoutes(
				["b.example.com/*", "a.example.com/*", "a.example.com/*"],
				["a.example.com/*", "b.example.com/*", "a.example.com/*"]
			).diff
		).toBeNull();
	});
});
