import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "vitest";
import { bindings } from "../bindings";

const MIGRATION_DIRECTORY = path.join(
	__dirname,
	"../../../autoconfig/src/wrangler-config"
);

describe("Wrangler migration coverage", () => {
	it("can produce every binding that this package defines", ({ expect }) => {
		const source = readdirSync(MIGRATION_DIRECTORY)
			.filter((file) => file.endsWith(".ts"))
			.map((file) => readFileSync(path.join(MIGRATION_DIRECTORY, file), "utf8"))
			.join("\n")
			// A helper that is only named in a comment is not migrated.
			.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "");

		// A binding added here without a migration leaves its Wrangler field
		// reported as unsupported, or silently dropped, when a project migrates.
		const unmigrated = Object.keys(bindings).filter(
			(helper) => !new RegExp(`\\bbindings\\.${helper}\\b`).test(source)
		);

		expect(
			unmigrated,
			"Migrate the Wrangler field for each of these `bindings` helpers in packages/autoconfig/src/wrangler-config"
		).toEqual([]);
	});
});
