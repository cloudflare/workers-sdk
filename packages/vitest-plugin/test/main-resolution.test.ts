import dedent from "ts-dedent";
import { test, vitestConfig } from "./helpers";

test(
	"resolves a package in the `main` field of a Wrangler configuration file",
	{ timeout: 45_000 },
	async ({ expect, seed, vitestRun }) => {
		await seed({
			"vitest.config.mts": vitestConfig({
				wrangler: { configPath: "./wrangler.jsonc" },
			}),
			"wrangler.jsonc": JSON.stringify({
				name: "package-main",
				main: "@demo/framework/server-entry",
			}),
			"node_modules/@demo/framework/package.json": JSON.stringify({
				name: "@demo/framework",
				type: "module",
				exports: { "./server-entry": "./dist/server.js" },
			}),
			"node_modules/@demo/framework/dist/server.js": dedent`
			import { WorkerEntrypoint } from "cloudflare:workers";
			export class Greeter extends WorkerEntrypoint {
				greet() {
					return "hello from a named export";
				}
			}
			export default {
				fetch() {
					return new Response("hello from the package");
				},
			};
		`,
			"index.test.ts": dedent`
			import { SELF } from "cloudflare:test";
			import { exports } from "cloudflare:workers";
			import { it } from "vitest";

			it("runs the package's Worker", async ({ expect }) => {
				const response = await SELF.fetch("https://example.com");
				expect(await response.text()).toBe("hello from the package");
				expect(await exports.Greeter.greet()).toBe("hello from a named export");
			});
		`,
		});
		const result = await vitestRun();
		expect(await result.exitCode).toBe(0);
	}
);

test(
	"reports main resolution errors only in tests that load main",
	{ timeout: 45_000 },
	async ({ expect, seed, vitestRun }) => {
		await seed({
			"vitest.config.mts": dedent`
			import { cloudflareTest } from "@cloudflare/vitest-plugin";
			export default {
				plugins: [
					{
						name: "broken-worker",
						enforce: "pre",
						resolveId(id) {
							if (id.endsWith("/broken.ts")) {
								throw new Error("plugin boom");
							}
						},
					},
					cloudflareTest({
						main: "broken.ts",
						miniflare: {
							compatibilityDate: "2025-12-02",
							compatibilityFlags: ["nodejs_compat"],
						},
					}),
				],
			};
		`,
			"broken.ts": `export default { fetch: () => new Response("broken") };`,
			"index.test.ts": dedent`
			import { env } from "cloudflare:test";
			import { it } from "vitest";
			it("loads main", ({ expect }) => expect(env).toBeDefined());
		`,
			"plain.test.ts": dedent`
			import { env } from "cloudflare:workers";
			import { it } from "vitest";
			it("runs without main", ({ expect }) => expect(env).toBeDefined());
		`,
		});
		const result = await vitestRun();
		expect(await result.exitCode).toBe(1);
		expect(result.stdout).toMatch(/Tests\s+1 passed/);
		expect(result.stderr).toContain("Error: plugin boom");
	}
);
