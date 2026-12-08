import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { describe, test } from "vitest";
import { usesCfCli } from "../config";

describe("usesCfCli", () => {
	runInTempDir();

	test.for(["cloudflare.config.ts", "cloudflare.config.json"])(
		"is true when the project has a %s file",
		(filename, { expect }) => {
			writeFileSync(join(process.cwd(), filename), "");

			expect(usesCfCli(process.cwd())).toBe(true);
		}
	);

	test("is false when the project has a Wrangler config file", ({ expect }) => {
		writeFileSync(join(process.cwd(), "wrangler.jsonc"), "{}");

		expect(usesCfCli(process.cwd())).toBe(false);
	});
});
