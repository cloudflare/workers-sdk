import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createGenerator } from "ts-json-schema-generator";
import type { Config, Schema } from "ts-json-schema-generator";

const config: Config = {
	path: join(import.meta.dirname, "../../workers-utils/src/config/config.ts"),
	tsconfig: join(import.meta.dirname, "../../workers-utils/tsconfig.json"),
	type: "RawConfig",
	skipTypeCheck: true,
	markdownDescription: true,
};

function applyFormattingRules({ $ref, ...schema }: Schema) {
	// `allowTrailingCommas` is a VS Code extension to JSON Schema. In draft-07 a
	// `$ref` overrides its sibling keywords, so editors discard `allowTrailingCommas`
	// when it sits next to the root `$ref`, and every trailing comma in a
	// `wrangler.jsonc` is reported as `jsonc(519)`. Moving the reference into an
	// `allOf` keeps both.
	return {
		...schema,
		allowTrailingCommas: true,
		...($ref === undefined ? {} : { allOf: [{ $ref }] }),
	};
}

type Definitions = NonNullable<Schema["definitions"]>;

/** The definitions of unions keyed on `provider`, which must be rewritten. */
const PROVIDER_UNIONS = ["FederatedCredential"];

/**
 * Rewrites each union keyed on `provider` from the generator's `anyOf` into
 * one `if`/`then` branch per provider. With `anyOf`, editors offer every
 * branch's fields; with `if`/`then`, only the chosen provider's.
 *
 * @param definitions - The schema's definitions, rewritten in place
 */
function discriminateProviderUnions(definitions: Definitions) {
	for (const name of PROVIDER_UNIONS) {
		const definition = definitions[name];
		if (typeof definition !== "object") {
			throw new Error(`${name} is missing from the generated schema`);
		}
		const { anyOf, ...union } = definition;
		const branches = (anyOf ?? []).map((branch) => {
			const ref = typeof branch === "object" ? branch.$ref : undefined;
			const target = definitions[ref?.replace("#/definitions/", "") ?? ""];
			const provider =
				typeof target === "object" ? target.properties?.provider : undefined;
			const value = typeof provider === "object" ? provider.const : undefined;
			if (ref === undefined || typeof value !== "string") {
				// Fail the build rather than ship a schema that checks nothing.
				throw new Error(
					`${name} is no longer a union of $refs keyed on "provider"; update generate-json-schema.mts`
				);
			}
			return { ref, provider: value };
		});
		if (branches.length === 0) {
			throw new Error(`${name} is no longer a union in the generated schema`);
		}
		definitions[name] = {
			...union,
			type: "object",
			properties: {
				provider: {
					type: "string",
					enum: branches.map((branch) => branch.provider),
				},
			},
			required: ["provider"],
			allOf: branches.map((branch) => ({
				if: {
					properties: { provider: { const: branch.provider } },
					required: ["provider"],
				},
				then: { $ref: branch.ref },
			})),
		};
	}
}

const generated = createGenerator(config).createSchema(config.type);
discriminateProviderUnions(generated.definitions ?? {});
const schema = applyFormattingRules(generated);

// Wrangler's tests read the schema while, in a run that also builds Wrangler,
// the build regenerates it. Renaming a complete file over it means a reader
// never sees a partial write.
const schemaPath = join(import.meta.dirname, "../config-schema.json");
const tempPath = `${schemaPath}.${process.pid}.tmp`;
writeFileSync(tempPath, JSON.stringify(schema, null, 2));
renameSync(tempPath, schemaPath);
