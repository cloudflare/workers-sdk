import { describe, test } from "vitest";
import { evaluateFlag } from "../../../src/workers/flagship/evaluate";
import type { EvaluationContext } from "../../../src/workers/flagship/evaluate";
import type { FlagInput, Rule } from "../../../src/workers/flagship/flags";

const ACCOUNT_TAG = "aaaabbbbccccdddd1111222233334444";

function flag(overrides: Partial<FlagInput> = {}): FlagInput {
	return {
		key: "test",
		enabled: true,
		default_variation: "off",
		variations: { on: true, off: false },
		rules: [],
		...overrides,
	};
}

function rolloutFlag(percentage: number, attribute?: string): FlagInput {
	return flag({
		key: "rollout_test",
		rules: [
			{
				priority: 1,
				conditions: [],
				serve_variation: "on",
				rollout: { percentage, attribute },
			},
		],
	});
}

function matches(
	conditions: Rule["conditions"],
	context: EvaluationContext
): boolean {
	return (
		evaluateFlag(
			flag({ rules: [{ priority: 1, conditions, serve_variation: "on" }] }),
			context,
			"local"
		).reason === "TARGETING_MATCH"
	);
}

function bucketFor(targetingKey: unknown): number {
	for (let percentage = 1; percentage <= 100; percentage++) {
		if (
			evaluateFlag(rolloutFlag(percentage), { targetingKey }, ACCOUNT_TAG)
				.reason === "SPLIT"
		) {
			return percentage - 1;
		}
	}
	return 100;
}

describe("flagship evaluation", () => {
	test("serves static, default, disabled, and first matching rule", ({
		expect,
	}) => {
		expect(evaluateFlag(flag(), {}, "local")).toEqual({
			value: false,
			variant: "off",
			reason: "STATIC",
		});
		expect(
			evaluateFlag(
				flag({
					rules: [
						{
							priority: 1,
							conditions: [
								{ attribute: "plan", operator: "equals", value: "pro" },
							],
							serve_variation: "on",
						},
					],
				}),
				{},
				"local"
			).reason
		).toBe("DEFAULT");
		expect(
			evaluateFlag(
				flag({
					enabled: false,
					rules: [{ priority: 1, conditions: [], serve_variation: "on" }],
				}),
				{},
				"local"
			)
		).toMatchObject({ variant: "off", reason: "DISABLED" });

		const ordered = flag({
			variations: { first: "a", second: "b", off: "off" },
			rules: [
				{
					priority: 1,
					conditions: [{ attribute: "id", operator: "equals", value: 1 }],
					serve_variation: "first",
				},
				{ priority: 2, conditions: [], serve_variation: "second" },
			],
		});
		expect(evaluateFlag(ordered, { id: "1" }, "local").variant).toBe("first");
		expect(evaluateFlag(ordered, { id: "2" }, "local").variant).toBe("second");
		ordered.rules.reverse();
		expect(evaluateFlag(ordered, { id: "1" }, "local").variant).toBe("first");
	});

	test("rejects an undefined served variation", ({ expect }) => {
		expect(() =>
			evaluateFlag(flag({ default_variation: "missing" }), {}, "local")
		).toThrow("Flag 'test' variation 'missing' is not defined");
	});

	test("matches comparison and logical conditions with production coercions", ({
		expect,
	}) => {
		expect(
			matches([{ attribute: "id", operator: "equals", value: 42 }], {
				id: "42",
			})
		).toBe(true);
		expect(
			matches([{ attribute: "country", operator: "in", value: ["US"] }], {
				country: "US",
			})
		).toBe(true);
		expect(
			matches([{ attribute: "country", operator: "not_in", value: [] }], {
				country: "US",
			})
		).toBe(true);
		expect(
			matches(
				[
					{
						attribute: "now",
						operator: "greater_than",
						value: "2025-05-01T15:00:00Z",
					},
				],
				{ now: "2025-06-01T15:00:00Z" }
			)
		).toBe(true);
		expect(matches([{ logical_operator: "AND", clauses: [] }], {})).toBe(true);
		expect(matches([{ logical_operator: "OR", clauses: [] }], {})).toBe(false);
	});

	test("treats null and empty values like Flagship", ({ expect }) => {
		expect(
			matches([{ attribute: "plan", operator: "not_equals", value: "pro" }], {
				plan: null,
			})
		).toBe(true);
		expect(
			matches([{ attribute: "plan", operator: "equals", value: "null" }], {
				plan: null,
			})
		).toBe(false);
		expect(
			matches([{ attribute: "plan", operator: "not_in", value: ["pro"] }], {
				plan: null,
			})
		).toBe(true);
		expect(
			matches([{ attribute: "plan", operator: "in", value: [null] }], {
				plan: "null",
			})
		).toBe(false);
		expect(
			matches([{ attribute: "tags", operator: "in", value: ["a"] }], {
				tags: ["a"],
			})
		).toBe(false);
		expect(
			matches([{ attribute: "age", operator: "less_than", value: 1 }], {
				age: " ",
			})
		).toBe(false);
	});

	test("does not match missing attributes or malformed operators", ({
		expect,
	}) => {
		expect(
			matches([{ attribute: "plan", operator: "equals", value: "pro" }], {})
		).toBe(false);
		expect(
			matches([{ attribute: "country", operator: "in", value: "US" }], {
				country: "US",
			})
		).toBe(false);
		expect(
			matches([{ attribute: "id", operator: "invalid" as never, value: 1 }], {
				id: 1,
			})
		).toBe(false);
	});

	test("resolves nested attributes and matches array membership like Flagship", ({
		expect,
	}) => {
		expect(
			matches(
				[{ attribute: "profile.plan", operator: "equals", value: "pro" }],
				{
					profile: { plan: "pro" },
				}
			)
		).toBe(true);
		expect(
			matches(
				[{ attribute: "profile.plan", operator: "equals", value: "pro" }],
				{
					"profile.plan": "free",
					profile: { plan: "pro" },
				}
			)
		).toBe(false);
		expect(
			matches(
				[{ attribute: "profile.plan", operator: "equals", value: "pro" }],
				{
					profile: Object.create({ plan: "pro" }),
				}
			)
		).toBe(false);
		expect(
			matches([{ attribute: "groups", operator: "has", value: "beta" }], {
				groups: ["beta"],
			})
		).toBe(true);
		expect(
			matches([{ attribute: "groups", operator: "not_has", value: "beta" }], {
				groups: ["alpha"],
			})
		).toBe(true);
		expect(
			matches([{ attribute: "groups", operator: "has", value: "beta" }], {
				groups: [{ name: "beta" }],
			})
		).toBe(false);
	});

	describe("rollouts", () => {
		test("matches upstream hash vectors and stringifies targeting keys", ({
			expect,
		}) => {
			expect(
				Object.fromEntries(
					["0", "1", "2", "", "日本語", "héllo", "false"].map((key) => [
						key,
						bucketFor(key),
					])
				)
			).toEqual({
				"0": 15,
				"1": 8,
				"2": 91,
				"": 50,
				日本語: 9,
				héllo: 73,
				false: 33,
			});
			expect(bucketFor(0)).toBe(bucketFor("0"));
			expect(bucketFor(false)).toBe(bucketFor("false"));
		});

		test("honors rollout boundaries and custom attributes", ({ expect }) => {
			expect(evaluateFlag(rolloutFlag(100), {}, ACCOUNT_TAG).reason).toBe(
				"TARGETING_MATCH"
			);
			expect(
				evaluateFlag(rolloutFlag(0), { targetingKey: "1" }, ACCOUNT_TAG).reason
			).toBe("DEFAULT");
			const custom = rolloutFlag(50, "userId");
			expect(evaluateFlag(custom, { userId: "1" }, ACCOUNT_TAG).reason).toBe(
				"SPLIT"
			);
			expect(evaluateFlag(custom, { userId: "2" }, ACCOUNT_TAG).reason).toBe(
				"DEFAULT"
			);
			expect(["SPLIT", "DEFAULT"]).toContain(
				evaluateFlag(rolloutFlag(50), {}, ACCOUNT_TAG).reason
			);
		});

		test("preserves integer buckets and splits fractional boundary buckets", ({
			expect,
		}) => {
			const split = rolloutFlag(50.5);
			split.key = "rollout_fractional";
			expect(
				evaluateFlag(split, { targetingKey: "199" }, ACCOUNT_TAG).reason
			).toBe("SPLIT");
			expect(
				evaluateFlag(split, { targetingKey: "137" }, ACCOUNT_TAG).reason
			).toBe("DEFAULT");
			expect(
				evaluateFlag(
					{
						...split,
						rules: [{ ...split.rules[0], rollout: { percentage: 50 } }],
					},
					{ targetingKey: "199" },
					ACCOUNT_TAG
				).reason
			).toBe("DEFAULT");
		});

		test("resolves nested rollout attributes", ({ expect }) => {
			const split = rolloutFlag(50, "profile.id");
			expect(
				evaluateFlag(split, { profile: { id: "1" } }, ACCOUNT_TAG).reason
			).toBe("SPLIT");
			expect(
				evaluateFlag(split, { profile: { id: "2" } }, ACCOUNT_TAG).reason
			).toBe("DEFAULT");
		});

		test("seeds buckets by account and flag", ({ expect }) => {
			const reasons = (flagKey: string, accountTag: string) =>
				["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"].map(
					(targetingKey) => {
						const rollout = rolloutFlag(50);
						rollout.key = flagKey;
						return evaluateFlag(rollout, { targetingKey }, accountTag).reason;
					}
				);
			const baseline = reasons("rollout_test", ACCOUNT_TAG);
			expect(reasons("rollout_test", "local")).not.toEqual(baseline);
			expect(reasons("other", ACCOUNT_TAG)).not.toEqual(baseline);
		});

		test("skips a rollout keyed by a non-scalar attribute", ({ expect }) => {
			for (const percentage of [50, 100]) {
				expect(
					evaluateFlag(
						rolloutFlag(percentage),
						{ targetingKey: { id: "1" } },
						ACCOUNT_TAG
					).reason
				).toBe("DEFAULT");
			}
		});
	});

	describe("condition-level case_sensitive", () => {
		type Cond = Record<string, unknown>;
		// Conditions are loosely typed so tests can feed values the types reject.
		const caseFlag = (
			conditions: Cond[],
			rule: Record<string, unknown> = {}
		): FlagInput =>
			flag({
				rules: [
					{
						priority: 1,
						conditions,
						serve_variation: "on",
						...rule,
					} as unknown as Rule,
				],
			});
		const cond = (
			operator: string,
			value: unknown,
			caseSensitive?: unknown,
			attribute = "v"
		): Cond =>
			caseSensitive === undefined
				? { attribute, operator, value }
				: { attribute, operator, value, case_sensitive: caseSensitive };
		const run = (flagDef: FlagInput, context: unknown) =>
			evaluateFlag(flagDef, context as EvaluationContext, ACCOUNT_TAG).variant;

		test("matches case-insensitively only when the condition sets case_sensitive to false", ({
			expect,
		}) => {
			expect(run(caseFlag([cond("equals", "Pro", false)]), { v: "PRO" })).toBe(
				"on"
			);
			expect(run(caseFlag([cond("equals", "Pro", true)]), { v: "PRO" })).toBe(
				"off"
			);
			expect(run(caseFlag([cond("equals", "Pro")]), { v: "PRO" })).toBe("off");
		});

		test("treats non-boolean case_sensitive values as case-sensitive without throwing", ({
			expect,
		}) => {
			for (const bad of ["false", 0, null, "no", {}, []]) {
				expect(run(caseFlag([cond("equals", "Pro", bad)]), { v: "PRO" })).toBe(
					"off"
				);
				expect(run(caseFlag([cond("equals", "Pro", bad)]), { v: "Pro" })).toBe(
					"on"
				);
			}
		});

		test("ignores a rule-level case_sensitive", ({ expect }) => {
			for (const ruleLevel of [false, true]) {
				expect(
					run(
						caseFlag([cond("equals", "Pro")], { case_sensitive: ruleLevel }),
						{
							v: "PRO",
						}
					)
				).toBe("off");
			}
			// The condition-level value still wins over a contradicting rule-level one.
			expect(
				run(
					caseFlag([cond("equals", "Pro", false)], { case_sensitive: true }),
					{ v: "PRO" }
				)
			).toBe("on");
		});

		test("applies per condition, leaving other conditions in the same rule case-sensitive", ({
			expect,
		}) => {
			const flagDef = caseFlag([
				cond("equals", "Pro", false, "plan"),
				cond("equals", "US", undefined, "country"),
			]);
			expect(run(flagDef, { plan: "PRO", country: "US" })).toBe("on");
			expect(run(flagDef, { plan: "PRO", country: "us" })).toBe("off");
			expect(run(flagDef, { plan: "pro", country: "US" })).toBe("on");
		});

		test("applies per clause inside nested AND and OR groups without affecting siblings", ({
			expect,
		}) => {
			const group = (operator: "AND" | "OR") =>
				caseFlag([
					{
						logical_operator: operator,
						clauses: [
							cond("equals", "Pro", false, "plan"),
							{
								logical_operator: "AND",
								clauses: [
									cond("contains", "Beta", false, "tag"),
									cond("equals", "US", undefined, "country"),
								],
							},
						],
					},
				]);
			const orFlag = group("OR");
			expect(run(orFlag, { plan: "PRO" })).toBe("on");
			expect(run(orFlag, { tag: "xBETAx", country: "US" })).toBe("on");
			// The sibling clause in the same group stays case-sensitive.
			expect(run(orFlag, { tag: "xBETAx", country: "us" })).toBe("off");
			const andFlag = group("AND");
			expect(run(andFlag, { plan: "PRO", tag: "xBETAx", country: "US" })).toBe(
				"on"
			);
			expect(run(andFlag, { plan: "PRO", tag: "xBETAx", country: "us" })).toBe(
				"off"
			);
		});

		test("ignores case_sensitive on a logical group", ({ expect }) => {
			const groupLevel = caseFlag([
				{
					logical_operator: "OR",
					case_sensitive: false,
					clauses: [cond("equals", "Pro")],
				},
			]);
			expect(run(groupLevel, { v: "PRO" })).toBe("off");
		});

		test("applies per rule", ({ expect }) => {
			const flagDef = flag({
				rules: [
					{
						priority: 1,
						conditions: [cond("equals", "PRO", false, "plan")] as never,
						serve_variation: "on",
					},
					{
						priority: 2,
						conditions: [cond("equals", "GOLD", undefined, "tier")] as never,
						serve_variation: "on",
					},
				],
			});
			expect(evaluateFlag(flagDef, { plan: "pro" }, "local").reason).toBe(
				"TARGETING_MATCH"
			);
			expect(
				evaluateFlag(flagDef, { plan: "x", tier: "gold" }, "local").reason
			).toBe("DEFAULT");
		});

		// [operator, target, context value, variant when case_sensitive is false, variant by default]
		const operatorTable: Array<[string, unknown, unknown, string, string]> = [
			["equals", "Pro", "PRO", "on", "off"],
			["not_equals", "Pro", "PRO", "off", "on"],
			["contains", "ro", "PRO", "on", "off"],
			["starts_with", "pr", "PRO", "on", "off"],
			["ends_with", "RO", "pro", "on", "off"],
			["in", ["Free", "Pro"], "PRO", "on", "off"],
			["not_in", ["Free", "Pro"], "PRO", "off", "on"],
			["has", "user", ["Admin", "USER"], "on", "off"],
			["not_has", "user", ["Admin", "USER"], "off", "on"],
		];

		test("compares each operator case-insensitively only when case_sensitive is false", ({
			expect,
		}) => {
			for (const [
				operator,
				target,
				value,
				insensitive,
				sensitive,
			] of operatorTable) {
				const name = operator;
				expect(
					run(caseFlag([cond(operator, target, false)]), { v: value }),
					name
				).toBe(insensitive);
				expect(
					run(caseFlag([cond(operator, target)]), { v: value }),
					name
				).toBe(sensitive);
				expect(
					run(caseFlag([cond(operator, target, true)]), { v: value }),
					name
				).toBe(sensitive);
			}
		});

		test("compares numbers and booleans exactly even when case_sensitive is false", ({
			expect,
		}) => {
			const check = (c: Cond, context: unknown, expected: string) =>
				expect(run(caseFlag([c]), context)).toBe(expected);
			check(cond("equals", "TRUE", false), { v: true }, "off");
			check(cond("equals", true, false), { v: "TRUE" }, "off");
			check(cond("equals", true, false), { v: true }, "on");
			check(cond("equals", "1E+21", false), { v: 1e21 }, "off");
			check(cond("equals", "1e+21", false), { v: 1e21 }, "on");
			check(cond("not_equals", "TRUE", false), { v: true }, "on");
			check(cond("in", ["TRUE"], false), { v: true }, "off");
			check(cond("in", [true], false), { v: "TRUE" }, "off");
			check(cond("in", [true, "x"], false), { v: "TRUE" }, "off");
			check(cond("has", true, false), { v: ["TRUE"] }, "off");
			check(cond("has", "TRUE", false), { v: [true] }, "off");
		});

		test("compares non-string list elements exactly alongside case-insensitive string elements", ({
			expect,
		}) => {
			const inList = caseFlag([cond("in", [1, "Pro"], false)]);
			expect(run(inList, { v: "PRO" })).toBe("on");
			expect(run(inList, { v: 1 })).toBe("on");
			expect(run(inList, { v: "1" })).toBe("on");
			expect(run(caseFlag([cond("has", "a", false)]), { v: [1, "A"] })).toBe(
				"on"
			);
		});

		test("preserves null, missing and non-scalar semantics", ({ expect }) => {
			const check = (c: Cond, context: unknown, expected: string) =>
				expect(run(caseFlag([c]), context)).toBe(expected);
			check(cond("not_equals", "PRO", false), { v: null }, "on");
			check(cond("equals", "NULL", false), { v: null }, "off");
			check(cond("not_in", ["PRO"], false), { v: null }, "on");
			check(cond("in", [null], false), { v: "NULL" }, "off");
			check(cond("in", [null, "x"], false), { v: "NULL" }, "off");
			check(cond("not_in", [null, "x"], false), { v: "NULL" }, "on");
			check(cond("in", [null, "x"], false), { v: "X" }, "on");
			check(cond("not_equals", "PRO", false), {}, "off");
			check(cond("equals", "PRO", false), { v: { name: "pro" } }, "off");
			check(cond("in", ["A"], false), { v: ["a"] }, "off");
			check(
				cond("has", "BETA", false),
				{ v: [{ name: "beta" }, null, ["beta"]] },
				"off"
			);
			check(cond("has", "NULL", false), { v: [null] }, "off");
			// String(["A"]) would equal "a" after lowercasing if non-scalars counted.
			check(cond("has", "a", false), { v: [["A"], { k: "A" }] }, "off");
			check(cond("not_has", "a", false), { v: [["A"], { k: "A" }] }, "on");
			check(cond("has", "a", false), { v: [["A"], "A"] }, "on");
			check(cond("not_has", "BETA", false), { v: [{ name: "beta" }] }, "on");
		});

		test("does not affect ordering operators", ({ expect }) => {
			const ops: Array<[string, unknown, unknown]> = [
				["greater_than", 5, 10],
				["less_than", 5, 1],
				["greater_than_or_equals", 5, 5],
				["less_than_or_equals", 5, 5],
				["greater_than", "b", "a"],
				["greater_than", "A", "b"],
				["greater_than", 5, "Infinity"],
				["greater_than", "5", "Infinity"],
				["greater_than", "5", "infinity"],
			];
			for (const [operator, target, value] of ops) {
				expect(
					run(caseFlag([cond(operator, target, false)]), { v: value })
				).toBe(run(caseFlag([cond(operator, target)]), { v: value }));
			}
			expect(
				run(caseFlag([cond("greater_than", "a", false)]), { v: "B" })
			).toBe("off");
			expect(run(caseFlag([cond("greater_than", 5, false)]), { v: 10 })).toBe(
				"on"
			);
			expect(
				run(caseFlag([cond("greater_than", "5", false)]), { v: "infinity" })
			).toBe("off");
		});

		test("uses simple lowercasing rather than full case folding", ({
			expect,
		}) => {
			const equals = (actual: string, target: string) =>
				run(caseFlag([cond("equals", target, false)]), { v: actual }) === "on";
			expect(equals("ÄBC", "äbc")).toBe(true);
			expect(equals("STRASSE", "straße")).toBe(false);
			expect(equals("straße", "STRASSE")).toBe(false);
			expect(equals("STRAßE", "straße")).toBe(true);
			expect(equals("ΟΔΟΣ", "οδος")).toBe(true);
			expect(equals("ΟΔΟΣ", "οδοσ")).toBe(false);
		});

		test("does not change rollout bucketing", ({ expect }) => {
			// Raw and lowercased targeting keys land in different buckets:
			// "Bob" -> 2 vs "bob" -> 20, and "BOB" -> 83 vs "bob" -> 20.
			expect(bucketFor("Bob")).toBe(2);
			expect(bucketFor("BOB")).toBe(83);
			expect(bucketFor("bob")).toBe(20);

			const insensitiveRollout = (percentage: number): FlagInput =>
				flag({
					key: "rollout_test",
					rules: [
						{
							priority: 1,
							conditions: [cond("equals", "PRO", false, "plan")] as never,
							serve_variation: "on",
							rollout: { percentage },
						},
					],
				});
			const reason = (percentage: number, targetingKey: string) =>
				evaluateFlag(
					insensitiveRollout(percentage),
					{ plan: "pro", targetingKey },
					ACCOUNT_TAG
				).reason;

			// Raw bucket 2 is inside 10%; a lowercased bucket of 20 would not be.
			expect(reason(10, "Bob")).toBe("SPLIT");
			// Raw bucket 83 is outside 50%; a lowercased bucket of 20 would be inside.
			expect(reason(50, "BOB")).toBe("DEFAULT");
		});

		test("uses a custom rollout attribute's raw value", ({ expect }) => {
			const custom = flag({
				key: "rollout_test",
				rules: [
					{
						priority: 1,
						conditions: [cond("equals", "a", false, "tier")] as never,
						serve_variation: "on",
						rollout: { percentage: 10, attribute: "userId" },
					},
				],
			});
			expect(
				evaluateFlag(custom, { tier: "A", userId: "Bob" }, ACCOUNT_TAG).reason
			).toBe("SPLIT");
			expect(
				evaluateFlag(custom, { tier: "A", userId: "bob" }, ACCOUNT_TAG).reason
			).toBe("DEFAULT");
		});
	});
});
