import {
	mockConsoleMethods,
	runInTempDir,
	seed,
} from "@cloudflare/workers-utils/test-helpers";
import { describe, it } from "vitest";
import { getDetailsForAutoConfig } from "../../../src/details";
import { detectFramework } from "../../../src/details/framework-detection";
import { createMockContext } from "../../helpers/mock-context";

// Mirrors the layout in https://github.com/cloudflare/workers-sdk/issues/17639:
// a pnpm workspace whose root is a Vite + Hono app (already configured with
// `cloudflare.config.ts`) and whose other packages are plain TypeScript packages.
async function seedConfiguredPnpmWorkspace(options: {
	cloudflareConfig: boolean;
}): Promise<void> {
	await seed({
		"package.json": JSON.stringify({
			name: "root",
			dependencies: { hono: "4.0.0" },
			devDependencies: { vite: "7.0.0", "@cloudflare/vite-plugin": "1.0.0" },
		}),
		"pnpm-workspace.yaml": "packages:\n  - .\n  - packages/*\n",
		"pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
		"vite.config.ts": "export default {};",
		...(options.cloudflareConfig
			? { "cloudflare.config.ts": "export default {};" }
			: {}),
		...Object.fromEntries(
			["cli", "core", "eval-harness", "migration-bench"].map((name) => [
				`packages/${name}/package.json`,
				JSON.stringify({
					name,
					devDependencies: { typescript: "^5.9.3" },
				}),
			])
		),
	});
}

describe("framework detection / pnpm workspace with plain TypeScript packages in CI", () => {
	runInTempDir();
	mockConsoleMethods();
	const ciContext = createMockContext({ isNonInteractiveOrCI: () => true });

	it("does not report plain TypeScript workspace packages as Hydrogen", async ({
		expect,
	}) => {
		await seedConfiguredPnpmWorkspace({ cloudflareConfig: false });

		const { detectedFramework } = await detectFramework(
			process.cwd(),
			ciContext
		);

		expect(detectedFramework.framework.id).not.toBe("hydrogen");
	});

	it("treats a project that already has a cloudflare.config.ts as configured instead of failing on multiple frameworks", async ({
		expect,
	}) => {
		await seedConfiguredPnpmWorkspace({ cloudflareConfig: true });

		const details = await getDetailsForAutoConfig({
			projectPath: process.cwd(),
			context: ciContext,
		});

		expect(details.configured).toBe(true);
	});
});
