import { describe, it } from "vitest";
import {
	renderCloudflareConfig,
	renderWranglerConfig,
} from "../../src/cloudflare-config/render";
import {
	convertWranglerBuild,
	convertWranglerConfig,
	convertWranglerSettings,
} from "../../src/wrangler-config/convert";
import type { MigrationBundler } from "../../src/wrangler-config/types";

function convert(
	source: Record<string, unknown>,
	bundler: MigrationBundler = "vite",
	secretFiles: string[] = []
): {
	cloudflareConfig: string;
	codes: string[];
	wranglerConfig: string | null;
} {
	const converted = convertWranglerConfig(source, bundler, secretFiles);
	return {
		cloudflareConfig: renderCloudflareConfig(converted),
		codes: converted.followUps.map(({ code }) => code),
		wranglerConfig: renderWranglerConfig(converted),
	};
}

describe("Wrangler environment and tooling conversion", () => {
	it("converts environments and previews without inheriting bindings", ({
		expect,
	}) => {
		const result = convert(
			{
				compatibility_date: "2026-09-23",
				env: {
					staging: {
						compliance_region: "fedramp_high",
						previews: { vars: { MODE: "preview" } },
						vars: { MODE: "staging" },
					},
				},
				kv_namespaces: [{ binding: "CACHE", id: "production-cache" }],
				logfwdr: {
					bindings: [{ destination: "logs", name: "LOGS" }],
				},
				name: "example-worker",
				previews: { vars: { MODE: "preview" } },
			},
			"vite",
			[".env.example"]
		);

		expect(result.codes).toEqual(
			expect.arrayContaining([
				"environments-migrated",
				"preview-review",
				"secret-files-not-migrated",
			])
		);
		expect(result.cloudflareConfig.match(/CACHE: bindings\.kv/g)).toHaveLength(
			1
		);
		expect(
			result.cloudflareConfig.match(/LOGS: bindings\.logfwdr/g)
		).toHaveLength(2);
		expect(result).toMatchSnapshot();
	});

	it("blocks when a Preview Durable Object binding moves to the deployed Worker's namespace", ({
		expect,
	}) => {
		const result = convert({
			compatibility_date: "2026-09-23",
			durable_objects: {
				bindings: [{ class_name: "Counter", name: "COUNTER" }],
			},
			migrations: [{ new_sqlite_classes: ["Counter"], tag: "v1" }],
			name: "example-worker",
			previews: {
				durable_objects: {
					bindings: [{ class_name: "Counter", name: "COUNTER" }],
				},
			},
		});

		expect(result.codes).toEqual(
			expect.arrayContaining([
				"preview-durable-object-namespace",
				"self-binding",
			])
		);
		expect(result.cloudflareConfig).toContain(
			"TODO(@cloudflare): cf migrate: previews.durable_objects.bindings[0]: `COUNTER` had no `script_name`"
		);
		expect(result.cloudflareConfig).toContain(
			"TODO(@cloudflare): cf migrate: `COUNTER` had no `script_name`"
		);
		expect(result.cloudflareConfig).toContain(
			"* cf migrate: `COUNTER` binds to `Counter`, which this Worker exports."
		);
		expect(result.cloudflareConfig).toContain("Migration incomplete");
		expect(result).toMatchSnapshot();
	});

	it("reports Vite mode and tooling conflicts", ({ expect }) => {
		const result = convert({
			compatibility_date: "2026-09-23",
			dev: { port: 9000 },
			env: {
				development: { vars: { MODE: "development" } },
				production: { vars: { MODE: "production" } },
			},
			name: "example-worker",
			no_bundle: true,
			previews: { define: { PREVIEW_ONLY: '"preview"' } },
		});

		expect(result.codes).toEqual(
			expect.arrayContaining([
				"vite-mode-environment-conflict",
				"vite-tooling-config",
			])
		);
		expect(result.wranglerConfig).toBeNull();
		expect(result).toMatchSnapshot();
	});

	it("treats a Workflow whose script_name names the environment's Worker as local", ({
		expect,
	}) => {
		const result = convert(
			{
				compatibility_date: "2026-09-23",
				env: {
					staging: {
						workflows: [
							{
								binding: "JOBS",
								class_name: "Jobs",
								limits: { steps: 20 },
								name: "jobs-staging",
								script_name: "app-staging",
							},
						],
					},
				},
				main: "src/index.ts",
				name: "app",
			},
			"wrangler"
		);

		expect(result.cloudflareConfig).toContain('worker: "app-staging"');
		expect(result.cloudflareConfig).toContain("Jobs: exports.workflow({");
		expect(result.cloudflareConfig).toContain("steps: 20");
		expect(result.codes).not.toContain("unsupported-binding-options");
		expect(result).toMatchSnapshot();
	});

	it("reports Vite source maps as non-blocking guidance", ({ expect }) => {
		const converted = convertWranglerConfig(
			{
				compatibility_date: "2026-09-23",
				env: { staging: { upload_source_maps: true } },
				name: "example-worker",
				upload_source_maps: true,
			},
			"vite",
			[]
		);

		expect(
			converted.followUps.filter(({ code }) => code === "vite-source-maps")
		).toEqual([
			expect.objectContaining({
				blocking: false,
				sourcePath: "upload_source_maps",
			}),
			expect.objectContaining({
				blocking: false,
				sourcePath: "env.staging.upload_source_maps",
			}),
		]);
		expect(converted.followUps.some(({ blocking }) => blocking)).toBe(false);
		expect(renderCloudflareConfig(converted)).not.toContain(
			"Migration incomplete"
		);
	});

	it("reports disabled Vite source maps as non-blocking guidance", ({
		expect,
	}) => {
		const converted = convertWranglerConfig(
			{
				compatibility_date: "2026-09-23",
				name: "example-worker",
				upload_source_maps: false,
			},
			"vite",
			[]
		);

		expect(converted.followUps).toEqual([
			expect.objectContaining({
				blocking: false,
				code: "vite-source-maps",
				message: expect.stringContaining(
					"keep `build.sourcemap` disabled for the Worker's Vite environment"
				),
				sourcePath: "upload_source_maps",
			}),
		]);
		expect(renderCloudflareConfig(converted)).not.toContain(
			"Migration incomplete"
		);
	});

	it("reports dependency instrumentation opt-outs", ({ expect }) => {
		const converted = convertWranglerConfig(
			{
				compatibility_date: "2026-09-23",
				dependencies_instrumentation: { enabled: false },
				name: "example-worker",
			},
			"vite",
			[]
		);

		expect(
			converted.followUps
				.filter(({ code }) => code === "dependencies-instrumentation-opt-out")
				.map(({ sourcePath }) => sourcePath)
		).toEqual(["dependencies_instrumentation"]);
	});

	it.for([
		["./static", undefined, ["vite-assets-directory"]],
		["./public", undefined, []],
		["./dist", "dist", []],
		["./build/client", "build/client/", []],
		["./dist/docs", "dist", ["vite-assets-directory"]],
		["./dist", undefined, ["vite-assets-directory"]],
	] as const)(
		"reports the Vite assets directory %s with build output %s only when Vite won't deploy it",
		([directory, outputDir, codes], { expect }) => {
			const source = {
				assets: { directory },
				compatibility_date: "2026-09-23",
				name: "example-worker",
			};

			expect(
				convertWranglerBuild(source, "vite", outputDir).followUps.map(
					({ code }) => code
				)
			).toEqual(codes);
		}
	);

	it("renders Wrangler tooling branches independently", ({ expect }) => {
		const result = convert(
			{
				assets: { directory: "public" },
				compatibility_date: "2026-09-23",
				define: { BASE_ONLY: '"base"' },
				env: {
					staging: {
						define: { PRODUCTION_ONLY: '"production"' },
						previews: { vars: { MODE: "preview" } },
					},
				},
				name: "example-worker",
				previews: { define: { PREVIEW_ONLY: '"preview"' } },
			},
			"wrangler"
		);

		expect(result.wranglerConfig).not.toBeNull();
		expect(result.wranglerConfig?.match(/BASE_ONLY/g)).toHaveLength(1);
		expect(result.wranglerConfig?.match(/PRODUCTION_ONLY/g)).toHaveLength(1);
		expect(result.wranglerConfig?.match(/PREVIEW_ONLY/g)).toHaveLength(1);
		expect(result).toMatchSnapshot();
	});

	it("ignores named-environment overrides for top-level-only Wrangler tooling", ({
		expect,
	}) => {
		const result = convert(
			{
				alias: { shared: "./top-level.ts" },
				compatibility_date: "2026-09-23",
				data_blobs: { DATA: "./top-level.bin" },
				dev: { generate_types: true, port: 8787 },
				env: {
					staging: {
						alias: { shared: "./staging.ts" },
						data_blobs: { DATA: "./staging.bin" },
						dev: { generate_types: false, port: 9000 },
						send_metrics: false,
						text_blobs: { TEXT: "./staging.txt" },
						wasm_modules: { WASM: "./staging.wasm" },
					},
				},
				name: "example-worker",
				send_metrics: true,
				text_blobs: { TEXT: "./top-level.txt" },
				wasm_modules: { WASM: "./top-level.wasm" },
			},
			"wrangler"
		);

		expect(result.wranglerConfig).not.toContain("staging.");
		expect(result.wranglerConfig?.match(/top-level/g)).toHaveLength(8);
		expect(result.wranglerConfig?.match(/port: 8787/g)).toHaveLength(2);
		expect(result.wranglerConfig?.match(/sendMetrics: true/g)).toHaveLength(2);
		expect(result.wranglerConfig).not.toContain("generate:");
	});

	it("omits redundant Wrangler type generation settings", ({ expect }) => {
		const baseConfig = {
			compatibility_date: "2026-09-23",
			name: "example-worker",
		};

		expect(convert(baseConfig, "wrangler").wranglerConfig).toBeNull();
		expect(
			convert({ ...baseConfig, dev: { port: 8787 } }, "wrangler").wranglerConfig
		).not.toContain("generate:");
		expect(
			convert({ ...baseConfig, dev: { generate_types: true } }, "wrangler")
				.wranglerConfig
		).toBeNull();
		expect(
			convert({ ...baseConfig, dev: { generate_types: false } }, "wrangler")
				.wranglerConfig
		).toContain("generate: false");
	});

	it("reports unknown preview fields", ({ expect }) => {
		const result = convert({
			compatibility_date: "2026-09-23",
			env: {
				staging: {
					previews: { environment_custom_option: true },
				},
			},
			name: "example-worker",
			previews: { custom_option: true },
		});

		expect(result.cloudflareConfig).toContain("previews.custom_option");
		expect(result.cloudflareConfig).toContain(
			"env.staging.previews.environment_custom_option"
		);
	});

	it("keeps build settings out of the Worker settings", ({ expect }) => {
		const source = {
			assets: { directory: "static" },
			compatibility_date: "2026-09-23",
			dev: { port: 9000 },
			env: { production: { vars: { MODE: "production" } } },
			name: "example-worker",
		};

		expect(
			convertWranglerSettings(source, []).followUps.map(({ code }) => code)
		).toEqual(["environments-migrated"]);
		expect(
			convertWranglerBuild(source, "vite").followUps.map(({ code }) => code)
		).toEqual([
			"vite-mode-environment-conflict",
			"vite-tooling-config",
			"vite-assets-directory",
			"vite-assets-directory",
		]);
		expect(convertWranglerBuild(source, "wrangler")).toMatchObject({
			followUps: [],
			toolingBase: expect.anything(),
		});
	});
});
