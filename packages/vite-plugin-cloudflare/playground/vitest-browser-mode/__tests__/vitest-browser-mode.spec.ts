import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import * as path from "node:path";
import { promisify } from "node:util";
import { test } from "vitest";
import { isBuild, rootDir } from "../../__test-utils__";

// Reference: https://github.com/cloudflare/workers-sdk/issues/14869
test.skipIf(isBuild)("runs Vitest in browser mode", async ({ expect }) => {
	const vitestCli = path.join(
		path.dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
		"vitest.mjs"
	);
	const { stdout } = await promisify(execFile)(
		process.execPath,
		[vitestCli, "run"],
		{
			cwd: rootDir,
			env: { ...process.env, NO_COLOR: "1" },
			timeout: 45_000,
		}
	);

	expect(stdout).toMatch(/Tests\s+1 passed/);
});
