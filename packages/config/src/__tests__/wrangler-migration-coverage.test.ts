import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, it } from "vitest";
import { bindings } from "../bindings";

const MIGRATION_DIRECTORY = path.join(
	__dirname,
	"../../../autoconfig/src/wrangler-config"
);

/**
 * The migration writes helper calls into generated source, so it names each
 * helper in a string literal such as `"bindings.kv"`. Collects those names
 * from the syntax tree rather than the text, so that a helper mentioned in a
 * comment, or inside a longer string, does not count.
 */
function collectHelpers(node: ts.Node, helpers: Set<string>) {
	if (ts.isStringLiteralLike(node)) {
		const helper = /^bindings\.(\w+)$/.exec(node.text)?.[1];
		if (helper !== undefined) {
			helpers.add(helper);
		}
	}
	ts.forEachChild(node, (child) => collectHelpers(child, helpers));
}

describe("Wrangler migration coverage", () => {
	it("can produce every binding that this package defines", ({ expect }) => {
		const migrated = new Set<string>();
		for (const file of readdirSync(MIGRATION_DIRECTORY)) {
			if (file.endsWith(".ts")) {
				const source = readFileSync(
					path.join(MIGRATION_DIRECTORY, file),
					"utf8"
				);
				collectHelpers(
					ts.createSourceFile(file, source, ts.ScriptTarget.Latest),
					migrated
				);
			}
		}

		// A binding added here without a migration leaves its Wrangler field
		// reported as unsupported, or silently dropped, when a project migrates.
		const unmigrated = Object.keys(bindings).filter(
			(helper) => !migrated.has(helper)
		);

		expect(
			unmigrated,
			"Migrate the Wrangler field for each of these `bindings` helpers in packages/autoconfig/src/wrangler-config"
		).toEqual([]);
	});
});
