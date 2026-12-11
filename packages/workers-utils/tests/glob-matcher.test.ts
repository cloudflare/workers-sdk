import { describe, it } from "vitest";
import { globsToRegExps } from "../src/glob-matcher";

function matches(
	matcher: ReturnType<typeof globsToRegExps>,
	path: string
): boolean {
	return (
		!matcher.exclude.some((regExp) => regExp.test(path)) &&
		matcher.include.some((regExp) => regExp.test(path))
	);
}

describe("globsToRegExps", () => {
	it("anchors `**/*` globs without changing what they match", ({ expect }) => {
		// Anchoring avoids quadratic backtracking on paths that don't match
		// (https://github.com/cloudflare/workers-sdk/issues/16271)
		const matcher = globsToRegExps(["**/*.wasm", "**/*.wasm?module"], {
			endAnchor: true,
		});
		for (const regExp of matcher.include) {
			expect(regExp.source.startsWith("^")).toBe(true);
		}
		expect(matches(matcher, "foo.wasm")).toBe(true);
		expect(matches(matcher, "barfoo.wasm")).toBe(true);
		expect(matches(matcher, "/abs/path/to/foo.wasm")).toBe(true);
		expect(matches(matcher, "a/b/foo.wasm?module")).toBe(true);
		expect(matches(matcher, "foo.wasm.js")).toBe(false);
		expect(matches(matcher, "src/index.ts")).toBe(false);
	});

	it("leaves globs that start with a literal unanchored", ({ expect }) => {
		// These can match from the middle of a segment, so anchoring them would
		// change what they match
		const matcher = globsToRegExps(["**/foo.txt"], { endAnchor: true });
		expect(matcher.include[0].source.startsWith("^")).toBe(false);
		expect(matches(matcher, "foo.txt")).toBe(true);
		expect(matches(matcher, "a/foo.txt")).toBe(true);
		expect(matches(matcher, "barfoo.txt")).toBe(true);
	});

	it("anchors excludes the same way", ({ expect }) => {
		const matcher = globsToRegExps(["**/*.js", "!**/*.test.js"]);
		expect(matcher.exclude[0].source.startsWith("^")).toBe(true);
		expect(matches(matcher, "src/a.js")).toBe(true);
		expect(matches(matcher, "src/a.test.js")).toBe(false);
	});
});
