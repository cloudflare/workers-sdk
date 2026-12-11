import { test } from "vitest";
import { parseHeaders } from "../configuration/parseHeaders";

test("parseHeaders accepts exactly 100 rules", ({ expect }) => {
	const input = Array.from(
		{ length: 100 },
		(_, i) => `/p/${i}\n  X-Test: 1`
	).join("\n");

	const { rules, invalid } = parseHeaders(input);
	expect(rules).toHaveLength(100);
	expect(invalid).toEqual([]);
});

test("parseHeaders does not accept a 101st rule", ({ expect }) => {
	const input = Array.from(
		{ length: 101 },
		(_, i) => `/p/${i}\n  X-Test: 1`
	).join("\n");

	const { rules } = parseHeaders(input);
	expect(rules).toHaveLength(100);
});

test("parseHeaders keeps only 100 rules and warns when there are more", ({
	expect,
}) => {
	const input = Array.from(
		{ length: 102 },
		(_, i) => `/p/${i}\n  X-Test: 1`
	).join("\n");

	const { rules, invalid } = parseHeaders(input);
	expect(rules).toHaveLength(100);
	expect(rules[99]?.path).toBe("/p/99");
	expect(invalid).toEqual([
		{
			message:
				"Maximum number of rules supported is 100. Skipping remaining 4 lines of file.",
		},
	]);
});

test("parseHeaders reports the line a block with no headers starts on", ({
	expect,
}) => {
	const input = "/a\n\n# a comment\n/b\n  X-Test: 1";

	expect(parseHeaders(input)).toEqual({
		rules: [{ path: "/b", headers: { "x-test": "1" }, unsetHeaders: [] }],
		invalid: [{ line: "/a", lineNumber: 1, message: "No headers specified" }],
	});
});

test("parseHeaders reports the line of a final block with no headers", ({
	expect,
}) => {
	expect(parseHeaders("/a").invalid).toEqual([
		{ line: "/a", lineNumber: 1, message: "No headers specified" },
	]);
	expect(parseHeaders("/a\n  X-Test: 1\n\n/b").invalid).toEqual([
		{ line: "/b", lineNumber: 4, message: "No headers specified" },
	]);
});
