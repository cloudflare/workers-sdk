import path from "node:path";
import { describe, it } from "vitest";
import { getScriptProjects } from "../check-types";

const dir = path.resolve("/repo/packages/example");

describe("getScriptProjects", () => {
	it("reads the projects of tsrs commands", ({ expect }) => {
		expect(
			getScriptProjects(
				dir,
				{
					"check:type":
						"tsrs && tsrs -p ./templates/tsconfig.json && tsrs --build && tsrs -b --noEmit tests",
				},
				"check:type"
			)
		).toEqual([
			path.join(dir, "tsconfig.json"),
			path.join(dir, "templates/tsconfig.json"),
			path.join(dir, "tsconfig.json"),
			path.join(dir, "tests/tsconfig.json"),
		]);
	});

	it("follows other scripts and skips typegen", ({ expect }) => {
		expect(
			getScriptProjects(
				dir,
				{
					"check:type": "pnpm run typegen && pnpm run check:type:tests",
					"check:type:tests": "tsrs -p ./tests/tsconfig.json",
					typegen: "cf workers types",
				},
				"check:type"
			)
		).toEqual([path.join(dir, "tests/tsconfig.json")]);
	});

	it("returns nothing for a missing script", ({ expect }) => {
		expect(getScriptProjects(dir, {}, "type:tests")).toEqual([]);
	});

	it("rejects commands it can't read", ({ expect }) => {
		expect(() =>
			getScriptProjects(
				dir,
				{ "check:type": "cf workers types && tsrs" },
				"check:type"
			)
		).toThrow(/can't tell which projects "cf workers types" type-checks/);
		expect(() =>
			getScriptProjects(dir, { "check:type": "tsrs --watch" }, "check:type")
		).toThrow(/unsupported tsrs option/);
	});
});
