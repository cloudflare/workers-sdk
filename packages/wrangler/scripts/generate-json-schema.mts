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

const schema = applyFormattingRules(
	createGenerator(config).createSchema(config.type)
);

// Wrangler's tests read the schema while, in a run that also builds Wrangler,
// the build regenerates it. Renaming a complete file over it means a reader
// never sees a partial write.
const schemaPath = join(import.meta.dirname, "../config-schema.json");
const tempPath = `${schemaPath}.${process.pid}.tmp`;
writeFileSync(tempPath, JSON.stringify(schema, null, 2));
renameSync(tempPath, schemaPath);
