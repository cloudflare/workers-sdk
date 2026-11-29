import { describe, it } from "vitest";
import { getStaticDeployCommand } from "../../src/frameworks/static";

describe("getStaticDeployCommand()", () => {
	it.for([
		["public", "cf deploy public"],
		[".", "cf deploy ."],
		["docs/my site", 'cf deploy "docs/my site"'],
		["brand's-site", `cf deploy "brand's-site"`],
	])(
		"writes %s so that sh and Windows cmd read it the same",
		([directory, command], { expect }) => {
			expect(getStaticDeployCommand(directory)).toBe(command);
		}
	);

	it("refuses a directory name that a shell would change inside double quotes", ({
		expect,
	}) => {
		expect(() => getStaticDeployCommand("$(id)")).toThrow(
			"cf can't put the directory $(id) in the deploy script"
		);
	});
});
