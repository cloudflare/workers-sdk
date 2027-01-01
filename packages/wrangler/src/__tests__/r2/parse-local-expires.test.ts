import { describe, it } from "vitest";
import { parseLocalExpires } from "../../r2/helpers/object";

const LABEL = "r2 object put invalid expires";

describe("parseLocalExpires", () => {
	it.for([
		["Wed, 21 Oct 2026 07:28:00 GMT", Date.UTC(2026, 9, 21, 7, 28)],
		["Tue, 01 Jan 0030 00:00:00 GMT", -61220448000000],
		["0030-01-01", -61220448000000],
		["2026-10-21", Date.UTC(2026, 9, 21)],
		["2026-10-21T07:28:00.5Z", Date.UTC(2026, 9, 21, 7, 28, 0, 500)],
		["2026-10-21T07:28:00+02:00", Date.UTC(2026, 9, 21, 5, 28)],
		["2026-10-21T07:28-01:30", Date.UTC(2026, 9, 21, 8, 58)],
		["1792966000000", 1792966000000],
		["-1", -1],
		["+123", 123],
		["1792966000000.0", 1792966000000],
		["1.9", 1],
		["1792966000000.9999", 1792966000000],
		[
			"2026-10-21T07:28:00,123456789+00:00",
			Date.UTC(2026, 9, 21, 7, 28, 0, 123),
		],
		["2026-10-21T07:28:00+0200", Date.UTC(2026, 9, 21, 5, 28)],
	] as const)("reads %j as %d", ([expires, expected], { expect }) => {
		expect(parseLocalExpires(expires, LABEL)).toBe(expected);
	});

	it.for([
		"tomorrow",
		"1 2",
		"10/21/2026",
		"2026-10-21T07:28:00",
		"2024-02-30",
		"2026-10-21T24:00:00Z",
		"Wed, 21 Foo 2026 07:28:00 GMT",
		"Wed, 21 Oct 2026 07:28:00 UTC",
		"99999999999999999999",
	])("rejects %j", (expires, { expect }) => {
		expect(() => parseLocalExpires(expires, LABEL)).toThrow(
			`The --expires value "${expires}" is not a valid date.`
		);
	});
});
