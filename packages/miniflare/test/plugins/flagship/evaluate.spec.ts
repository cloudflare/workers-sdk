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

function matchesWithCase(
	conditions: Rule["conditions"],
	context: EvaluationContext,
	caseSensitive: boolean | undefined
): boolean {
	return (
		evaluateFlag(
			flag({
				rules: [
					{
						priority: 1,
						conditions,
						serve_variation: "on",
						...(caseSensitive === undefined
							? {}
							: { case_sensitive: caseSensitive }),
					},
				],
			}),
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

	describe("case-insensitive rules", () => {
		const operatorCases: Array<{
			name: string;
			conditions: Rule["conditions"];
			context: EvaluationContext;
		}> = [
			{
				name: "equals",
				conditions: [{ attribute: "plan", operator: "equals", value: "PRO" }],
				context: { plan: "pro" },
			},
			{
				name: "contains",
				conditions: [
					{ attribute: "email", operator: "contains", value: "@Example" },
				],
				context: { email: "a@EXAMPLE.com" },
			},
			{
				name: "starts_with",
				conditions: [
					{ attribute: "email", operator: "starts_with", value: "ADMIN" },
				],
				context: { email: "admin@example.com" },
			},
			{
				name: "ends_with",
				conditions: [
					{ attribute: "email", operator: "ends_with", value: ".COM" },
				],
				context: { email: "admin@example.com" },
			},
			{
				name: "in",
				conditions: [
					{ attribute: "country", operator: "in", value: ["us", "NZ"] },
				],
				context: { country: "US" },
			},
			{
				name: "has",
				conditions: [{ attribute: "groups", operator: "has", value: "BETA" }],
				context: { groups: ["alpha", "Beta"] },
			},
		];
		const negatedCases: Array<{
			name: string;
			conditions: Rule["conditions"];
			context: EvaluationContext;
		}> = [
			{
				name: "not_equals",
				conditions: [
					{ attribute: "plan", operator: "not_equals", value: "PRO" },
				],
				context: { plan: "pro" },
			},
			{
				name: "not_in",
				conditions: [
					{ attribute: "country", operator: "not_in", value: ["us", "NZ"] },
				],
				context: { country: "US" },
			},
			{
				name: "not_has",
				conditions: [
					{ attribute: "groups", operator: "not_has", value: "BETA" },
				],
				context: { groups: ["alpha", "Beta"] },
			},
		];

		test("matches positive operators only when case_sensitive is false", ({
			expect,
		}) => {
			for (const { name, conditions, context } of operatorCases) {
				expect(matchesWithCase(conditions, context, false), name).toBe(true);
				expect(matchesWithCase(conditions, context, true), name).toBe(false);
				expect(matchesWithCase(conditions, context, undefined), name).toBe(
					false
				);
			}
		});

		test("flips negated operators only when case_sensitive is false", ({
			expect,
		}) => {
			for (const { name, conditions, context } of negatedCases) {
				expect(matchesWithCase(conditions, context, false), name).toBe(false);
				expect(matchesWithCase(conditions, context, true), name).toBe(true);
				expect(matchesWithCase(conditions, context, undefined), name).toBe(
					true
				);
			}
		});

		test("applies to nested AND and OR clauses at any depth", ({ expect }) => {
			const conditions: Rule["conditions"] = [
				{
					logical_operator: "AND",
					clauses: [
						{ attribute: "plan", operator: "equals", value: "PRO" },
						{
							logical_operator: "OR",
							clauses: [
								{ attribute: "country", operator: "equals", value: "XX" },
								{
									logical_operator: "AND",
									clauses: [
										{
											attribute: "groups",
											operator: "has",
											value: "BETA",
										},
									],
								},
							],
						},
					],
				},
			];
			const context = { plan: "pro", country: "nz", groups: ["beta"] };
			expect(matchesWithCase(conditions, context, false)).toBe(true);
			expect(matchesWithCase(conditions, context, true)).toBe(false);
			expect(matchesWithCase(conditions, context, undefined)).toBe(false);
		});

		test("lowercases the context value and the target, after stringifying", ({
			expect,
		}) => {
			expect(
				matchesWithCase(
					[{ attribute: "flag", operator: "equals", value: "TRUE" }],
					{ flag: true },
					false
				)
			).toBe(true);
			expect(
				matchesWithCase(
					[{ attribute: "flag", operator: "equals", value: true }],
					{ flag: "TRUE" },
					false
				)
			).toBe(true);
			expect(
				matchesWithCase(
					[{ attribute: "id", operator: "in", value: [1, "A"] }],
					{ id: "a" },
					false
				)
			).toBe(true);
			expect(
				matchesWithCase(
					[{ attribute: "n", operator: "equals", value: "1E3" }],
					{ n: 1000 },
					false
				)
			).toBe(false);
			expect(
				matchesWithCase(
					[{ attribute: "n", operator: "equals", value: "1E+21" }],
					{ n: 1e21 },
					false
				)
			).toBe(true);
		});

		test("preserves null, missing and non-scalar semantics", ({ expect }) => {
			expect(
				matchesWithCase(
					[{ attribute: "plan", operator: "not_equals", value: "PRO" }],
					{ plan: null },
					false
				)
			).toBe(true);
			expect(
				matchesWithCase(
					[{ attribute: "plan", operator: "equals", value: "NULL" }],
					{ plan: null },
					false
				)
			).toBe(false);
			expect(
				matchesWithCase(
					[{ attribute: "plan", operator: "not_in", value: ["PRO"] }],
					{ plan: null },
					false
				)
			).toBe(true);
			expect(
				matchesWithCase(
					[{ attribute: "plan", operator: "in", value: [null] }],
					{ plan: "NULL" },
					false
				)
			).toBe(false);
			expect(
				matchesWithCase(
					[{ attribute: "plan", operator: "in", value: [null, "PRO"] }],
					{ plan: "pro" },
					false
				)
			).toBe(true);
			expect(
				matchesWithCase(
					[{ attribute: "plan", operator: "not_equals", value: "PRO" }],
					{},
					false
				)
			).toBe(false);
			expect(
				matchesWithCase(
					[{ attribute: "plan", operator: "equals", value: "PRO" }],
					{ plan: { name: "pro" } },
					false
				)
			).toBe(false);
			expect(
				matchesWithCase(
					[{ attribute: "tags", operator: "in", value: ["A"] }],
					{ tags: ["a"] },
					false
				)
			).toBe(false);
			expect(
				matchesWithCase(
					[{ attribute: "groups", operator: "has", value: "BETA" }],
					{ groups: [{ name: "beta" }, null, ["beta"]] },
					false
				)
			).toBe(false);
			expect(
				matchesWithCase(
					[{ attribute: "groups", operator: "has", value: "NULL" }],
					{ groups: [null] },
					false
				)
			).toBe(false);
			expect(
				matchesWithCase(
					[{ attribute: "groups", operator: "not_has", value: "BETA" }],
					{ groups: [{ name: "beta" }] },
					false
				)
			).toBe(true);
		});

		test("does not affect ordering operators", ({ expect }) => {
			for (const caseSensitive of [false, true, undefined]) {
				expect(
					matchesWithCase(
						[{ attribute: "n", operator: "greater_than", value: 5 }],
						{ n: "Infinity" },
						caseSensitive
					)
				).toBe(true);
				expect(
					matchesWithCase(
						[{ attribute: "n", operator: "greater_than", value: "5" }],
						{ n: "Infinity" },
						caseSensitive
					)
				).toBe(true);
				expect(
					matchesWithCase(
						[{ attribute: "n", operator: "greater_than", value: "5" }],
						{ n: "infinity" },
						caseSensitive
					)
				).toBe(false);
			}
		});

		test("uses simple lowercasing rather than full case folding", ({
			expect,
		}) => {
			const equals = (actual: string, target: string) =>
				matchesWithCase(
					[{ attribute: "word", operator: "equals", value: target }],
					{ word: actual },
					false
				);
			expect(equals("ÄBC", "äbc")).toBe(true);
			expect(equals("STRASSE", "straße")).toBe(false);
			expect(equals("straße", "STRASSE")).toBe(false);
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
							case_sensitive: false,
							conditions: [
								{ attribute: "plan", operator: "equals", value: "PRO" },
							],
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
						case_sensitive: false,
						conditions: [],
						serve_variation: "on",
						rollout: { percentage: 10, attribute: "userId" },
					},
				],
			});
			expect(evaluateFlag(custom, { userId: "Bob" }, ACCOUNT_TAG).reason).toBe(
				"SPLIT"
			);
			expect(evaluateFlag(custom, { userId: "bob" }, ACCOUNT_TAG).reason).toBe(
				"DEFAULT"
			);
		});

		test("applies per rule", ({ expect }) => {
			const mixed = flag({
				rules: [
					{
						priority: 1,
						case_sensitive: false,
						conditions: [
							{ attribute: "plan", operator: "equals", value: "PRO" },
						],
						serve_variation: "on",
					},
				],
			});
			expect(evaluateFlag(mixed, { plan: "pro" }, "local").reason).toBe(
				"TARGETING_MATCH"
			);
			expect(
				evaluateFlag(
					{
						...mixed,
						rules: [
							...mixed.rules,
							{
								priority: 2,
								conditions: [
									{ attribute: "tier", operator: "equals", value: "GOLD" },
								],
								serve_variation: "on",
							},
						],
					},
					{ plan: "x", tier: "gold" },
					"local"
				).reason
			).toBe("DEFAULT");
		});
	});
});
