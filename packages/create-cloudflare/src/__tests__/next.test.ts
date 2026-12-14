import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { runFrameworkGenerator } from "frameworks/index";
import { describe, test, vi } from "vitest";
import next from "../../templates/next/c3";
import { createTestContext } from "./helpers";

vi.mock("frameworks/index", () => ({ runFrameworkGenerator: vi.fn() }));

describe("Next.js vinext generation", () => {
	runInTempDir();

	test.for([
		{ generatorVersion: "beta", expectedVersion: "^2.0.0" },
		{ generatorVersion: "^2.1.0", expectedVersion: "^2.1.0" },
	])(
		"uses a published Vite plugin version when the generator requests $generatorVersion",
		async ({ generatorVersion, expectedVersion }, { expect }) => {
			const ctx = createTestContext("next-app");
			ctx.project.path = resolve("next-app");
			ctx.args.variant = "vinext";
			ctx.template = next;
			mkdirSync(ctx.project.path);
			vi.mocked(runFrameworkGenerator).mockImplementation(async () => {
				writeFileSync(
					resolve(ctx.project.path, "package.json"),
					JSON.stringify({
						name: "next-app",
						version: "0.0.0",
						devDependencies: {
							"@cloudflare/vite-plugin": generatorVersion,
							vite: "^8.0.0",
						},
					})
				);
			});

			if (!next.generate) {
				throw new Error("The Next.js template must generate a project");
			}
			await next.generate(ctx);

			const packageJson = JSON.parse(
				readFileSync(resolve(ctx.project.path, "package.json"), "utf8")
			) as { devDependencies: Record<string, string> };
			expect(packageJson.devDependencies).toEqual({
				"@cloudflare/vite-plugin": expectedVersion,
				vite: "^8.0.0",
			});
		}
	);
});
