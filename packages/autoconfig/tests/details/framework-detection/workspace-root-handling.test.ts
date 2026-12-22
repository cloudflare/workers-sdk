import { resolve } from "node:path";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { describe, it } from "vitest";
import { detectFramework } from "../../../src/details/framework-detection";
import { createMockContext } from "../../helpers/mock-context";

describe("detectFramework() / workspace root handling", () => {
	runInTempDir();
	const context = createMockContext();

	it("sets isWorkspaceRoot to false for regular (non-monorepo) projects", async ({
		expect,
	}) => {
		await seed({
			"package.json": JSON.stringify({ name: "my-app" }),
			"package-lock.json": JSON.stringify({ lockfileVersion: 3 }),
		});

		const result = await detectFramework(process.cwd(), context);

		expect(result.isWorkspaceRoot).toBe(false);
	});

	it("sets isWorkspaceRoot to true when the workspace root is itself a workspace package", async ({
		expect,
	}) => {
		await seed({
			"pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n  - '.'\n",
			"package.json": JSON.stringify({
				name: "my-workspace",
				workspaces: ["packages/*", "."],
			}),
			"packages/my-app/package.json": JSON.stringify({ name: "my-app" }),
		});

		const result = await detectFramework(process.cwd(), context);

		expect(result.isWorkspaceRoot).toBe(true);
	});

	it("only considers the root application's frameworks when the workspace root is itself a workspace package", async ({
		expect,
	}) => {
		await seed({
			"pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n  - '.'\n",
			"pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
			"package.json": JSON.stringify({
				name: "my-app",
				dependencies: { astro: "5.0.0" },
			}),
			"packages/site/package.json": JSON.stringify({
				name: "site",
				dependencies: { next: "15.0.0" },
			}),
			"packages/utils/package.json": JSON.stringify({
				name: "utils",
				devDependencies: { typescript: "5.0.0" },
			}),
		});

		const result = await detectFramework(
			process.cwd(),
			createMockContext({ isNonInteractiveOrCI: () => true })
		);

		expect(result.isWorkspaceRoot).toBe(true);
		expect(result.detectedFramework.framework.id).toBe("astro");
	});

	it("matches the workspace packages against the workspace root rather than the working directory", async ({
		expect,
	}) => {
		await seed({
			"app/pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n  - '.'\n",
			"app/pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
			"app/package.json": JSON.stringify({
				name: "my-app",
				dependencies: { astro: "5.0.0" },
			}),
			"app/packages/site/package.json": JSON.stringify({
				name: "site",
				dependencies: { next: "15.0.0" },
			}),
		});

		const result = await detectFramework(
			resolve("app"),
			createMockContext({ isNonInteractiveOrCI: () => true })
		);

		expect(result.isWorkspaceRoot).toBe(true);
		expect(result.detectedFramework.framework.id).toBe("astro");
	});

	it("keeps TanStack Start commands when pnpm lists the root as the only workspace package", async ({
		expect,
	}) => {
		await seed({
			"pnpm-workspace.yaml": "packages: ['.']\n",
			"pnpm-lock.yaml": "",
			"package.json": JSON.stringify({
				name: "start-app",
				dependencies: { "@tanstack/react-start": "1.170.1" },
				scripts: { build: "vite build", dev: "vite dev" },
			}),
		});

		const result = await detectFramework(process.cwd(), context);

		expect(result.detectedFramework).toMatchObject({
			framework: { id: "tanstack-start" },
			buildCommand: "vite build",
			devCommand: "vite dev",
		});
	});

	it("throws UserError when run from a workspace root that does not include the root as a package", async ({
		expect,
	}) => {
		await seed({
			"pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
			"package.json": JSON.stringify({
				name: "my-workspace",
				workspaces: ["packages/*"],
			}),
			"packages/my-app/package.json": JSON.stringify({ name: "my-app" }),
			"packages/my-app/index.html": "<h1>Hello World</h1>",
		});

		await expect(
			detectFramework(process.cwd(), context)
		).rejects.toThrowErrorMatchingInlineSnapshot(
			`[Error: The Cloudflare application detection logic has been run in the root of a workspace instead of targeting a specific project. Change your working directory to one of the applications in the workspace and try again.]`
		);
	});
});
