import * as os from "node:os";
import * as path from "node:path";
import { beforeEach, describe, it, vi } from "vitest";
import {
	loadAndParseConfig,
	loadAndParseConfigSettings,
} from "../config-loader";
import { defineContainer } from "../definition";
import { ConfigValidationError } from "../errors";
import { exports as workerExports } from "../exports";
import { loadConfig } from "../load";

// `loadConfig` imports the file through `module.registerHooks`, which Vitest's
// module runner bypasses (see `load.test.ts`). Mock it to return the module's
// default export, so these tests cover what the load functions do with it.
vi.mock("../load", async (importOriginal) => ({
	...(await importOriginal<typeof import("../load")>()),
	loadConfig: vi.fn(),
}));

const configPath = "/project/cloudflare.config.ts";
const ctx = { isPreview: false, mode: undefined };
const dependencies = new Set([configPath, "/project/shared.ts"]);

function mockDefaultExport(config: unknown): void {
	vi.mocked(loadConfig).mockResolvedValue({ config, dependencies });
}

beforeEach(() => {
	vi.mocked(loadConfig).mockReset();
});

describe("loadAndParseConfig", () => {
	it("returns the parsed config and the files imported while loading it", async ({
		expect,
	}) => {
		mockDefaultExport({
			accountId: "account-id",
			worker: {
				name: "my-worker",
				compatibilityDate: "2026-09-02",
				entrypoint: { default: "/project/src/index.ts" },
			},
		});

		await expect(loadAndParseConfig(configPath, ctx)).resolves.toEqual({
			config: {
				accountId: "account-id",
				worker: {
					name: "my-worker",
					compatibilityDate: "2026-09-02",
					entrypoint: "/project/src/index.ts",
				},
			},
			dependencies,
		});
		expect(loadConfig).toHaveBeenCalledWith(configPath);
	});

	it("throws a ConfigValidationError when the config is invalid", async ({
		expect,
	}) => {
		mockDefaultExport({
			worker: { name: "my-worker", compatibilityDate: 42 },
		});

		const error: unknown = await loadAndParseConfig(configPath, ctx).catch(
			(e: unknown) => e
		);

		expect(error).toBeInstanceOf(ConfigValidationError);
		expect(error).toMatchObject({
			name: "ConfigValidationError",
			configPath: path.resolve(configPath),
			issues: [
				expect.objectContaining({ path: ["worker", "compatibilityDate"] }),
			],
		});
		expect((error as Error).message).toMatchInlineSnapshot(`
			"Invalid \`cloudflare.config.ts\`:
			✖ Invalid input: expected string, received number
			  → at worker.compatibilityDate"
		`);
	});

	it("reports Worker reference issues together with schema issues", async ({
		expect,
	}) => {
		const container = defineContainer({
			name: "my-container",
			image: { dockerfile: "./Dockerfile" },
		});
		mockDefaultExport({
			worker: {
				name: "my-worker",
				compatibilityDate: 42,
				exports: {
					MyContainer: workerExports.durableObject({
						storage: "sqlite",
						container,
					}),
				},
			},
		});

		const error: unknown = await loadAndParseConfig(configPath, ctx).catch(
			(e: unknown) => e
		);

		expect(error).toBeInstanceOf(ConfigValidationError);
		expect((error as Error).message).toMatchInlineSnapshot(`
			"Invalid \`cloudflare.config.ts\`:
			✖ Invalid input: expected string, received number
			  → at worker.compatibilityDate
			✖ The referenced Container "my-container" is not included in the \`containers\` array.
			  → at worker.exports.MyContainer.container"
		`);
	});

	it("reports the config path as an absolute path", async ({ expect }) => {
		mockDefaultExport({ worker: { name: 42 } });

		await expect(
			loadAndParseConfig("./cloudflare.config.ts", ctx)
		).rejects.toMatchObject({
			configPath: path.resolve("cloudflare.config.ts"),
		});
	});

	it("rethrows errors from loading the file unchanged", async ({ expect }) => {
		const loadError = new Error(
			`The config file "${configPath}" does not have a default export.`
		);
		vi.mocked(loadConfig).mockRejectedValue(loadError);

		const error: unknown = await loadAndParseConfig(configPath, ctx).catch(
			(e: unknown) => e
		);

		expect(error).toBe(loadError);
		expect(error).not.toBeInstanceOf(ConfigValidationError);
	});
});

describe("loadAndParseConfigSettings", () => {
	it("returns the parsed settings and the files imported while loading it", async ({
		expect,
	}) => {
		mockDefaultExport({
			accountId: "account-id",
			complianceRegion: "fedramp-high",
			// Only the settings are validated
			worker: { invalid: true },
		});

		await expect(loadAndParseConfigSettings(configPath, ctx)).resolves.toEqual({
			settings: {
				accountId: "account-id",
				complianceRegion: "fedramp-high",
			},
			dependencies,
		});
	});

	it("throws a ConfigValidationError when the settings are invalid", async ({
		expect,
	}) => {
		mockDefaultExport({ accountId: 42 });

		const error: unknown = await loadAndParseConfigSettings(
			configPath,
			ctx
		).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(ConfigValidationError);
		expect(error).toMatchObject({
			configPath: path.resolve(configPath),
			issues: [expect.objectContaining({ path: ["accountId"] })],
		});
		expect((error as Error).message).toMatchInlineSnapshot(`
			"Invalid \`cloudflare.config.ts\`:
			✖ Invalid input: expected string, received number
			  → at accountId"
		`);
	});

	it("rethrows errors from loading the file unchanged", async ({ expect }) => {
		const loadError = new SyntaxError("Unexpected token");
		vi.mocked(loadConfig).mockRejectedValue(loadError);

		await expect(loadAndParseConfigSettings(configPath, ctx)).rejects.toBe(
			loadError
		);
	});
});

it.for([
	["loadAndParseConfig", loadAndParseConfig],
	["loadAndParseConfigSettings", loadAndParseConfigSettings],
] as const)(
	"%s reports the loaded file's path when config code changes the working directory",
	async ([, load], { expect, onTestFinished }) => {
		const cwd = process.cwd();
		onTestFinished(() => process.chdir(cwd));
		mockDefaultExport(() => {
			process.chdir(os.tmpdir());
			return { accountId: 42 };
		});

		await expect(load("./cloudflare.config.ts", ctx)).rejects.toMatchObject({
			configPath: path.join(cwd, "cloudflare.config.ts"),
		});
	}
);
