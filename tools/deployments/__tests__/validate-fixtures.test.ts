import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";
import { checkVitestExamples } from "../validate-fixtures";

describe("checkVitestExamples()", () => {
	let examplesDirectory: string;

	beforeEach(() => {
		examplesDirectory = mkdtempSync(join(tmpdir(), "vitest-examples-"));
	});

	afterEach(() => {
		// eslint-disable-next-line workers-sdk/no-direct-recursive-rm -- test cleanup
		rmSync(examplesDirectory, { recursive: true, force: true });
	});

	it("should report examples without a tsconfig.json", ({ expect }) => {
		mkdirSync(join(examplesDirectory, "kv"));
		writeFileSync(join(examplesDirectory, "kv/tsconfig.json"), "{}");
		mkdirSync(join(examplesDirectory, "queues"));
		mkdirSync(join(examplesDirectory, "node_modules"));
		mkdirSync(join(examplesDirectory, ".turbo"));
		writeFileSync(join(examplesDirectory, "vitest.config.ts"), "");

		expect(checkVitestExamples(examplesDirectory)).toEqual([
			'Vitest plugin example "queues" has no root tsconfig.json, so only files covered by a nested tsconfig.json are type checked. Add one, following the other examples.',
		]);
	});
});
