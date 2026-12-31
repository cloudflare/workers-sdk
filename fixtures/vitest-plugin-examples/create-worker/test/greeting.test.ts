// Pure functions are imported and called directly. They run in workerd, so
// Workers runtime APIs such as `crypto.subtle` behave as in production.
import { it } from "vitest";
import { formatGreeting, sha256 } from "../src/greeting";

it("formats a greeting", ({ expect }) => {
	expect(formatGreeting("Hello", "Ada")).toBe("Hello, Ada!");
	expect(formatGreeting("Hello", "Ada", "acme")).toBe(
		"Hello, Ada! (from acme)"
	);
});

it("hashes text with the Web Crypto API", async ({ expect }) => {
	expect(await sha256("hello")).toBe(
		"2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
	);
});
