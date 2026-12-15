import path from "node:path";
import { pathToFileURL } from "node:url";
import { globsToRegExps, testRegExps } from "miniflare";
import { test } from "vitest";

test("globsToRegExps/testRegExps: matches glob patterns", ({ expect }) => {
	const globs = ["**/*.txt", "src/**/*.js", "!src/bad.js", "thing/*/*.jpg"];
	const matcherRegExps = globsToRegExps(globs);

	// Check `*.txt`
	expect(testRegExps(matcherRegExps, "test.txt")).toBe(true);
	expect(testRegExps(matcherRegExps, "dist/test.txt")).toBe(true);

	// Check `src/**/*.js`
	expect(testRegExps(matcherRegExps, "src/index.js")).toBe(true);
	expect(testRegExps(matcherRegExps, "src/lib/add.js")).toBe(true);
	expect(testRegExps(matcherRegExps, "src/image.jpg")).toBe(false);

	// Check `!src/bad.js`
	expect(testRegExps(matcherRegExps, "src/bad.js")).toBe(false);

	// Check `thing/*/*.txt`
	expect(testRegExps(matcherRegExps, "thing/thing2/thing3.jpg")).toBe(true);
	expect(testRegExps(matcherRegExps, "thing/thing2.jpg")).toBe(false);

	// Check absolute paths (`ModuleLinker` will `path.resolve` to absolute paths)
	// (see https://github.com/cloudflare/miniflare/issues/244)
	expect(testRegExps(matcherRegExps, "/one/two/three.txt")).toBe(true);
	expect(
		testRegExps(
			matcherRegExps,
			pathToFileURL(path.join(process.cwd(), "src/index.js")).href
		)
	).toBe(true);
});

test("globsToRegExps/testRegExps: endAnchor prevents matching double-extension paths", ({
	expect,
}) => {
	// Regression test for https://github.com/cloudflare/workers-sdk/issues/8280
	// With endAnchor, a pattern like **/*.wasm must NOT match foo.wasm.js — the
	// extension must be anchored to the end of the path.
	const wasmMatcher = globsToRegExps(["**/*.wasm"], { endAnchor: true });

	expect(testRegExps(wasmMatcher, "foo.wasm")).toBe(true);
	expect(testRegExps(wasmMatcher, "path/to/foo.wasm")).toBe(true);
	expect(testRegExps(wasmMatcher, "/absolute/path/to/foo.wasm")).toBe(true);

	// Must NOT match double-extension variants
	expect(testRegExps(wasmMatcher, "foo.wasm.js")).toBe(false);
	expect(testRegExps(wasmMatcher, "src/main.wasm.test.js")).toBe(false);
	expect(testRegExps(wasmMatcher, "foo.wasm.map")).toBe(false);
});

test("globsToRegExps/testRegExps: without endAnchor, matches substring patterns", ({
	expect,
}) => {
	// KV Sites relies on patterns like "b" matching any path containing "b"
	const matcher = globsToRegExps(["b"]);
	expect(testRegExps(matcher, "b/b.txt")).toBe(true);
	expect(testRegExps(matcher, "a.txt")).toBe(false);
});

test("globsToRegExps/testRegExps: anchoring `**/*` globs doesn't change what they match", ({
	expect,
}) => {
	// `**/*.ext` globs are anchored at the start, which avoids quadratic
	// backtracking on paths that don't match (https://github.com/cloudflare/workers-sdk/issues/16271)
	const anchored = globsToRegExps(["**/*.wasm", "**/*.wasm?module"], {
		endAnchor: true,
	});
	for (const regExp of anchored.include) {
		expect(regExp.source.startsWith("^")).toBe(true);
	}
	expect(testRegExps(anchored, "foo.wasm")).toBe(true);
	expect(testRegExps(anchored, "barfoo.wasm")).toBe(true);
	expect(testRegExps(anchored, "/abs/path/to/foo.wasm")).toBe(true);
	expect(testRegExps(anchored, "a/b/foo.wasm?module")).toBe(true);
	expect(testRegExps(anchored, "foo.wasm.js")).toBe(false);
	expect(testRegExps(anchored, "src/index.ts")).toBe(false);

	// Globs that start with a literal can match from the middle of a segment, so
	// they're left unanchored to keep matching what they always matched
	const literal = globsToRegExps(["**/foo.txt"], { endAnchor: true });
	expect(literal.include[0].source.startsWith("^")).toBe(false);
	expect(testRegExps(literal, "foo.txt")).toBe(true);
	expect(testRegExps(literal, "a/foo.txt")).toBe(true);
	expect(testRegExps(literal, "barfoo.txt")).toBe(true);

	// Excludes are anchored the same way
	const withExclude = globsToRegExps(["**/*.js", "!**/*.test.js"]);
	expect(withExclude.exclude[0].source.startsWith("^")).toBe(true);
	expect(testRegExps(withExclude, "src/a.js")).toBe(true);
	expect(testRegExps(withExclude, "src/a.test.js")).toBe(false);
});
