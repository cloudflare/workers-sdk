import { resolve } from "node:path";
import { globSync } from "tinyglobby";

/**
 * Each Vitest configuration only includes one test file suffix. A test file
 * that uses the other suffix is never collected, so it passes CI without
 * running. Each entry lists the files that would be skipped that way.
 */
const SKIPPED_TEST_FILES: { patterns: string[]; expectedSuffixes: string[] }[] =
	[
		{
			patterns: ["packages/miniflare/test/**/*.test.{ts,tsx,mts}"],
			expectedSuffixes: [".spec.ts"],
		},
		{
			patterns: [
				"packages/vite-plugin-cloudflare/src/**/__tests__/**/*.test.{ts,tsx,mts}",
				"packages/vite-plugin-cloudflare/playground/**/__tests__/**/*.test.{ts,tsx,mts}",
			],
			expectedSuffixes: [".spec.ts"],
		},
		{
			// The standalone end-to-end suite has its own configuration, which uses
			// the opposite suffix to the package's unit and playground suites.
			patterns: [
				"packages/vite-plugin-cloudflare/e2e/**/*.spec.{ts,tsx,mts}",
				// The unit suite collects `.spec.ts` in `__tests__` anywhere in the package.
				"!packages/vite-plugin-cloudflare/e2e/**/__tests__/**/*.spec.ts",
			],
			expectedSuffixes: [".test.ts"],
		},
		{
			patterns: [
				"packages/wrangler/src/**/*.spec.{ts,tsx,mts}",
				"packages/wrangler/templates/**/__tests__/**/*.spec.{ts,tsx,mts}",
			],
			expectedSuffixes: [".test.ts", ".test.tsx"],
		},
		{
			patterns: ["packages/wrangler/e2e/**/*.spec.{ts,tsx,mts}"],
			expectedSuffixes: [".test.ts"],
		},
	];

if (import.meta.main) {
	const errors = validateTestFileNames(resolve(import.meta.dirname, "../.."));
	if (errors.length > 0) {
		console.error("::error::Test file names:" + errors.map((e) => `\n- ${e}`));
		process.exit(1);
	}
}

/**
 * Find test files whose suffix means their package's Vitest configuration
 * will never run them.
 *
 * @param root The root directory of the monorepo.
 * @returns A message for each test file that would be skipped.
 */
export function validateTestFileNames(root: string): string[] {
	const errors: string[] = [];
	for (const { patterns, expectedSuffixes } of SKIPPED_TEST_FILES) {
		const expected = expectedSuffixes
			.map((suffix) => `"${suffix}"`)
			.join(" or ");
		const files = globSync(patterns, {
			cwd: root,
			ignore: ["**/node_modules/**"],
		});
		for (const file of files.sort()) {
			errors.push(
				`"${file}" will not be run. Test files here must end in ${expected}.`
			);
		}
	}
	return errors;
}
