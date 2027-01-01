import { readdir } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Miniflare, WorkerOptionsSchema } from "miniflare";
import { describe, test } from "vitest";
import { singleModuleManifest, useDispose, useTmp } from "../../test-shared";
import type { Rule } from "../../../src/workers/flagship/flags";
import type { FlagInput, MiniflareOptions } from "miniflare";

function workerConfigBase(
	overrides?: Record<string, unknown>
): Record<string, unknown> {
	return {
		name: "test-worker",
		compatibilityDate: "2025-01-01",
		manifest: {
			mainModule: "index.js",
			modules: {
				"index.js": { type: "esm", contents: "export default {}" },
			},
		},
		...overrides,
	};
}

const WORKER_SCRIPT = `
	export default {
		async fetch(request, env) {
			const { method, args } = await request.json();
			return Response.json({ result: await env.FLAGS[method](...args) });
		},
	};
`;

function options(
	env: Record<string, { type: "flagship"; id?: string }> = {
		FLAGS: { type: "flagship", id: "app" },
	}
): MiniflareOptions {
	return {
		workers: [
			{
				config: {
					name: "",
					compatibilityDate: "2025-05-01",
					env,
					manifest: singleModuleManifest(WORKER_SCRIPT),
				},
			},
		],
	};
}

const BOOL_FLAG: FlagInput = {
	key: "new_checkout",
	enabled: true,
	default_variation: "off",
	variations: { on: true, off: false },
	rules: [
		{
			priority: 1,
			conditions: [{ attribute: "plan", operator: "equals", value: "pro" }],
			serve_variation: "on",
		},
	],
};

test("flagship: accepts valid flagship binding", ({ expect }) => {
	const result = WorkerOptionsSchema.safeParse({
		config: workerConfigBase({
			env: {
				FLAGS: {
					type: "flagship",
					id: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
				},
			},
		}),
	});
	expect(result.success).toBe(true);
});

test("flagship: accepts flagship binding with remote", ({ expect }) => {
	const result = WorkerOptionsSchema.safeParse({
		config: workerConfigBase({
			env: {
				FLAGS: {
					type: "flagship",
					id: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
					dev: { remote: true },
				},
			},
		}),
	});
	expect(result.success).toBe(true);
});

test("flagship: accepts config with no flagship binding", ({ expect }) => {
	const result = WorkerOptionsSchema.safeParse({
		config: workerConfigBase(),
	});
	expect(result.success).toBe(true);
});

const ACCOUNT_TAG = "aaaabbbbccccdddd1111222233334444";
const BUCKETS = { "0": 15, "1": 8, "2": 91, "": 50, 日本語: 9, héllo: 73 };
const ROLLOUT_FLAG: FlagInput = {
	...BOOL_FLAG,
	key: "rollout_test",
	rules: [
		{
			priority: 1,
			conditions: [],
			serve_variation: "on",
			rollout: { percentage: 50 },
		},
	],
};

async function getAdmin(mf: Miniflare, binding = "FLAGS") {
	return (await mf.getFlagshipBindingAPI(binding))();
}

async function call(mf: Miniflare, method: string, ...args: unknown[]) {
	const response = await mf.dispatchFetch("http://placeholder", {
		method: "POST",
		body: JSON.stringify({ method, args }),
	});
	if (!response.ok) {
		throw new Error(await response.text());
	}
	return ((await response.json()) as { result: unknown }).result;
}

async function rejection(call: () => Promise<unknown>): Promise<string> {
	try {
		await call();
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error("expected rejection");
}

describe("flagship plugin", () => {
	test("serializes writes through the shared storage owner", async ({
		expect,
	}) => {
		const resourcePersistencePath = await useTmp();
		const unsafeDevRegistryPath = await useTmp();
		const sharedOptions: MiniflareOptions = {
			...options(),
			resourcePersistencePath,
			unsafeDevRegistryPath,
			unsafeEnableSharedStorage: true,
		};
		const owner = new Miniflare({
			...sharedOptions,
			isolatedResourcePersistencePath: await useTmp(),
		});
		await owner.ready;
		const client = new Miniflare({
			...sharedOptions,
			isolatedResourcePersistencePath: await useTmp(),
		});

		try {
			await client.ready;
			const createFlag = async (mf: Miniflare) =>
				(await getAdmin(mf)).createFlag(BOOL_FLAG);
			const results = await Promise.allSettled([
				createFlag(owner),
				createFlag(client),
			]);
			expect(results.map(({ status }) => status).sort()).toEqual([
				"fulfilled",
				"rejected",
			]);
		} finally {
			await client.dispose();
			await owner.dispose();
		}
	});

	test("keeps app service names separate from internal services", async ({
		expect,
	}) => {
		const mf = new Miniflare(
			options({
				OBJECT: { type: "flagship", id: "internal:object" },
				REMOTE: { type: "flagship", id: "internal:remote" },
				STORAGE: { type: "flagship", id: "internal:storage" },
			})
		);
		useDispose(mf);

		await expect(getAdmin(mf, "OBJECT")).resolves.toBeDefined();
		await expect(getAdmin(mf, "REMOTE")).resolves.toBeDefined();
		await expect(getAdmin(mf, "STORAGE")).resolves.toBeDefined();
	});

	test("implements binding values, details, defaults, and errors", async ({
		expect,
	}) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		const admin = await getAdmin(mf);
		await admin.createFlag(BOOL_FLAG);

		expect(
			await call(mf, "getBooleanValue", BOOL_FLAG.key, false, { plan: "pro" })
		).toBe(true);
		expect(
			await call(mf, "getBooleanDetails", BOOL_FLAG.key, false, { plan: "pro" })
		).toEqual({
			flagKey: BOOL_FLAG.key,
			value: true,
			variant: "on",
			reason: "TARGETING_MATCH",
		});
		expect(await call(mf, "getStringValue", "missing", "fallback")).toBe(
			"fallback"
		);
		expect(await call(mf, "getStringDetails", "missing", "fallback")).toEqual({
			flagKey: "missing",
			value: "fallback",
			variant: "default",
			reason: "ERROR",
			errorCode: "FLAG_NOT_FOUND",
			errorMessage: "Flag 'missing' not found",
		});
		expect(
			await call(mf, "getStringDetails", BOOL_FLAG.key, "fallback")
		).toEqual(
			expect.objectContaining({
				value: "fallback",
				errorCode: "TYPE_MISMATCH",
				errorMessage:
					"Flag 'new_checkout' has type 'boolean', expected 'string'",
			})
		);
		await expect(call(mf, "get", "missing")).rejects.toThrow(
			"Flag 'missing' not found"
		);
		expect(await call(mf, "get", "missing", false)).toBe(false);
	});

	test("requires a default value for typed binding methods", async ({
		expect,
	}) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		await (await getAdmin(mf)).createFlag(BOOL_FLAG);

		for (const method of [
			"getBooleanValue",
			"getBooleanDetails",
			"getStringValue",
			"getStringDetails",
			"getNumberValue",
			"getNumberDetails",
			"getObjectValue",
			"getObjectDetails",
		]) {
			await expect(call(mf, method, BOOL_FLAG.key)).rejects.toThrow(
				"defaultValue is required"
			);
		}
	});

	test("returns caller defaults for disabled flags", async ({ expect }) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		const admin = await getAdmin(mf);
		const metadata = { owner: "growth" };
		await admin.createFlag({ ...BOOL_FLAG, enabled: false, metadata });

		expect(
			await call(mf, "getBooleanValue", BOOL_FLAG.key, true, { plan: "pro" })
		).toBe(true);
		expect(
			await call(mf, "getBooleanDetails", BOOL_FLAG.key, true, { plan: "pro" })
		).toEqual({
			flagKey: BOOL_FLAG.key,
			value: true,
			reason: "DISABLED",
			metadata,
		});
		expect(await call(mf, "getStringValue", BOOL_FLAG.key, "fallback")).toBe(
			"fallback"
		);
		expect(
			await call(mf, "getStringDetails", BOOL_FLAG.key, "fallback")
		).toEqual({
			flagKey: BOOL_FLAG.key,
			value: "fallback",
			reason: "DISABLED",
			metadata,
		});
		expect(await call(mf, "getNumberValue", BOOL_FLAG.key, 0)).toBe(0);
		expect(await call(mf, "getNumberDetails", BOOL_FLAG.key, 42)).toEqual({
			flagKey: BOOL_FLAG.key,
			value: 42,
			reason: "DISABLED",
			metadata,
		});
		expect(
			await call(mf, "getObjectValue", BOOL_FLAG.key, { theme: "dark" })
		).toEqual({ theme: "dark" });
		expect(
			await call(mf, "getObjectDetails", BOOL_FLAG.key, { theme: "dark" })
		).toEqual({
			flagKey: BOOL_FLAG.key,
			value: { theme: "dark" },
			reason: "DISABLED",
			metadata,
		});

		expect(await call(mf, "get", BOOL_FLAG.key, true)).toBe(true);
		expect(await call(mf, "get", BOOL_FLAG.key)).toBe(false);
		expect(await admin.evaluateFlag(BOOL_FLAG.key, { plan: "pro" })).toEqual({
			flagKey: BOOL_FLAG.key,
			value: false,
			variant: "off",
			reason: "DISABLED",
			metadata,
		});

		await admin.patchFlag(BOOL_FLAG.key, { metadata: null });
		expect(await call(mf, "getBooleanDetails", BOOL_FLAG.key, true)).toEqual({
			flagKey: BOOL_FLAG.key,
			value: true,
			reason: "DISABLED",
		});
	});

	test("reports parse errors for corrupt disabled flags", async ({
		expect,
	}) => {
		const persistence = await useTmp();
		const opts = { ...options(), resourcePersistencePath: persistence };
		const first = new Miniflare(opts);
		await (await getAdmin(first)).createFlag({ ...BOOL_FLAG, enabled: false });
		await first.dispose();

		for (const file of await readdir(persistence, { recursive: true })) {
			if (!file.endsWith(".sqlite")) {
				continue;
			}
			const db = new DatabaseSync(path.join(persistence, file));
			const hasFlags = db
				.prepare("SELECT 1 FROM sqlite_master WHERE name = 'flags'")
				.get();
			if (hasFlags !== undefined) {
				db.prepare(
					"UPDATE flags SET definition = json_set(definition, '$.default_variation', 'missing')"
				).run();
			}
			db.close();
		}

		const second = new Miniflare(opts);
		useDispose(second);
		expect(
			await call(second, "getBooleanDetails", BOOL_FLAG.key, true)
		).toEqual({
			flagKey: BOOL_FLAG.key,
			value: true,
			variant: "default",
			reason: "ERROR",
			errorCode: "PARSE_ERROR",
			errorMessage: "Flag 'new_checkout' variation 'missing' is not defined",
		});
		expect(await call(second, "get", BOOL_FLAG.key, true)).toBe(true);
		await expect(call(second, "get", BOOL_FLAG.key)).rejects.toThrow(
			"Flag 'new_checkout' variation 'missing' is not defined"
		);
	});

	test("supports every admin mutation", async ({ expect }) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		const admin = await getAdmin(mf);

		expect(await admin.listFlags()).toEqual([]);
		const created = await admin.createFlag(BOOL_FLAG);
		expect(await admin.getFlag(BOOL_FLAG.key)).toEqual(created);
		await admin.updateFlag(BOOL_FLAG.key, { ...BOOL_FLAG, enabled: false });
		expect(
			await admin.evaluateFlag(BOOL_FLAG.key, { plan: "pro" })
		).toMatchObject({
			value: false,
			reason: "DISABLED",
		});
		await admin.patchFlag(BOOL_FLAG.key, { description: "description" });
		expect(await admin.getFlag(BOOL_FLAG.key)).toMatchObject({
			description: "description",
			enabled: false,
		});
		await admin.putFlag({ ...BOOL_FLAG, enabled: true });
		await admin.putFlag({ ...BOOL_FLAG, enabled: false });
		expect(await admin.listFlags()).toHaveLength(1);
		await admin.putFlags([{ ...BOOL_FLAG, enabled: true }], ACCOUNT_TAG);
		expect(await admin.getAccountTag()).toBe(ACCOUNT_TAG);
		await admin.deleteFlag(BOOL_FLAG.key);
		expect(await admin.listFlags()).toEqual([]);
	});

	test("stores the public setting and keeps it across patches", async ({
		expect,
	}) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		const admin = await getAdmin(mf);

		expect(await admin.createFlag(BOOL_FLAG)).not.toHaveProperty("public");
		expect(
			await admin.createFlag({ ...BOOL_FLAG, key: "public-flag", public: true })
		).toMatchObject({ public: true });
		await admin.patchFlag("public-flag", { enabled: false });
		expect(await admin.getFlag("public-flag")).toMatchObject({ public: true });
		await admin.patchFlag("public-flag", { public: false });
		expect(await admin.getFlag("public-flag")).toMatchObject({ public: false });
	});

	test("stores, validates, and evaluates flag metadata", async ({ expect }) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		const admin = await getAdmin(mf);
		const metadata = { owner: "growth", ticket: 42, beta: true };

		expect(await admin.createFlag({ ...BOOL_FLAG, metadata })).toMatchObject({
			metadata,
		});
		expect(
			await call(mf, "getBooleanDetails", BOOL_FLAG.key, false, { plan: "pro" })
		).toMatchObject({ reason: "TARGETING_MATCH", metadata });
		expect(
			await call(mf, "getStringDetails", BOOL_FLAG.key, "fallback")
		).toMatchObject({ errorCode: "TYPE_MISMATCH", metadata });
		expect(await admin.evaluateFlag(BOOL_FLAG.key)).toMatchObject({
			metadata,
		});

		await admin.patchFlag(BOOL_FLAG.key, { enabled: false });
		expect(await admin.getFlag(BOOL_FLAG.key)).toMatchObject({ metadata });
		await admin.patchFlag(BOOL_FLAG.key, { metadata: null });
		expect(await admin.getFlag(BOOL_FLAG.key)).not.toHaveProperty("metadata");
		await admin.updateFlag(BOOL_FLAG.key, { ...BOOL_FLAG, metadata });
		await admin.updateFlag(BOOL_FLAG.key, BOOL_FLAG);
		expect(await admin.getFlag(BOOL_FLAG.key)).not.toHaveProperty("metadata");
		await admin.updateFlag(BOOL_FLAG.key, { ...BOOL_FLAG, metadata: {} });
		expect(
			await call(mf, "getBooleanDetails", BOOL_FLAG.key, false)
		).not.toHaveProperty("metadata");

		const invalid: [unknown, string][] = [
			[["owner"], "metadata must be an object"],
			[{ owner: { team: "growth" } }, "must be a boolean, string, or number"],
			[{ "": "empty" }, "invalid metadata key ''"],
			[{ ["k".repeat(65)]: 1 }, "invalid metadata key"],
			[{ constructor: 1 }, "invalid metadata key 'constructor'"],
			[
				Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, i])),
				"32 or fewer entries",
			],
			[{ owner: "x".repeat(2048) }, "exceeds the 2048 byte limit"],
		];
		for (const [value, message] of invalid) {
			expect(
				await rejection(() =>
					admin.putFlag({
						...BOOL_FLAG,
						metadata: value as FlagInput["metadata"],
					})
				)
			).toContain(message);
		}
	});

	test("reports missing and conflicting admin operations", async ({
		expect,
	}) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		const admin = await getAdmin(mf);
		await admin.createFlag(BOOL_FLAG);
		expect(await rejection(() => admin.createFlag(BOOL_FLAG))).toBe(
			"Flag 'new_checkout' already exists"
		);
		for (const operation of [
			() => admin.getFlag("missing"),
			() => admin.updateFlag("missing", BOOL_FLAG),
			() => admin.patchFlag("missing", {}),
			() => admin.deleteFlag("missing"),
		]) {
			expect(await rejection(operation)).toBe("Flag 'missing' not found");
		}
	});

	test("enforces flag validation", async ({ expect }) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		const admin = await getAdmin(mf);
		const cases: [Partial<FlagInput>, string][] = [
			[
				{ key: "not valid!" },
				"Flag key 'not valid!' must be 1-64 alphanumeric, hyphen or underscore characters",
			],
			[{ variations: {} }, "must define at least one variation"],
			[{ variations: { on: true, off: "no" } }, "must all share the same type"],
			[{ variations: { on: null, off: null } }, "variations cannot be null"],
			[
				{ variations: { on: Number.POSITIVE_INFINITY, off: 0 } },
				"variations must contain values that can be stored as JSON",
			],
			[
				{ variations: { on: new Date(), off: {} } },
				"variations must contain values that can be stored as JSON",
			],
			[
				{ default_variation: "missing" },
				"default variation 'missing' is not defined",
			],
			[
				{ rules: [{ ...BOOL_FLAG.rules[0], serve_variation: "missing" }] },
				"rule serves undefined variation 'missing'",
			],
			[
				{ rules: [{ ...BOOL_FLAG.rules[0], priority: 0 }] },
				"rule priorities must be integers greater than or equal to 1",
			],
			[
				{ rules: [BOOL_FLAG.rules[0], { ...BOOL_FLAG.rules[0] }] },
				"duplicate rule priority 1",
			],
			[
				{
					rules: [
						{ priority: 1, conditions: [], serve_variation: "on" },
						{ ...BOOL_FLAG.rules[0], priority: 2 },
					],
				},
				"targeting rules after a rule with no conditions",
			],
			[
				{ rules: [{ ...BOOL_FLAG.rules[0], rollout: { percentage: 101 } }] },
				"rollout percentage must be a number between 0 and 100",
			],
			[
				{
					rules: [
						{
							...BOOL_FLAG.rules[0],
							conditions: [{ logical_operator: "AND" } as never],
						},
					],
				},
				"'AND' condition without a list of clauses",
			],
			[
				{
					rules: [
						{
							...BOOL_FLAG.rules[0],
							conditions: [{ logical_operator: "OR", clauses: [] }],
						},
					],
				},
				"'OR' condition without any clauses",
			],
			[
				{
					rules: [
						{
							...BOOL_FLAG.rules[0],
							conditions: [
								{ attribute: "plan", operator: "invalid", value: "pro" },
							] as never,
						},
					],
				},
				"condition with an unknown operator 'invalid'",
			],
			[
				{
					rules: [
						{
							...BOOL_FLAG.rules[0],
							conditions: [
								{ attribute: "plan", operator: "in", value: "pro" },
							] as never,
						},
					],
				},
				"'in' condition whose value is not a list",
			],
		];
		for (const [changes, message] of cases) {
			expect(
				await rejection(() =>
					admin.putFlag({ ...BOOL_FLAG, ...changes } as FlagInput)
				)
			).toContain(message);
		}
		const fractional = await admin.putFlag({
			...BOOL_FLAG,
			rules: [{ ...BOOL_FLAG.rules[0], rollout: { percentage: 33.33 } }],
		});
		expect(fractional.rules[0].rollout?.percentage).toBe(33.33);
		expect(
			await rejection(() =>
				admin.putFlag({
					...BOOL_FLAG,
					rules: [{ ...BOOL_FLAG.rules[0], rollout: { percentage: 33.333 } }],
				})
			)
		).toContain("rollout percentage");
		const partialRollout = await admin.putFlag({
			...BOOL_FLAG,
			rules: [
				{
					priority: 1,
					conditions: [],
					serve_variation: "on",
					rollout: { percentage: 50 },
				},
				{ ...BOOL_FLAG.rules[0], priority: 2 },
			],
		});
		expect(partialRollout.rules).toHaveLength(2);
	});

	test("rejects malformed JavaScript inputs without persisting them", async ({
		expect,
	}) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		const admin = await getAdmin(mf);
		const malformedInputs: [unknown, string][] = [
			[null, "Flag input must be an object"],
			[{ ...BOOL_FLAG, key: 123 }, "Flag key must be a string"],
			[
				{ ...BOOL_FLAG, description: { text: "description" } },
				"description must be a string or null",
			],
			[{ ...BOOL_FLAG, enabled: "true" }, "enabled must be a boolean"],
			[{ ...BOOL_FLAG, public: "yes" }, "public must be a boolean"],
			[{ ...BOOL_FLAG, variations: [] }, "variations must be an object"],
			[
				{ ...BOOL_FLAG, default_variation: 1 },
				"default variation must be a string",
			],
			[{ ...BOOL_FLAG, rules: [null] }, "rules must contain objects"],
			[
				{
					...BOOL_FLAG,
					rules: [{ ...BOOL_FLAG.rules[0], priority: "1" }],
				},
				"rule priorities must be integers greater than or equal to 1",
			],
			[
				{
					...BOOL_FLAG,
					rules: [{ ...BOOL_FLAG.rules[0], rollout: null }],
				},
				"rollout must be an object",
			],
			[
				{
					...BOOL_FLAG,
					rules: [{ ...BOOL_FLAG.rules[0], rollout: { percentage: "50" } }],
				},
				"rollout percentage must be a number between 0 and 100",
			],
			...["no", 0, null, "false", {}].flatMap(
				(case_sensitive): Array<[unknown, string]> => {
					const leaf = { attribute: "plan", operator: "equals", value: "pro" };
					return [
						[
							{
								...BOOL_FLAG,
								rules: [
									{
										...BOOL_FLAG.rules[0],
										conditions: [{ ...leaf, case_sensitive }],
									},
								],
							},
							"condition case_sensitive must be a boolean",
						],
						[
							{
								...BOOL_FLAG,
								rules: [
									{
										...BOOL_FLAG.rules[0],
										conditions: [
											{
												logical_operator: "OR",
												clauses: [{ ...leaf, case_sensitive }],
											},
										],
									},
								],
							},
							"condition case_sensitive must be a boolean",
						],
					];
				}
			),
		];

		for (const [input, message] of malformedInputs) {
			expect(
				await rejection(() => admin.putFlag(input as FlagInput))
			).toContain(message);
			expect(await admin.listFlags()).toEqual([]);
		}
	});

	test("round-trips condition-level case_sensitive through every write path", async ({
		expect,
	}) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		const admin = await getAdmin(mf);
		const rule = (case_sensitive?: boolean) => ({
			...BOOL_FLAG.rules[0],
			conditions: [
				{
					logical_operator: "AND" as const,
					clauses: [
						{
							attribute: "plan",
							operator: "equals" as const,
							value: "pro",
							...(case_sensitive === undefined ? {} : { case_sensitive }),
						},
					],
				},
				{
					attribute: "country",
					operator: "equals" as const,
					value: "NZ",
					...(case_sensitive === undefined ? {} : { case_sensitive }),
				},
			],
		});
		// The field of each leaf condition, in order, with nested groups flattened.
		const caseSensitiveOf = (flag: { rules: Rule[] }) =>
			flag.rules.map((r) =>
				r.conditions
					.flatMap((c) => ("logical_operator" in c ? c.clauses : [c]))
					.map((c) => ("case_sensitive" in c ? c.case_sensitive : undefined))
			);

		const created = await admin.createFlag({
			...BOOL_FLAG,
			rules: [
				rule(false),
				{ ...rule(true), priority: 2 },
				{ ...rule(), priority: 3 },
			],
		});
		const expected = [
			[false, false],
			[true, true],
			[undefined, undefined],
		];
		expect(caseSensitiveOf(created)).toEqual(expected);
		expect(caseSensitiveOf(await admin.getFlag(BOOL_FLAG.key))).toEqual(
			expected
		);
		expect(
			(await admin.listFlags()).map((flag) => caseSensitiveOf(flag))
		).toEqual([expected]);
		expect(
			JSON.stringify((await admin.getFlag(BOOL_FLAG.key)).rules[2])
		).not.toContain("case_sensitive");

		expect(
			caseSensitiveOf(
				await admin.updateFlag(BOOL_FLAG.key, {
					...BOOL_FLAG,
					rules: [rule(false)],
				})
			)
		).toEqual([[false, false]]);
		expect(
			caseSensitiveOf(await admin.patchFlag(BOOL_FLAG.key, { enabled: false }))
		).toEqual([[false, false]]);
		expect(
			caseSensitiveOf(
				await admin.patchFlag(BOOL_FLAG.key, { rules: [rule(true)] })
			)
		).toEqual([[true, true]]);
		expect(
			caseSensitiveOf(
				await admin.putFlag({ ...BOOL_FLAG, rules: [rule(false)] })
			)
		).toEqual([[false, false]]);
		await admin.putFlags(
			[{ ...BOOL_FLAG, key: "batch", rules: [rule(false)] }],
			ACCOUNT_TAG
		);
		expect(caseSensitiveOf(await admin.getFlag("batch"))).toEqual([
			[false, false],
		]);
	});

	test("rejects a non-boolean condition case_sensitive on every write path", async ({
		expect,
	}) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		const admin = await getAdmin(mf);
		const message = "condition case_sensitive must be a boolean";
		const rules = (case_sensitive: unknown) =>
			[
				{
					...BOOL_FLAG.rules[0],
					conditions: [
						{
							attribute: "plan",
							operator: "equals",
							value: "pro",
							case_sensitive,
						},
					],
				},
			] as never;

		await admin.createFlag(BOOL_FLAG);
		for (const invalid of ["no", 0, null]) {
			const input = (key = BOOL_FLAG.key): FlagInput => ({
				...BOOL_FLAG,
				key,
				rules: rules(invalid),
			});
			expect(
				await rejection(() => admin.createFlag(input("created")))
			).toContain(message);
			expect(
				await rejection(() => admin.updateFlag(BOOL_FLAG.key, input()))
			).toContain(message);
			expect(await rejection(() => admin.putFlag(input()))).toContain(message);
			expect(
				await rejection(() =>
					admin.patchFlag(BOOL_FLAG.key, { rules: rules(invalid) })
				)
			).toContain(message);
			expect(
				await rejection(() =>
					admin.putFlags(
						[{ ...BOOL_FLAG, key: "batch" }, input("batch-bad")],
						ACCOUNT_TAG
					)
				)
			).toContain(message);
		}

		expect(await admin.getAccountTag()).toBeNull();
		expect((await admin.listFlags()).map(({ key }) => key)).toEqual([
			BOOL_FLAG.key,
		]);
		expect(await admin.getFlag(BOOL_FLAG.key)).toMatchObject({
			rules: BOOL_FLAG.rules,
		});
	});

	test("evaluates condition-level case_sensitive through the binding", async ({
		expect,
	}) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		const admin = await getAdmin(mf);
		const withCase = (case_sensitive?: boolean) => [
			{
				...BOOL_FLAG.rules[0],
				conditions: [
					{
						attribute: "plan",
						operator: "equals" as const,
						value: "pro",
						...(case_sensitive === undefined ? {} : { case_sensitive }),
					},
				],
			},
		];
		await admin.createFlag({
			...BOOL_FLAG,
			key: "insensitive",
			rules: withCase(false),
		});
		await admin.createFlag({
			...BOOL_FLAG,
			key: "sensitive",
			rules: withCase(),
		});
		// A rule-level value is not part of the contract and is ignored.
		await admin.createFlag({
			...BOOL_FLAG,
			key: "rule-level",
			rules: [{ ...withCase()[0], case_sensitive: false } as never],
		});
		expect(
			await call(mf, "getBooleanValue", "insensitive", false, { plan: "PRO" })
		).toBe(true);
		expect(
			await call(mf, "getBooleanValue", "sensitive", false, { plan: "PRO" })
		).toBe(false);
		expect(
			await call(mf, "getBooleanValue", "sensitive", false, { plan: "pro" })
		).toBe(true);
		expect(
			await call(mf, "getBooleanValue", "rule-level", false, { plan: "PRO" })
		).toBe(false);
	});

	test("validates account tags and makes batch writes atomic", async ({
		expect,
	}) => {
		const mf = new Miniflare(options());
		useDispose(mf);
		const admin = await getAdmin(mf);
		for (const operation of [
			() => admin.setAccountTag(""),
			() => admin.putFlags([BOOL_FLAG], ""),
		]) {
			expect(await rejection(operation)).toBe(
				"accountTag must be a non-empty string"
			);
		}
		expect(
			await rejection(() =>
				admin.putFlags(
					[BOOL_FLAG, { ...BOOL_FLAG, key: "invalid", variations: {} }],
					ACCOUNT_TAG
				)
			)
		).toBe("Flag 'invalid' must define at least one variation");
		expect(await admin.listFlags()).toEqual([]);
		expect(await admin.getAccountTag()).toBeNull();
	});

	test("isolates apps and shares aliases", async ({ expect }) => {
		const mf = new Miniflare(
			options({
				FLAGS: { type: "flagship", id: "app-a" },
				ALIAS: { type: "flagship", id: "app-a" },
				OTHER: { type: "flagship", id: "app-b" },
			})
		);
		useDispose(mf);
		const admin = await getAdmin(mf);
		await admin.createFlag(BOOL_FLAG);
		await admin.setAccountTag(ACCOUNT_TAG);
		expect(await (await getAdmin(mf, "ALIAS")).listFlags()).toHaveLength(1);
		expect(await (await getAdmin(mf, "OTHER")).listFlags()).toEqual([]);
		expect(await (await getAdmin(mf, "OTHER")).getAccountTag()).toBeNull();
	});

	test("persists flags and account tags", async ({ expect }) => {
		const persistence = await useTmp();
		const opts = { ...options(), resourcePersistencePath: persistence };
		const first = new Miniflare(opts);
		const admin = await getAdmin(first);
		await admin.createFlag(BOOL_FLAG);
		await admin.setAccountTag(ACCOUNT_TAG);
		await first.dispose();

		const second = new Miniflare(opts);
		useDispose(second);
		expect(await (await getAdmin(second)).getAccountTag()).toBe(ACCOUNT_TAG);
		expect(
			await call(second, "getBooleanValue", BOOL_FLAG.key, false, {
				plan: "pro",
			})
		).toBe(true);
	});

	test("patches flags stored before stricter rule validation", async ({
		expect,
	}) => {
		const persistence = await useTmp();
		const opts = { ...options(), resourcePersistencePath: persistence };
		const first = new Miniflare(opts);
		await (await getAdmin(first)).createFlag(ROLLOUT_FLAG);
		await first.dispose();

		const legacyRules = [
			{
				priority: 1,
				conditions: [{ logical_operator: "OR", clauses: [] }],
				serve_variation: "on",
				rollout: { percentage: 33.333 },
				// Extra keys were never validated, and evaluation ignores
				// anything other than `false`.
				case_sensitive: false,
			},
			{
				priority: 2,
				conditions: [
					{
						attribute: "plan",
						operator: "equals",
						value: "PRO",
						case_sensitive: "no",
					},
				],
				serve_variation: "on",
			},
		];
		for (const file of await readdir(persistence, { recursive: true })) {
			if (!file.endsWith(".sqlite")) {
				continue;
			}
			const db = new DatabaseSync(path.join(persistence, file));
			const hasFlags = db
				.prepare("SELECT 1 FROM sqlite_master WHERE name = 'flags'")
				.get();
			if (hasFlags === undefined) {
				db.close();
				continue;
			}
			for (const row of db
				.prepare("SELECT key, definition FROM flags")
				.all() as { key: string; definition: string }[]) {
				db.prepare("UPDATE flags SET definition = ? WHERE key = ?").run(
					JSON.stringify({ ...JSON.parse(row.definition), rules: legacyRules }),
					row.key
				);
			}
			db.close();
		}

		const second = new Miniflare(opts);
		useDispose(second);
		const admin = await getAdmin(second);
		const evaluate = (plan: string) =>
			call(second, "getBooleanValue", ROLLOUT_FLAG.key, false, { plan });
		expect(await evaluate("PRO")).toBe(true);
		expect(await evaluate("pro")).toBe(false);
		expect(
			await admin.patchFlag(ROLLOUT_FLAG.key, { enabled: false })
		).toMatchObject({ enabled: false, rules: legacyRules });
		expect(
			await rejection(() =>
				admin.patchFlag(ROLLOUT_FLAG.key, { rules: legacyRules as never })
			)
		).toContain("without any clauses");
	});

	test("shares live persistent storage across instances", async ({
		expect,
	}) => {
		const persistence = await useTmp();
		const opts = { ...options(), resourcePersistencePath: persistence };
		const first = new Miniflare(opts);
		useDispose(first);
		const firstAdmin = await getAdmin(first);
		expect(await firstAdmin.listFlags()).toEqual([]);
		const second = new Miniflare(opts);
		useDispose(second);
		await (await getAdmin(second)).createFlag(BOOL_FLAG);
		expect(await firstAdmin.listFlags()).toEqual([
			expect.objectContaining({ key: BOOL_FLAG.key }),
		]);
	});

	test("reproduces seeded rollout buckets", async ({ expect }) => {
		const warnings: string[] = [];
		const mf = new Miniflare({
			...options(),
			handleStructuredLogs(log) {
				if (log.level === "warn") {
					warnings.push(log.message);
				}
			},
		});
		useDispose(mf);
		const admin = await getAdmin(mf);
		await admin.setAccountTag(ACCOUNT_TAG);
		await admin.createFlag(ROLLOUT_FLAG);
		for (const [targetingKey, bucket] of Object.entries(BUCKETS)) {
			expect(
				await call(mf, "getBooleanValue", ROLLOUT_FLAG.key, false, {
					targetingKey,
				})
			).toBe(bucket < 50);
		}
		expect(warnings).toEqual([]);
	});

	test("warns once for unseeded partial rollouts only", async ({ expect }) => {
		const warnings: string[] = [];
		const mf = new Miniflare({
			...options(),
			handleStructuredLogs(log) {
				if (log.level === "warn") {
					warnings.push(log.message);
				}
			},
		});
		useDispose(mf);
		const admin = await getAdmin(mf);
		await admin.createFlag(BOOL_FLAG);
		await call(mf, "getBooleanValue", BOOL_FLAG.key, false, { plan: "pro" });
		await admin.createFlag({
			...ROLLOUT_FLAG,
			key: "full_rollout",
			rules: [{ ...ROLLOUT_FLAG.rules[0], rollout: { percentage: 100 } }],
		});
		await call(mf, "getBooleanValue", "full_rollout", false, {
			targetingKey: "0",
		});
		expect(warnings).toEqual([]);
		await admin.createFlag(ROLLOUT_FLAG);
		for (const targetingKey of ["0", "1"]) {
			await call(mf, "getBooleanValue", ROLLOUT_FLAG.key, false, {
				targetingKey,
			});
		}
		expect(warnings).toEqual([
			"Flagship: flag 'rollout_test' has a percentage rollout, but the local flag store has no account tag, so its buckets will not match your remote app. Run `flagship flags pull` to seed the store.",
		]);
	});
});
