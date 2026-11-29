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

	it("runs the site's build before deploying its directory", ({ expect }) => {
		expect(getStaticDeployCommand("public", "hugo")).toBe(
			"hugo && cf deploy public"
		);
	});
});
