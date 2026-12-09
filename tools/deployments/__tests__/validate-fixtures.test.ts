import { describe, it } from "vitest";
import { checkVitestPluginExamplesListed } from "../validate-fixtures";

describe("checkVitestPluginExamplesListed()", () => {
	it("should accept examples listed in the root tsconfig.json", ({
		expect,
	}) => {
		expect(
			checkVitestPluginExamplesListed(
				["fixtures/vitest-plugin-examples/d1/tsconfig.json"],
				{
					references: [
						{ path: "./fixtures/vitest-plugin-examples/d1/tsconfig.json" },
					],
				}
			)
		).toEqual([]);
	});

	it("should report examples missing from the root tsconfig.json", ({
		expect,
	}) => {
		expect(
			checkVitestPluginExamplesListed(
				[
					"fixtures/vitest-plugin-examples/d1/tsconfig.json",
					"fixtures/vitest-plugin-examples/new-example/tsconfig.json",
				],
				{
					references: [
						{ path: "./fixtures/vitest-plugin-examples/d1/tsconfig.json" },
					],
				}
			)
		).toEqual([
			'"fixtures/vitest-plugin-examples/new-example/tsconfig.json" is not type-checked. Add it to the `references` in the root tsconfig.json',
		]);
	});
});
