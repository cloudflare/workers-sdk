import { describe, it } from "vitest";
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
	const seen = new Set<unknown>();
	// A schema is visited once, by whichever path reaches it first, so an
	// exception cannot depend on the whole path. It is found by the end of the
	// path or by the exported schema the value belongs to.
	const exportNames = new Map(exported.map(([name, schema]) => [schema, name]));

	function checkValues(values: unknown[], at: string, owner: string) {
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
				findings.push({ kind: "value", at: `${at} = "${value}"` });
			}
		}
	}

	function checkKeys(keys: unknown[], at: string) {
		for (const key of keys) {
			if (typeof key === "string" && !CAMEL_CASE.test(key)) {
				findings.push({ kind: "key", at: `${at}.${key}` });
			}
		}
	}

	function walk(schema: unknown, at: string, parentOwner: string) {
		const def = getDef(schema);
		if (def === undefined || seen.has(schema)) {
			return;
		}
		seen.add(schema);
		// The exported schema this one belongs to: itself if it is exported.
		const owner = exportNames.get(schema) ?? parentOwner;

		switch (def.type) {
			case "object":
				checkKeys(Object.keys(def.shape as object), at);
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
				checkValues(Object.values(def.entries as object), at, owner);
				break;
			case "literal":
				checkValues(def.values as unknown[], at, owner);
				break;
			case "default":
			case "prefault":
				findings.push({ kind: "default", at });
				walk(def.innerType, at, owner);
				break;
			case "transform":
				if (!ALLOWED_TRANSFORMS.has(owner)) {
					findings.push({ kind: "transform", at });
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
					checkKeys(Object.values(keyDef.entries as object), at);
				} else if (keyDef?.type === "literal") {
					checkKeys(keyDef.values as unknown[], at);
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
