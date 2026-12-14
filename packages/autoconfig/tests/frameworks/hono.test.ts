import { readFileSync, rmSync } from "node:fs";
import * as cliPackages from "@cloudflare/cli-shared-helpers/packages";
import { NpmPackageManager } from "@cloudflare/workers-utils";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, it, vi } from "vitest";
import { Hono } from "../../src/frameworks/hono";
import { installCloudflareVitePlugin } from "../../src/frameworks/utils/vite-plugin";
import { createMockContext } from "../helpers/mock-context";

vi.mock("../../src/frameworks/utils/vite-plugin", () => ({
	installCloudflareVitePlugin: vi.fn(),
}));

const HONO_APP = `import { Hono } from "hono";

const app = new Hono();

export default app;
`;

function configure(options: { dryRun?: boolean; main?: string } = {}) {
	return new Hono({ id: "hono", name: "Hono" }).configure({
		target: "cf",
		projectPath: process.cwd(),
		outputDir: "dist",
		workerName: "my-hono-app",
		dryRun: options.dryRun ?? false,
		packageManager: NpmPackageManager,
		isWorkspaceRoot: false,
		context: createMockContext(),
		wranglerConfig:
			options.main === undefined ? undefined : { main: options.main },
	});
}

describe("Hono", () => {
	runInTempDir();

	beforeEach(() => {
		vi.spyOn(cliPackages, "installPackages").mockImplementation(async () => {});
	});

	it("sets up a Hono app without Vite to build with Vite", async ({
		expect,
	}) => {
		await seed({
			"package.json": JSON.stringify({ dependencies: { hono: "^4.0.0" } }),
			"src/index.ts": HONO_APP,
			"tsconfig.json": "{}",
		});

		await expect(configure()).resolves.toEqual({
			buildTool: "vite",
			workerConfig: { entrypoint: "./src/index.ts" },
		});
		// Setup installs Vite before configuring the framework
		expect(cliPackages.installPackages).not.toHaveBeenCalled();
		expect(installCloudflareVitePlugin).toHaveBeenCalled();
		expect(readFileSync("vite.config.mts", "utf8")).toContain(
			"plugins: [cloudflare()]"
		);
	});

	it("replaces Hono's Vite plugins with the Cloudflare plugin, keeping their entry", async ({
		expect,
	}) => {
		await seed({
			"package.json": JSON.stringify({
				type: "module",
				devDependencies: { vite: "^8.0.0" },
			}),
			"src/app.tsx": `import { Hono } from "hono";

const app = new Hono();

app.get("/", (c) => c.html(<h1>Hello Hono!</h1>));

export default app;
`,
			"vite.config.ts": `import viteBuild from "@hono/vite-build/node";
import honoDevServer from "@hono/vite-dev-server";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [viteBuild({ entry: "./src/app.tsx" }), honoDevServer({ entry: "src/app.tsx" })],
});
`,
		});

		await expect(configure()).resolves.toEqual({
			buildTool: "vite",
			workerConfig: { entrypoint: "./src/app.tsx" },
		});
		expect(cliPackages.installPackages).not.toHaveBeenCalled();
		const viteConfig = readFileSync("vite.config.ts", "utf8");
		expect(viteConfig).toContain("plugins: [cloudflare()]");
		expect(viteConfig).not.toContain("@hono/");
	});

	it("imports the Cloudflare plugin so that Vite can load the config of a package that isn't ESM", async ({
		expect,
	}) => {
		await seed({
			"package.json": JSON.stringify({ devDependencies: { vite: "^8.0.0" } }),
			"src/index.ts": HONO_APP,
			"vite.config.ts": `import honoDevServer from "@hono/vite-dev-server";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [honoDevServer({ entry: "src/index.ts" })],
});
`,
		});

		await configure();

		const viteConfig = readFileSync("vite.config.ts", "utf8");
		expect(viteConfig).toContain('import("@cloudflare/vite-plugin").then(');
		expect(viteConfig).not.toContain("@hono/");
	});

	it("uses the Worker entry point from the Wrangler config", async ({
		expect,
	}) => {
		await seed({ "src/index.ts": HONO_APP, "src/worker.ts": HONO_APP });

		await expect(
			configure({ dryRun: true, main: "src/worker.ts" })
		).resolves.toMatchObject({
			workerConfig: { entrypoint: "./src/worker.ts" },
		});
	});

	it("refuses an entry that doesn't export the app", async ({ expect }) => {
		await seed({
			"src/index.ts": `import { serve } from "@hono/node-server";
import { Hono } from "hono";

const app = new Hono();

serve({ fetch: app.fetch, port: 3000 });
`,
		});

		await expect(configure({ dryRun: true })).rejects.toThrow(
			"`src/index.ts` doesn't export the Hono app, so it can't run as a Worker."
		);
	});

	it("refuses a build that combines several entry files", async ({
		expect,
	}) => {
		await seed({
			"src/cron.ts": "export default { scheduled() {} };\n",
			"src/index.ts": HONO_APP,
			"vite.config.ts": `import build from "@hono/vite-build/cloudflare-workers";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [build({ entry: ["./src/index.ts", "src/cron.ts"] })],
});
`,
		});

		await expect(configure({ dryRun: true })).rejects.toThrow(
			"cf can't set up a Hono build that combines several entry files automatically yet: `./src/index.ts`, `src/cron.ts`."
		);
	});

	describe("HonoX", () => {
		const HONOX_VITE_CONFIG = `import build from "@hono/vite-build/cloudflare-workers";
import adapter from "@hono/vite-dev-server/cloudflare";
import tailwindcss from "@tailwindcss/vite";
import honox from "honox/vite";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [
		honox({
			devServer: { adapter },
			client: { input: ["/app/client.ts", "/app/style.css"] },
		}),
		tailwindcss(),
		build(),
	],
});
`;

		function seedHonoX(files: Record<string, string> = {}) {
			return seed({
				"package.json": JSON.stringify({
					type: "module",
					scripts: { build: "vite build --mode client && vite build" },
					dependencies: { hono: "^5.0.0", honox: "0.1.62" },
					devDependencies: { vite: "^8.0.0" },
				}),
				"app/server.ts": HONO_APP,
				"vite.config.ts": HONOX_VITE_CONFIG,
				...files,
			});
		}

		it("sets up a HonoX app to build its client with HonoX and its Worker with the Cloudflare plugin", async ({
			expect,
		}) => {
			await seedHonoX();

			await expect(configure()).resolves.toEqual({
				buildTool: "vite",
				workerConfig: { entrypoint: "./app/server.ts" },
				buildCommandOverride: "npm run build",
			});
			expect(installCloudflareVitePlugin).toHaveBeenCalled();
			expect(readFileSync("vite.config.ts", "utf8")).toMatchInlineSnapshot(`
				"import tailwindcss from "@tailwindcss/vite";
				import honox from "honox/vite";
				import { defineConfig } from "vite";
				import { cloudflare } from "@cloudflare/vite-plugin";

				export default defineConfig(({ command, mode }) => ({
				    // HonoX builds its client files with \`vite build --mode client\` into \`dist\`,
				    // where its server bundle reads their manifest. Serving \`dist\` as the
				    // public directory deploys them as the Worker's assets.
				    publicDir: command === "build" && mode !== "client" ? "dist" : "public",

				    // Optimizing these dependencies up front keeps the first dev server start from reloading.
				    environments: {
				        ssr: {
				            optimizeDeps: {
				                include: ["hono","hono/jsx-renderer","hono/jsx/jsx-dev-runtime","hono/jsx/signal","honox/factory","honox/vite/components"],
				            },
				        },
				    },

				    plugins: [
						honox({
							client: { input: ["/app/client.ts", "/app/style.css"] },
							// The Cloudflare plugin runs the app, so HonoX's own dev server handles no requests.
				            devServer: { exclude: [/.*/] },
						}),
						tailwindcss(),
						// HonoX's client build runs on its own, without the Cloudflare plugin.
				        mode !== "client" && cloudflare(),
					]
				}));
				"
			`);
		});

		it("leaves the project alone on a dry run", async ({ expect }) => {
			await seedHonoX();

			await expect(configure({ dryRun: true })).resolves.toMatchObject({
				workerConfig: { entrypoint: "./app/server.ts" },
			});
			expect(installCloudflareVitePlugin).not.toHaveBeenCalled();
			expect(readFileSync("vite.config.ts", "utf8")).toBe(HONOX_VITE_CONFIG);
		});

		it("uses the entry that the project gives HonoX", async ({ expect }) => {
			await seedHonoX({
				"vite.config.ts": HONOX_VITE_CONFIG.replace(
					"honox({",
					'honox({\n\t\t\tentry: "/app/worker.ts",'
				),
				"app/worker.ts": HONO_APP,
			});

			await expect(configure({ dryRun: true })).resolves.toMatchObject({
				workerConfig: { entrypoint: "./app/worker.ts" },
			});
		});

		it("ignores the Wrangler config's Worker entry point, which is the build output", async ({
			expect,
		}) => {
			await seedHonoX({ "dist/index.js": HONO_APP });

			await expect(
				configure({ dryRun: true, main: "./dist/index.js" })
			).resolves.toMatchObject({
				workerConfig: { entrypoint: "./app/server.ts" },
			});
		});

		it("keeps the callback of a config that already has one", async ({
			expect,
		}) => {
			await seedHonoX({
				"vite.config.ts": HONOX_VITE_CONFIG.replace(
					"defineConfig({",
					"defineConfig(({ mode: viteMode }) => ({"
				)
					.replace("\t],\n});", "\t],\n}));")
					.replace("honox({", 'honox({\n\t\t\tislands: viteMode !== "x",'),
			});

			await configure();

			const viteConfig = readFileSync("vite.config.ts", "utf8");
			expect(viteConfig).toMatch(/\(\{\s*command,\s*mode: viteMode\s*\}\) =>/);
			expect(viteConfig).toContain('viteMode !== "client" && cloudflare()');
		});

		it("builds a HonoX project without a build script in its two steps", async ({
			expect,
		}) => {
			await seedHonoX({
				"package.json": JSON.stringify({
					type: "module",
					dependencies: { hono: "^5.0.0", honox: "0.1.62" },
				}),
			});

			await expect(configure({ dryRun: true })).resolves.toMatchObject({
				buildCommandOverride: "npx vite build --mode client && npx vite build",
			});
		});

		it("doesn't shadow a name that the config already uses", async ({
			expect,
		}) => {
			await seedHonoX({
				"vite.config.ts": HONOX_VITE_CONFIG.replace(
					"export default",
					'const mode = "production";\nconst command = "build";\n\nexport default'
				).replace("tailwindcss(),", "tailwindcss(), mode && command,"),
			});

			await configure();

			const viteConfig = readFileSync("vite.config.ts", "utf8");
			expect(viteConfig).toMatch(
				/\(\{\s*command: viteCommand,\s*mode: viteMode\s*\}\) =>/
			);
			expect(viteConfig).toContain('viteMode !== "client" && cloudflare()');
			expect(viteConfig).toContain("mode && command");
		});

		it("turns off HonoX's dev server in nested plugins, whatever options come before it", async ({
			expect,
		}) => {
			await seedHonoX({
				"vite.config.ts": HONOX_VITE_CONFIG.replace(
					"honox({",
					"[honox({\n\t\t\t...options,"
				).replace("}),\n\t\ttailwindcss()", "})],\n\t\ttailwindcss()"),
			});

			await configure();

			const viteConfig = readFileSync("vite.config.ts", "utf8");
			expect(viteConfig.indexOf("devServer")).toBeGreaterThan(
				viteConfig.indexOf("...options")
			);
			expect(viteConfig).not.toContain("adapter");
		});

		it("removes Hono's own build plugin from nested plugins", async ({
			expect,
		}) => {
			await seedHonoX({
				"vite.config.ts": HONOX_VITE_CONFIG.replace(
					"honox({",
					"[honox({"
				).replace("build(),", "build()],"),
			});

			await configure();

			const viteConfig = readFileSync("vite.config.ts", "utf8");
			expect(viteConfig).not.toContain("build()");
			expect(viteConfig).not.toContain("@hono/vite-build");
		});

		it("refuses a Vite config that gives HonoX's plugin an entry that isn't a string", async ({
			expect,
		}) => {
			await seedHonoX({
				"vite.config.ts": HONOX_VITE_CONFIG.replace(
					"export default",
					'const entry = "./app/worker.ts";\n\nexport default'
				).replace("honox({", "honox({ entry,"),
				"app/worker.ts": HONO_APP,
			});

			await expect(configure({ dryRun: true })).rejects.toThrow(
				"its Vite config doesn't give the `entry` of the `honox()` plugin as a string."
			);
		});

		it("builds a HonoX project whose build script hands over to cf in its two steps", async ({
			expect,
		}) => {
			await seedHonoX({
				"package.json": JSON.stringify({
					type: "module",
					scripts: { build: "cf build" },
					dependencies: { hono: "^5.0.0", honox: "0.1.62" },
				}),
			});

			await expect(configure({ dryRun: true })).resolves.toMatchObject({
				buildCommandOverride: "npx vite build --mode client && npx vite build",
			});
		});

		it("refuses a Vite config callback with more than one return", async ({
			expect,
		}) => {
			await seedHonoX({
				"vite.config.ts": `import honox from "honox/vite";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => {
	if (command === "serve") {
		return { plugins: [honox()] };
	}
	return { plugins: [honox({ islands: false })] };
});
`,
			});

			await expect(configure({ dryRun: true })).rejects.toThrow(
				"its Vite config callback has more than one `return`."
			);
		});

		it("refuses a Vite config that renames the Cloudflare plugin", async ({
			expect,
		}) => {
			await seedHonoX({
				"vite.config.ts": HONOX_VITE_CONFIG.replace(
					'import honox from "honox/vite";',
					'import honox from "honox/vite";\nimport { cloudflare as cf } from "@cloudflare/vite-plugin";'
				).replace("build(),", "cf(),"),
			});

			await expect(configure({ dryRun: true })).rejects.toThrow(
				"its Vite config imports `cloudflare` from `@cloudflare/vite-plugin` under another name."
			);
		});

		it("refuses a Vite config that doesn't call HonoX's plugin in its plugins", async ({
			expect,
		}) => {
			await seedHonoX({
				"vite.config.ts": `import honox from "honox/vite";
import { defineConfig } from "vite";

const honoxPlugin = honox();

export default defineConfig({ plugins: [honoxPlugin] });
`,
			});

			await expect(configure({ dryRun: true })).rejects.toThrow(
				"its Vite config doesn't call the `honox()` plugin in its `plugins` array."
			);
		});

		it("refuses a Vite config that renames defineConfig", async ({
			expect,
		}) => {
			await seedHonoX({
				"vite.config.ts": HONOX_VITE_CONFIG.replace(
					"{ defineConfig }",
					"{ defineConfig as define }"
				).replace("export default defineConfig(", "export default define("),
			});

			await expect(configure({ dryRun: true })).rejects.toThrow(
				"its Vite config doesn't export a `defineConfig()` call."
			);
		});

		it("refuses a HonoX project without a Vite config", async ({ expect }) => {
			await seedHonoX();
			rmSync("vite.config.ts");

			await expect(configure({ dryRun: true })).rejects.toThrow(
				"cf can't set up a HonoX project without a Vite config automatically yet."
			);
		});

		it("refuses a Vite config that doesn't use HonoX's plugin", async ({
			expect,
		}) => {
			await seedHonoX({
				"vite.config.ts":
					'import { defineConfig } from "vite";\n\nexport default defineConfig({ plugins: [] });\n',
			});

			await expect(configure({ dryRun: true })).rejects.toThrow(
				"cf can't set up this HonoX project automatically yet: its Vite config doesn't import the plugin from `honox/vite`."
			);
		});

		it("refuses a Vite config that sets the public directory", async ({
			expect,
		}) => {
			await seedHonoX({
				"vite.config.ts": HONOX_VITE_CONFIG.replace(
					"plugins: [",
					'publicDir: "static",\n\tplugins: ['
				),
			});

			await expect(configure()).rejects.toThrow(
				"its Vite config sets `publicDir`."
			);
			expect(installCloudflareVitePlugin).not.toHaveBeenCalled();
		});

		it("refuses a Vite config that isn't a defineConfig() call", async ({
			expect,
		}) => {
			await seedHonoX({
				"vite.config.ts": HONOX_VITE_CONFIG.replace(
					"export default defineConfig(",
					"const config = defineConfig("
				).concat("\nexport default config;\n"),
			});

			await expect(configure({ dryRun: true })).rejects.toThrow(
				"its Vite config doesn't export a `defineConfig()` call."
			);
		});
	});
});
