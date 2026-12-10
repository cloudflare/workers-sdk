import dedent from "ts-dedent";
import { test } from "./helpers";

test("serves a Pages project's assets with buildPagesASSETSBinding()", async ({
	expect,
	seed,
	vitestRun,
}) => {
	await seed({
		"vitest.config.mts": dedent /* javascript */ `
			import path from "node:path";
			import { buildPagesASSETSBinding, cloudflareTest } from "@cloudflare/vitest-plugin";

			export default {
				plugins: [
					cloudflareTest({
						miniflare: {
							compatibilityDate: "2025-12-02",
							serviceBindings: {
								ASSETS: await buildPagesASSETSBinding(path.join(import.meta.dirname, "public")),
							},
						},
					}),
				],
			};
		`,
		"public/hello.txt": "Hello from assets",
		"index.test.ts": dedent /* javascript */ `
			import { env } from "cloudflare:workers";
			import { it } from "vitest";

			it("serves a file from the assets directory", async ({ expect }) => {
				const response = await env.ASSETS.fetch("http://example.com/hello.txt");
				expect(await response.text()).toBe("Hello from assets");
			});
		`,
	});

	const result = await vitestRun();

	await expect(result.exitCode).resolves.toBe(0);
	expect(result.stdout).toMatch("1 passed");
});
