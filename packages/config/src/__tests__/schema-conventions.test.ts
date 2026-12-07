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
 * such a value. Keys are the property path without the schema's name.
 */
const EXTERNAL_IDENTIFIERS: Record<string, RegExp> = {
	alg: /^(ES|RS)256$/,
	"constraints.regions[]": /^[A-Z]+$/,
	ArtifactsEventTypeSchema: /^cf\.artifacts\.[a-z.]+$/,
};

/**
 * Transforms change a value's shape, which stops parsed output from being
 * valid input. `BindingSchema` is the only one: it dispatches to the known or
 * unsafe binding schema and returns that schema's output unchanged.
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

function collectFindings(): Finding[] {
	const findings: Finding[] = [];
	const seen = new Set<unknown>();

	function checkValues(values: unknown[], at: string) {
		// Drop the schema's name, so that an exception holds wherever the
		// field's schema is declared.
		const property = at.includes(".") ? at.slice(at.indexOf(".") + 1) : at;
		const external = EXTERNAL_IDENTIFIERS[property];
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

	function walk(schema: unknown, at: string) {
		const def = getDef(schema);
		if (def === undefined || seen.has(schema)) {
			return;
		}
		seen.add(schema);

		switch (def.type) {
			case "object":
				for (const [key, value] of Object.entries(
					def.shape as Record<string, unknown>
				)) {
					if (!CAMEL_CASE.test(key)) {
						findings.push({ kind: "key", at: `${at}.${key}` });
					}
					walk(value, `${at}.${key}`);
				}
				walk(def.catchall, at);
				break;
			case "union":
				// Members share the union's path so that an exception names the
				// field, not the member's position in the union.
				for (const option of def.options as unknown[]) {
					walk(option, at);
				}
				break;
			case "enum":
				checkValues(Object.values(def.entries as object), at);
				break;
			case "literal":
				checkValues(def.values as unknown[], at);
				break;
			case "default":
			case "prefault":
				findings.push({ kind: "default", at });
				walk(def.innerType, at);
				break;
			case "transform":
				if (!ALLOWED_TRANSFORMS.has(at)) {
					findings.push({ kind: "transform", at });
				}
				break;
			case "pipe":
				walk(def.in, at);
				walk(def.out, at);
				break;
			case "array":
				walk(def.element, `${at}[]`);
				break;
			case "record":
				walk(def.valueType, `${at}{}`);
				break;
			case "tuple":
				for (const item of def.items as unknown[]) {
					walk(item, `${at}[]`);
				}
				break;
			case "lazy":
				walk((def.getter as () => unknown)(), at);
				break;
			case "intersection":
				walk(def.left, at);
				walk(def.right, at);
				break;
			default:
				walk(def.innerType, at);
		}
	}

	for (const [name, schema] of Object.entries(schemas)) {
		walk(schema, name);
	}
	return findings;
}

describe("schema conventions", () => {
	const findings = collectFindings();
	const findingsOfKind = (kind: Finding["kind"]) =>
		findings.filter((finding) => finding.kind === kind).map(({ at }) => at);

	it("walks the exported schemas", ({ expect }) => {
		expect(getDef(schemas.CloudflareConfigSchema)).toBeDefined();
		expect(getDef(schemas.KnownBindingSchema)?.type).toBe("union");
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
