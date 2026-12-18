import { resolve } from "node:path";
import {
	mockConsoleMethods,
	runInTempDir,
	seed,
} from "@cloudflare/workers-utils/test-helpers";
import { describe, it } from "vitest";
import { getDetailsForAutoConfig } from "../../src/details";
import { createMockContext } from "../helpers/mock-context";

function invocation(binary: string): string {
	return process.platform === "win32"
		? `"${process.execPath}" "${binary}"`
		: `'${binary.replaceAll("'", "'\\\\''")}'`;
}

describe("Vite tooling declared by the workspace package containing a nested Worker", () => {
	runInTempDir();
	mockConsoleMethods();
	const context = createMockContext();

	function installed(packageName: string, command?: string) {
		return {
			[`node_modules/${packageName}/package.json`]: JSON.stringify({
				name: packageName,
				version: packageName === "@cloudflare/vite-plugin" ? "2.0.0" : "8.1.0",
				...(command ? { bin: { [command]: "cli.js" } } : {}),
			}),
			...(command
				? { [`node_modules/${packageName}/cli.js`]: "#!/usr/bin/env node\n" }
				: {}),
		};
	}

	async function seedWorkspace(
		rootDevDependencies: Record<string, string>,
		memberDevDependencies: Record<string, string>
	) {
		await seed({
			"package.json": JSON.stringify({
				name: "root",
				workspaces: ["packages/*"],
				devDependencies: rootDevDependencies,
			}),
			"bun.lock": "",
			...installed("@cloudflare/vite-plugin"),
			...installed("vite", "vite"),
			...installed("vite-plus", "vp"),
			"packages/api/package.json": JSON.stringify({
				name: "api",
				devDependencies: memberDevDependencies,
			}),
			"packages/api/src/register/cloudflare.config.ts": "export default {};",
			"packages/api/src/register/vite.config.ts": `import { cloudflare } from '@cloudflare/vite-plugin';
export default { plugins: [cloudflare()] };`,
		});
	}

	it("uses the Vite plugin and runner the containing package declares", async ({
		expect,
	}) => {
		await seedWorkspace(
			{},
			{ "@cloudflare/vite-plugin": "^2.0.0", vite: "8.1.0" }
		);

		const details = await getDetailsForAutoConfig({
			projectPath: resolve("packages/api/src/register"),
			context,
		});

		expect(details.commandError).toBeUndefined();
		expect(details.buildCommand).toBe(
			`${invocation(resolve("node_modules/vite/cli.js"))} build`
		);
	});

	it("prefers the containing package's runner over the workspace root's", async ({
		expect,
	}) => {
		await seedWorkspace(
			{ "@cloudflare/vite-plugin": "^2.0.0", "vite-plus": "1.5.0" },
			{ vite: "8.1.0" }
		);

		const details = await getDetailsForAutoConfig({
			projectPath: resolve("packages/api/src/register"),
			context,
		});

		expect(details.commandError).toBeUndefined();
		expect(details.buildCommand).toBe(
			`${invocation(resolve("node_modules/vite/cli.js"))} build`
		);
	});

	it("does not opt a Worker without a Vite config into the containing package's Vite tooling", async ({
		expect,
	}) => {
		await seedWorkspace(
			{},
			{ "@cloudflare/vite-plugin": "^2.0.0", vite: "8.1.0" }
		);
		await seed({
			"packages/api/src/worker/cloudflare.config.ts": "export default {};",
		});

		const details = await getDetailsForAutoConfig({
			projectPath: resolve("packages/api/src/worker"),
			context,
		});

		expect(details.framework.id).not.toBe("vite");
		expect(details.buildCommand).toBeUndefined();
	});
});
