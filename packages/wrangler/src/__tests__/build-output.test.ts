import * as fs from "node:fs";
import * as path from "node:path";
import { buildAndWriteContainerOutput } from "@cloudflare/containers-shared";
import { UserError } from "@cloudflare/workers-utils";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { describe, it, vi } from "vitest";
import { mockConsoleMethods } from "./helpers/mock-console";
import { runWrangler } from "./helpers/run-wrangler";

vi.mock("@cloudflare/config", async (importOriginal) => {
	const { createConfigMock } = await import("./helpers/mock-new-config");
	return createConfigMock(importOriginal);
});

vi.mock("@cloudflare/containers-shared", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("@cloudflare/containers-shared")>();

	return {
		...original,
		buildAndWriteContainerOutput: vi.fn(original.buildAndWriteContainerOutput),
	};
});

vi.mock("@cloudflare/runtime-types", async (importOriginal) => ({
	...(await importOriginal<typeof import("@cloudflare/runtime-types")>()),
	appendRuntimeTypes: vi.fn(
		async (content: string) =>
			`${content}\ndeclare type BuildRuntimeType = true;`
	),
}));

const WORKER_NAME = "build-output-test-worker";

// The Build Output Specification holds a single Worker in the `default`
// directory. Resolve at call time — `runInTempDir` changes the cwd after this
// module is imported.
function workerDir(): string {
	return path.resolve(".cloudflare/output/v1/workers", "default");
}

function readOutputConfig() {
	const configPath = path.join(workerDir(), "worker.config.json");
	return JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<
		string,
		unknown
	>;
}

function rootConfigPath(): string {
	return path.resolve(".cloudflare/output/v1", "config.json");
}

function readRootConfig() {
	return JSON.parse(fs.readFileSync(rootConfigPath(), "utf8")) as Record<
		string,
		unknown
	>;
}

function bundlePath(...segments: string[]): string {
	return path.join(workerDir(), "bundle", ...segments);
}

function assetsPath(...segments: string[]): string {
	return path.join(workerDir(), "assets", ...segments);
}

describe("wrangler build --experimental-cf-build-output", () => {
	runInTempDir();
	mockConsoleMethods();

	it("emits the Build Output Specification tree for a Worker", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				entrypoint: "./src/index.js",
			} };`,
			"src/index.js": `export default {
				async fetch() { return new Response("hello"); }
			};`,
		});

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		const config = readOutputConfig();
		expect(config.name).toBe(WORKER_NAME);
		expect(config.compatibilityDate).toBe("2026-05-18");
		expect(config.entrypoint).toBeUndefined();
		const manifest = config.manifest as {
			type: string;
			mainModule: string;
			modules: Record<string, { type: string }>;
		};
		expect(manifest).toBeDefined();
		expect(manifest.type).toBe("complete");
		expect(manifest.mainModule).toBe("index.js");
		expect(manifest.modules["index.js"]).toEqual({ type: "esm" });
		expect(manifest.modules["index.js.map"]).toBeUndefined();

		expect(fs.existsSync(bundlePath("index.js"))).toBe(true);
		expect(fs.existsSync(bundlePath("index.js.map"))).toBe(false);
		const generatedTypes = fs.readFileSync(
			path.resolve(".cloudflare/types/index.d.ts"),
			"utf8"
		);
		expect(generatedTypes).toContain(
			'import("../../cloudflare.config").default'
		);
		expect(generatedTypes).toContain('import("cf/config")');
		expect(generatedTypes).toContain("declare type BuildRuntimeType = true;");
	});

	it("writes source map sources relative to the source map file", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				observability: { enabled: true },
				entrypoint: "./src/index.ts",
			} };`,
			"src/index.ts": `import { greet } from "./lib/greet";
			export default {
				async fetch(): Promise<Response> { return new Response(greet()); }
			};`,
			"src/lib/greet.ts": `export function greet(): string { return "hello"; }`,
		});

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		const map = JSON.parse(
			fs.readFileSync(bundlePath("index.js.map"), "utf8")
		) as { sourceRoot?: string; sources: string[] };
		expect(map.sources).toEqual(
			expect.arrayContaining([
				"../../../../../../src/index.ts",
				"../../../../../../src/lib/greet.ts",
			])
		);
		expect(map.sourceRoot).toBeUndefined();
	});

	it("writes source map sources outside the project relative to the source map file", async ({
		expect,
	}) => {
		await seed({
			"shared/greet.js": `export function greet() { return "hello"; }`,
			"app/cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				observability: { enabled: true },
				entrypoint: "./src/index.js",
			} };`,
			"app/src/index.js": `import { greet } from "../../shared/greet.js";
			export default {
				async fetch() { return new Response(greet()); }
			};`,
		});
		process.chdir("app");

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		const map = JSON.parse(
			fs.readFileSync(bundlePath("index.js.map"), "utf8")
		) as { sources: string[] };
		expect(map.sources).toContain("../../../../../../../shared/greet.js");
	});

	it("writes the sources of an unbundled Worker's source map relative to where the map is written", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				observability: { enabled: true },
				entrypoint: "./dist/worker/index.js",
			} };`,
			"wrangler.config.ts": `export default {
				noBundle: true,
			};`,
			"dist/worker/index.js": `export default {
				async fetch() { return new Response("hello"); }
			};
			//# sourceMappingURL=index.js.map`,
			"dist/worker/index.js.map": JSON.stringify({
				version: 3,
				file: "index.js",
				sources: [
					"../../src/index.ts",
					"../lib/greet.ts",
					"webpack://app/./src/virtual.ts",
					"//cdn.example.com/src/remote.ts",
				],
				names: [],
				mappings: "AAAA",
			}),
		});

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		const map = JSON.parse(
			fs.readFileSync(bundlePath("index.js.map"), "utf8")
		) as { sources: string[] };
		expect(map.sources).toEqual([
			"../../../../../../src/index.ts",
			"../../../../../../dist/lib/greet.ts",
			"webpack://app/./src/virtual.ts",
			"//cdn.example.com/src/remote.ts",
		]);
	});

	it("keeps an unbundled Worker's source map with a protocol-relative `sourceRoot` as written", async ({
		expect,
	}) => {
		const sourceMap = {
			version: 3,
			file: "index.js",
			sourceRoot: "//cdn.example.com/src/",
			sources: ["index.ts"],
			names: [],
			mappings: "AAAA",
		};
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				observability: { enabled: true },
				entrypoint: "./dist/index.js",
			} };`,
			"wrangler.config.ts": `export default {
				noBundle: true,
			};`,
			"dist/index.js": `export default {
				async fetch() { return new Response("hello"); }
			};
			//# sourceMappingURL=index.js.map`,
			"dist/index.js.map": JSON.stringify(sourceMap),
		});

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		expect(
			JSON.parse(fs.readFileSync(bundlePath("index.js.map"), "utf8"))
		).toEqual(sourceMap);
	});

	it("applies the `sourceRoot` of an unbundled Worker's source map and keeps sources outside the project", async ({
		expect,
	}) => {
		await seed({
			"app/cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				observability: { enabled: true },
				entrypoint: "./dist/index.js",
			} };`,
			"app/wrangler.config.ts": `export default {
				noBundle: true,
			};`,
			"app/dist/index.js": `export default {
				async fetch() { return new Response("hello"); }
			};
			//# sourceMappingURL=index.js.map`,
			"app/dist/index.js.map": JSON.stringify({
				version: 3,
				file: "index.js",
				sourceRoot: "..",
				sources: ["src/index.ts", "../shared/greet.ts"],
				names: [],
				mappings: "AAAA",
			}),
		});
		process.chdir("app");

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		const map = JSON.parse(
			fs.readFileSync(bundlePath("index.js.map"), "utf8")
		) as { sourceRoot?: string; sources: string[] };
		expect(map.sources).toEqual([
			"../../../../../../src/index.ts",
			"../../../../../../../shared/greet.ts",
		]);
		expect(map.sourceRoot).toBeUndefined();
	});

	it("uses the .js extension for the manifest key even when the entrypoint is .ts", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				entrypoint: "./src/index.ts",
			} };`,
			"src/index.ts": `export default {
				async fetch(): Promise<Response> { return new Response("hello"); }
			};`,
		});

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		const config = readOutputConfig();
		const manifest = config.manifest as {
			type: string;
			mainModule: string;
			modules: Record<string, { type: string }>;
		};
		expect(manifest).toBeDefined();
		expect(manifest.type).toBe("complete");
		expect(manifest.mainModule).toBe("index.js");
		expect(manifest.modules["index.js"]).toEqual({ type: "esm" });
		expect(fs.existsSync(bundlePath("index.js"))).toBe(true);
	});

	it("includes modules matched by custom `rules` and types them in the manifest", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				entrypoint: "./src/index.js",
			} };`,
			"wrangler.config.ts": `export default {
				rules: [{ type: "Text", globs: ["**/*.graphql"] }],
			};`,
			"src/index.js": `import schema from "./schema.graphql";
				export default {
					async fetch() { return new Response(schema); }
				};`,
			"src/schema.graphql": `type Query { hello: String }`,
		});

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		const manifest = readOutputConfig().manifest as {
			modules: Record<string, { type: string }>;
		};
		const graphqlEntry = Object.entries(manifest.modules).find(([key]) =>
			key.endsWith(".graphql")
		);
		expect(
			graphqlEntry,
			"expected a .graphql module in the manifest"
		).toBeDefined();
		const [graphqlKey, graphqlInfo] = graphqlEntry ?? ["", { type: "" }];
		expect(graphqlInfo).toEqual({ type: "text" });
		expect(fs.existsSync(bundlePath(graphqlKey))).toBe(true);
	});

	it("preserves filenames when `preserveFileNames: true`", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				entrypoint: "./src/index.js",
			} };`,
			"wrangler.config.ts": `export default {
				preserveFileNames: true,
				rules: [{ type: "Text", globs: ["**/*.txt"] }],
			};`,
			"src/index.js": `import greeting from "./greeting.txt";
				export default {
					async fetch() { return new Response(greeting); }
				};`,
			"src/greeting.txt": `hello world`,
		});

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		const manifest = readOutputConfig().manifest as {
			modules: Record<string, { type: string }>;
		};
		const txtKey = Object.keys(manifest.modules).find((k) =>
			k.endsWith("greeting.txt")
		);
		expect(
			txtKey,
			"expected greeting.txt to be preserved (un-hashed) in the manifest"
		).toBeDefined();
	});

	it("copies the assets directory", async ({ expect }) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				entrypoint: "./src/index.js",
			} };`,
			"wrangler.config.ts": `export default {
				assetsDirectory: "./public",
			};`,
			"src/index.js": `export default {
				async fetch() { return new Response("hi"); }
			};`,
			"public/index.html": "<h1>hi</h1>",
			"public/_headers": "/* X-Test: yes",
			"public/_redirects": "/old /new 301",
			"public/.assetsignore": "secrets.txt",
			"public/secrets.txt": "excluded",
		});

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		expect(fs.readFileSync(assetsPath("index.html"), "utf8")).toBe(
			"<h1>hi</h1>"
		);
		expect(fs.readFileSync(assetsPath("_headers"), "utf8")).toBe(
			"/* X-Test: yes"
		);
		expect(fs.readFileSync(assetsPath("_redirects"), "utf8")).toBe(
			"/old /new 301"
		);
		expect(fs.readFileSync(assetsPath(".assetsignore"), "utf8")).toBe(
			"secrets.txt"
		);
		expect(fs.existsSync(assetsPath("secrets.txt"))).toBe(false);
	});

	it("runs the custom build command before validating the assets directory it creates", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				entrypoint: "./src/index.js",
			} };`,
			"wrangler.config.ts": `export default {
				assetsDirectory: "./dist/public",
				build: {
					command: "node -e \\"require('fs').mkdirSync('dist/public', { recursive: true }); require('fs').writeFileSync('dist/public/index.html', 'hello')\\"",
				},
			};`,
			"src/index.js": `export default {
				async fetch() { return new Response("hi"); }
			};`,
		});

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		expect(fs.readFileSync(assetsPath("index.html"), "utf8")).toBe("hello");
	});

	it("runs the custom build command that creates the assets directory of an assets-only Worker", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
			} };`,
			"wrangler.config.ts": `export default {
				assetsDirectory: "./dist/public",
				build: {
					command: "node -e \\"require('fs').mkdirSync('dist/public', { recursive: true }); require('fs').writeFileSync('dist/public/index.html', 'hello')\\"",
				},
			};`,
		});

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		expect(readOutputConfig().manifest).toBeUndefined();
		expect(fs.existsSync(bundlePath())).toBe(false);
		expect(fs.readFileSync(assetsPath("index.html"), "utf8")).toBe("hello");
	});

	it("reports an invalid assets ignore file as a user error", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
			} };`,
			"wrangler.config.ts": `export default { assetsDirectory: "./public" };`,
			"public/index.html": "<h1>static</h1>",
		});
		fs.writeFileSync("public/.assetsignore", Buffer.from([0xff]));

		await expect(
			runWrangler(
				"build --experimental-new-config --experimental-cf-build-output"
			)
		).rejects.toBeInstanceOf(UserError);
	});

	it("emits an assets-only Worker (no bundle, no manifest)", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
			} };`,
			"wrangler.config.ts": `export default {
				assetsDirectory: "./public",
			};`,
			"public/index.html": "<h1>static</h1>",
		});

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		const config = readOutputConfig();
		expect(config.manifest).toBeUndefined();
		expect(fs.existsSync(bundlePath())).toBe(false);
		expect(fs.readFileSync(assetsPath("index.html"), "utf8")).toBe(
			"<h1>static</h1>"
		);
	});

	it("skips unresolvable source maps by default rather than failing", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				observability: { enabled: true },
				entrypoint: "./src/index.js",
			} };`,
			"wrangler.config.ts": `export default {
				noBundle: true,
			};`,
			"src/index.js": `export default {
				async fetch() { return new Response("unmapped"); }
			};
			//# sourceMappingURL=missing.js.map`,
		});

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		const manifest = readOutputConfig().manifest as {
			modules: Record<string, { type: string }>;
		};
		expect(manifest.modules["index.js"]).toEqual({ type: "esm" });
		expect(manifest.modules["index.js.map"]).toBeUndefined();
	});

	it("does not write source maps when `uploadSourceMaps` is disabled, even with observability enabled", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				observability: { enabled: true },
				entrypoint: "./src/index.js",
			} };`,
			"wrangler.config.ts": `export default {
				uploadSourceMaps: false,
			};`,
			"src/index.js": `export default {
				async fetch() { return new Response("unmapped"); }
			};`,
		});

		await runWrangler(
			"build --experimental-new-config --experimental-cf-build-output"
		);

		const manifest = readOutputConfig().manifest as {
			modules: Record<string, { type: string }>;
		};
		expect(manifest.modules["index.js.map"]).toBeUndefined();
		expect(fs.existsSync(bundlePath("index.js.map"))).toBe(false);
	});

	it("errors when --experimental-cf-build-output is used without --experimental-new-config", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
				entrypoint: "./src/index.js",
			} };`,
			"src/index.js": `export default { async fetch() { return new Response(""); } };`,
		});

		await expect(
			runWrangler("build --experimental-cf-build-output")
		).rejects.toThrow(
			/--experimental-cf-build-output.*requires.*--experimental-new-config/
		);
	});

	it("errors when a Worker has neither bundle nor assets", async ({
		expect,
	}) => {
		await seed({
			"cloudflare.config.ts": `export default { worker: {
				name: "${WORKER_NAME}",
				compatibilityDate: "2026-05-18",
			} };`,
		});

		await expect(
			runWrangler(
				"build --experimental-new-config --experimental-cf-build-output"
			)
		).rejects.toThrow();
	});

	describe("previous Container output", () => {
		async function seedWorker() {
			await seed({
				"cloudflare.config.ts": `export default { worker: {
					name: "${WORKER_NAME}",
					compatibilityDate: "2026-05-18",
					entrypoint: "./src/index.js",
				} };`,
				"src/index.js": `export default {
					async fetch() { return new Response("hello"); }
				};`,
			});
		}

		it("reports that the previous output had no Containers so the build does not look up stale image tags", async ({
			expect,
		}) => {
			vi.mocked(buildAndWriteContainerOutput).mockClear();
			await seedWorker();

			await runWrangler(
				"build --experimental-new-config --experimental-cf-build-output"
			);

			expect(buildAndWriteContainerOutput).toHaveBeenCalledOnce();
			expect(buildAndWriteContainerOutput).toHaveBeenCalledWith(
				expect.objectContaining({
					containers: [],
					previousOutputHadContainers: false,
				})
			);
		});

		it("reports Container output left by a previous build before cleaning it", async ({
			expect,
		}) => {
			vi.mocked(buildAndWriteContainerOutput).mockClear();
			await seedWorker();
			const previousContainerDir = path.resolve(
				".cloudflare/output/v1/containers/old-api"
			);
			fs.mkdirSync(previousContainerDir, { recursive: true });

			await runWrangler(
				"build --experimental-new-config --experimental-cf-build-output"
			);

			expect(fs.existsSync(previousContainerDir)).toBe(false);
			expect(buildAndWriteContainerOutput).toHaveBeenCalledOnce();
			expect(buildAndWriteContainerOutput).toHaveBeenCalledWith(
				expect.objectContaining({
					containers: [],
					previousOutputHadContainers: true,
				})
			);
		});
	});

	describe("root config.json", () => {
		async function seedWorker(settings = "") {
			await seed({
				"cloudflare.config.ts": `export default {
					${settings}
					worker: {
					name: "${WORKER_NAME}",
					compatibilityDate: "2026-05-18",
					entrypoint: "./src/index.js",
					},
				};`,
				"src/index.js": `export default {
					async fetch() { return new Response("hello"); }
				};`,
			});
		}

		it("is emitted even when there are no account settings", async ({
			expect,
		}) => {
			await seedWorker();

			await runWrangler(
				"build --experimental-new-config --experimental-cf-build-output"
			);

			expect(fs.existsSync(rootConfigPath())).toBe(true);
			expect(readRootConfig()).toEqual({
				producer: { name: "wrangler", version: "x.x.x" },
				buildContext: { isPreview: false },
			});
		});

		it("records the mode from --env", async ({ expect }) => {
			await seedWorker();

			await runWrangler(
				"build --experimental-new-config --experimental-cf-build-output --env staging"
			);

			expect(readRootConfig()).toMatchObject({
				buildContext: { isPreview: false, mode: "staging" },
			});
		});

		it("records the mode from CLOUDFLARE_ENV", async ({ expect }) => {
			vi.stubEnv("CLOUDFLARE_ENV", "preview");
			await seedWorker();

			await runWrangler(
				"build --experimental-new-config --experimental-cf-build-output"
			);

			expect(readRootConfig()).toMatchObject({
				buildContext: { isPreview: false, mode: "preview" },
			});
		});

		it("omits the mode when neither --env nor CLOUDFLARE_ENV is set", async ({
			expect,
		}) => {
			await seedWorker();

			await runWrangler(
				"build --experimental-new-config --experimental-cf-build-output"
			);

			expect(readRootConfig().buildContext).not.toHaveProperty("mode");
		});

		it("records the mode alongside account settings", async ({ expect }) => {
			await seedWorker(
				`accountId: "acc-123",
				complianceRegion: "public",`
			);

			await runWrangler(
				"build --experimental-new-config --experimental-cf-build-output --env staging"
			);

			expect(readRootConfig()).toEqual({
				producer: { name: "wrangler", version: "x.x.x" },
				settings: { accountId: "acc-123", complianceRegion: "public" },
				buildContext: { isPreview: false, mode: "staging" },
			});
		});
	});
});
