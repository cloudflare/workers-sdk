import { describe, it } from "vitest";
import * as z from "zod";
import { bindings } from "../bindings";
import * as schemas from "../schema";
import { triggers } from "../triggers";

/**
 * Structural conventions that every schema in this package must follow. They
 * are checked by walking the exported Zod schemas, so a new field cannot break
 * them without this file being changed in the same review.
 */

type SchemaDef = { type: string } & Record<string, unknown>;

type Finding = { kind: "key" | "value" | "default" | "transform"; at: string };

const CAMEL_CASE = /^[a-z][a-zA-Z0-9]*$/;
const KEBAB_CASE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * String values that are identifiers defined outside this format (a JOSE
 * algorithm, a platform region code, an event name) keep their upstream
 * spelling instead of kebab-case. Add the field here rather than respelling
 * such a value. A key is either the end of a property path (`alg` covers
 * every `alg` field) or the name of the exported schema that holds the value.
 */
const EXTERNAL_IDENTIFIERS: Record<string, RegExp> = {
	alg: /^(ES|RS)256$/,
	"constraints.regions[]": /^[A-Z]+$/,
	ArtifactsEventTypeSchema: /^cf\.artifacts\.[a-z.]+$/,
};

/**
 * Transforms change a value's shape, which stops parsed output from being
 * valid input. `BindingSchema` is the only one: it dispatches to the known or
 * unsafe binding schema and returns that schema's output unchanged. Entries
 * name the exported schema that holds the transform.
 */
const ALLOWED_TRANSFORMS = new Set(["BindingSchema"]);

function getDef(schema: unknown): SchemaDef | undefined {
	if (typeof schema !== "object" || schema === null || !("_zod" in schema)) {
		return undefined;
	}
	const internals = schema._zod;
	if (
		typeof internals !== "object" ||
		internals === null ||
		!("def" in internals)
	) {
		return undefined;
	}
	return internals.def as SchemaDef;
}

function collectFindings(
	exported: [name: string, schema: unknown][]
): Finding[] {
	const findings: Finding[] = [];
	// A shared schema is checked on every path that reaches it, because an
	// exception for one field must not cover the other fields that use the same
	// schema. Only a schema that contains itself is skipped.
	const ancestors = new Set<unknown>();
	// Each problem is reported once, at the first path that fails, so the walk
	// order decides at most which path a finding names.
	const reported = new Map<unknown, Set<string>>();
	const exportNames = new Map(exported.map(([name, schema]) => [schema, name]));

	function report(
		kind: Finding["kind"],
		schema: unknown,
		detail: string,
		at: string
	) {
		const details = reported.get(schema) ?? new Set<string>();
		reported.set(schema, details);
		if (!details.has(`${kind} ${detail}`)) {
			details.add(`${kind} ${detail}`);
			findings.push({ kind, at });
		}
	}

	function checkValues(
		schema: unknown,
		values: unknown[],
		at: string,
		owner: string
	) {
		const external =
			EXTERNAL_IDENTIFIERS[owner] ??
			Object.entries(EXTERNAL_IDENTIFIERS).find(
				([key]) => at === key || at.endsWith(`.${key}`)
			)?.[1];
		for (const value of values) {
			if (
				typeof value === "string" &&
				!KEBAB_CASE.test(value) &&
				!external?.test(value)
			) {
				report("value", schema, value, `${at} = "${value}"`);
			}
		}
	}

	function checkKeys(schema: unknown, keys: unknown[], at: string) {
		for (const key of keys) {
			if (typeof key === "string" && !CAMEL_CASE.test(key)) {
				report("key", schema, key, `${at}.${key}`);
			}
		}
	}

	function walk(schema: unknown, at: string, parentOwner: string) {
		const def = getDef(schema);
		if (def === undefined || ancestors.has(schema)) {
			return;
		}
		ancestors.add(schema);
		// The exported schema this one belongs to: itself if it is exported.
		const owner = exportNames.get(schema) ?? parentOwner;

		switch (def.type) {
			case "object":
				checkKeys(schema, Object.keys(def.shape as object), at);
				for (const [key, value] of Object.entries(
					def.shape as Record<string, unknown>
				)) {
					walk(value, `${at}.${key}`, owner);
				}
				walk(def.catchall, at, owner);
				break;
			case "union":
				// Members share the union's path so that an exception names the
				// field, not the member's position in the union.
				for (const option of def.options as unknown[]) {
					walk(option, at, owner);
				}
				break;
			case "enum":
				checkValues(schema, Object.values(def.entries as object), at, owner);
				break;
			case "literal":
				checkValues(schema, def.values as unknown[], at, owner);
				break;
			case "default":
			case "prefault":
				report("default", schema, "", at);
				walk(def.innerType, at, owner);
				break;
			case "transform":
				if (!ALLOWED_TRANSFORMS.has(owner)) {
					report("transform", schema, "", at);
				}
				break;
			case "pipe":
				walk(def.in, at, owner);
				walk(def.out, at, owner);
				break;
			case "array":
				walk(def.element, `${at}[]`, owner);
				break;
			case "record": {
				// An enumerated key type names property keys, not values.
				const keyDef = getDef(def.keyType);
				if (keyDef?.type === "enum") {
					checkKeys(schema, Object.values(keyDef.entries as object), at);
				} else if (keyDef?.type === "literal") {
					checkKeys(schema, keyDef.values as unknown[], at);
				}
				walk(def.valueType, `${at}{}`, owner);
				break;
			}
			case "tuple":
				for (const item of def.items as unknown[]) {
					walk(item, `${at}[]`, owner);
				}
				walk(def.rest, `${at}[]`, owner);
				break;
			case "lazy":
				walk((def.getter as () => unknown)(), at, owner);
				break;
			case "intersection":
				walk(def.left, at, owner);
				walk(def.right, at, owner);
				break;
			default:
				walk(def.innerType, at, owner);
		}
		ancestors.delete(schema);
	}

	for (const [name, schema] of exported) {
		walk(schema, name, name);
	}
	return findings;
}

describe("schema conventions", () => {
	const findings = collectFindings(Object.entries(schemas));
	const findingsOfKind = (kind: Finding["kind"]) =>
		findings.filter((finding) => finding.kind === kind).map(({ at }) => at);

	it("walks the exported schemas", ({ expect }) => {
		expect(getDef(schemas.CloudflareConfigSchema)).toBeDefined();
		expect(getDef(schemas.KnownBindingSchema)?.type).toBe("union");
	});

	it("applies exceptions whatever order the schemas are walked in", ({
		expect,
	}) => {
		expect(collectFindings(Object.entries(schemas).reverse())).toEqual([]);
	});

	it("checks a shared schema on every field that uses it", ({ expect }) => {
		const algorithm = z.enum(["ES256", "RS256"]);
		const exported: [string, unknown][] = [
			["KeySchema", z.object({ alg: algorithm })],
			["OtherSchema", z.object({ mode: algorithm })],
		];
		const expected = [
			{ kind: "value", at: 'OtherSchema.mode = "ES256"' },
			{ kind: "value", at: 'OtherSchema.mode = "RS256"' },
		];

		expect(collectFindings(exported)).toEqual(expected);
		expect(collectFindings([...exported].reverse())).toEqual(expected);
	});

	it("uses camelCase for property keys", ({ expect }) => {
		expect(findingsOfKind("key")).toEqual([]);
	});

	it("uses kebab-case for string enum and literal values", ({ expect }) => {
		expect(
			findingsOfKind("value"),
			"Use kebab-case, or list the field in EXTERNAL_IDENTIFIERS if the value is an identifier defined outside this format"
		).toEqual([]);
	});

	it("does not set defaults, so omitted fields stay omitted", ({ expect }) => {
		expect(findingsOfKind("default")).toEqual([]);
	});

	it("does not transform values, so parsed output stays valid input", ({
		expect,
	}) => {
		expect(findingsOfKind("transform")).toEqual([]);
	});
});

describe("helper conventions", () => {
	const toKebabCase = (name: string) =>
		name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

	/** Calls each helper with empty options and returns the `type` it produces. */
	function getHelperTypes(helpers: object): [name: string, type: unknown][] {
		return Object.entries(helpers).map(([name, helper]) => [
			name,
			(helper as (options: object) => { type?: unknown })({}).type,
		]);
	}

	it("names each helper after the `type` it produces", ({ expect }) => {
		for (const [name, type] of [
			...getHelperTypes(bindings),
			...getHelperTypes(triggers),
		]) {
			expect(type, `helper "${name}"`).toBe(toKebabCase(name));
		}
	});

	it("has a `bindings` helper for every binding type in the schema", ({
		expect,
	}) => {
		const options = getDef(schemas.KnownBindingSchema)?.options;
		const schemaTypes = ((options ?? []) as unknown[]).flatMap((option) => {
			const shape = getDef(option)?.shape as Record<string, unknown>;
			return getDef(shape.type)?.values as unknown[];
		});
		const helperTypes = getHelperTypes(bindings).map(([, type]) => type);

		expect(schemaTypes.length).toBeGreaterThan(0);
		expect(new Set(schemaTypes)).toEqual(new Set(helperTypes));
	});
});
