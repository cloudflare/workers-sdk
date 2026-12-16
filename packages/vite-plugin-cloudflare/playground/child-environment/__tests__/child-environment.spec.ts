import { test } from "vitest";
import {
	getJsonResponse,
	getTextResponse,
	isBuild,
} from "../../__test-utils__";

test("can import module from child environment", async ({ expect }) => {
	const response = await getTextResponse();
	expect(response).toBe("Hello from the child environment");
});

test("can import additional module from child environment", async ({
	expect,
}) => {
	const response = await getTextResponse("/additional-module");
	expect(response).toBe("Hello from a child environment additional module\n");
});

test("applies browser mappings only to opted-in dependency entries", async ({
	expect,
}) => {
	const parent = await getJsonResponse("/parent-dependencies");
	const child = await getJsonResponse("/child-dependencies");

	expect(parent).toEqual({
		mainEntry: "main",
		// Both optimizers use main for require("./adapter"). Production may use
		// exports instead, but opting in must never change this unmapped import.
		adapter: isBuild ? expect.stringMatching(/^(legacy|exports)$/) : "legacy",
		moduleEntry: "module",
		checkType: "symbol",
		runtime: "node",
	});
	// Both Workers select the browser condition, but only the child maps
	// the ".." directory entry and extensionless "./runtime" import (#14600).
	expect(child).toEqual({
		...parent,
		moduleEntry: "browser-module",
		runtime: "browser",
	});
});

test.runIf(isBuild)(
	"serves an asset imported only by the child environment",
	async ({ expect }) => {
		const assetUrl = await getTextResponse("/imported-asset");
		expect(await getTextResponse(assetUrl)).toBe(
			"Asset imported by the entry Worker's child environment\n"
		);
	}
);
