import { it } from "vitest";

it("replaces defines from vitest.config.mts", async ({ expect }) => {
	expect(CONFIG_DEFINED_THING).toBe("thing");
	expect(CONFIG_NESTED.DEFINED.THING).toStrictEqual([1, 2, 3]);
	// Note that, unlike ESBuild, Oxc does not share object references when using `define` (https://oxc.rs/docs/guide/usage/transformer/global-variable-replacement#define)
});
