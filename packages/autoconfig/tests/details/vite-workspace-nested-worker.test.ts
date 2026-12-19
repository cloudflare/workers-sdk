import { resolve } from "node:path";
import {
	mockConsoleMethods,
	runInTempDir,
	seed,
} from "@cloudflare/workers-utils/test-helpers";
import { describe, it } from "vitest";
import { getDetailsForAutoConfig } from "../../src/details";
import { createMockContext } from "../helpers/mock-context";

describe("Vite tooling for a Worker nested in a workspace package", () => {
	runInTempDir();
	mockConsoleMethods();
	const context = createMockContext();

	const viteBinary = () => resolve("node_modules/vite/custom cli.js");

	async function seedWorkspace() {
		await seed({
			"package.json": JSON.stringify({
				name: "root",
				workspaces: ["packages/*"],
				devDependencies: {
					"@cloudflare/vite-plugin": "^2.0.0",
					vite: "8.1.0",
				},
			}),
			"bun.lock": "",
			"node_modules/@cloudflare/vite-plugin/package.json": JSON.stringify({
				name: "@cloudflare/vite-plugin",
				version: "2.0.0",
			}),
			"node_modules/vite/package.json": JSON.stringify({
				name: "vite",
				version: "8.1.0",
				bin: { vite: "custom cli.js" },
			}),
			"node_modules/vite/custom cli.js": "#!/usr/bin/env node\n",
			"packages/api/package.json": JSON.stringify({ name: "api" }),
			"packages/api/src/register/cloudflare.config.ts": "export default {};",
			"packages/api/src/register/vite.config.ts": `import { cloudflare } from '@cloudflare/vite-plugin';
export default { plugins: [cloudflare()] };`,
		});
	}

	it("resolves the workspace's Vite tooling from a Worker directory below a workspace member", async ({
		expect,
	}) => {
		await seedWorkspace();
		const projectPath = resolve("packages/api/src/register");

		const details = await getDetailsForAutoConfig({ projectPath, context });

		expect(details).toMatchObject({
			configured: true,
			projectPath,
			packageManager: { type: "bun" },
			workspaceRoot: process.cwd(),
			commandError: undefined,
		});
		expect(details.buildCommand).toContain(viteBinary());
		expect(details.buildCommand).toMatch(/ build$/);
		expect(details.nodeModulesPaths).toContain(resolve("node_modules"));
	});

	it("does not opt a directory below a sibling workspace member into Vite", async ({
		expect,
	}) => {
		await seedWorkspace();
		await seed({
			"packages/other/package.json": JSON.stringify({ name: "other" }),
			"packages/other/src/worker/cloudflare.config.ts": "export default {};",
		});

		const details = await getDetailsForAutoConfig({
			projectPath: resolve("packages/other/src/worker"),
			context,
		});

		expect(details.buildCommand).toBeUndefined();
	});

	it("does not use a parent install outside a workspace member", async ({
		expect,
	}) => {
		await seedWorkspace();
		await seed({
			"scripts/worker/cloudflare.config.ts": "export default {};",
			"scripts/worker/vite.config.ts": `import { cloudflare } from '@cloudflare/vite-plugin';
export default { plugins: [cloudflare()] };`,
		});

		const details = await getDetailsForAutoConfig({
			projectPath: resolve("scripts/worker"),
			context,
		});

		expect(details.buildCommand).toBeUndefined();
	});
});
