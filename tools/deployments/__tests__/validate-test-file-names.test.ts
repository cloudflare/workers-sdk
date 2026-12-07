import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";
import { validateTestFileNames } from "../validate-test-file-names";

describe("validateTestFileNames()", () => {
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "test-file-names-"));
	});

	afterEach(() => {
		// eslint-disable-next-line workers-sdk/no-direct-recursive-rm -- test cleanup
		rmSync(root, { recursive: true, force: true });
	});

	function seed(...files: string[]) {
		for (const file of files) {
			mkdirSync(dirname(join(root, file)), { recursive: true });
			writeFileSync(join(root, file), "");
		}
	}

	it("should accept the suffix each package's Vitest configuration includes", ({
		expect,
	}) => {
		seed(
			"packages/miniflare/test/plugins/kv/index.spec.ts",
			"packages/vite-plugin-cloudflare/src/__tests__/build.spec.ts",
			"packages/vite-plugin-cloudflare/e2e/basic.test.ts",
			"packages/vite-plugin-cloudflare/e2e/helpers/__tests__/util.spec.ts",
			"packages/wrangler/src/__tests__/deploy.test.ts",
			"packages/wrangler/src/__tests__/dialog.test.tsx",
			"packages/wrangler/templates/__tests__/pages-dev-util.test.ts",
			"packages/wrangler/e2e/dev.test.ts"
		);
		expect(validateTestFileNames(root)).toEqual([]);
	});

	it("should report test files that would never be run", ({ expect }) => {
		seed(
			"packages/miniflare/test/plugins/kv/index.test.ts",
			"packages/vite-plugin-cloudflare/src/__tests__/build.test.ts",
			"packages/vite-plugin-cloudflare/playground/basic/__tests__/basic.test.ts",
			"packages/vite-plugin-cloudflare/e2e/basic.spec.ts",
			"packages/vite-plugin-cloudflare/e2e/nested/flow.spec.ts",
			"packages/vite-plugin-cloudflare/e2e/helpers/__tests__/util.spec.tsx",
			"packages/wrangler/src/__tests__/deploy.spec.ts",
			"packages/wrangler/src/__tests__/dialog.spec.tsx",
			"packages/wrangler/templates/__tests__/pages-dev-util.spec.ts",
			"packages/wrangler/e2e/dev.spec.ts",
			"packages/wrangler/node_modules/dep/src/ignored.spec.ts"
		);
		expect(validateTestFileNames(root)).toEqual([
			'"packages/miniflare/test/plugins/kv/index.test.ts" will not be run. Test files here must end in ".spec.ts".',
			'"packages/vite-plugin-cloudflare/playground/basic/__tests__/basic.test.ts" will not be run. Test files here must end in ".spec.ts".',
			'"packages/vite-plugin-cloudflare/src/__tests__/build.test.ts" will not be run. Test files here must end in ".spec.ts".',
			'"packages/vite-plugin-cloudflare/e2e/basic.spec.ts" will not be run. Test files here must end in ".test.ts".',
			'"packages/vite-plugin-cloudflare/e2e/helpers/__tests__/util.spec.tsx" will not be run. Test files here must end in ".test.ts".',
			'"packages/vite-plugin-cloudflare/e2e/nested/flow.spec.ts" will not be run. Test files here must end in ".test.ts".',
			'"packages/wrangler/src/__tests__/deploy.spec.ts" will not be run. Test files here must end in ".test.ts" or ".test.tsx".',
			'"packages/wrangler/src/__tests__/dialog.spec.tsx" will not be run. Test files here must end in ".test.ts" or ".test.tsx".',
			'"packages/wrangler/templates/__tests__/pages-dev-util.spec.ts" will not be run. Test files here must end in ".test.ts" or ".test.tsx".',
			'"packages/wrangler/e2e/dev.spec.ts" will not be run. Test files here must end in ".test.ts".',
		]);
	});

	it("should find nothing to report in this repository", ({ expect }) => {
		expect(validateTestFileNames(resolve(__dirname, "../../.."))).toEqual([]);
	});
});
