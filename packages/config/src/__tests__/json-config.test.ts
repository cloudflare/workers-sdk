import { writeFileSync } from "node:fs";
import * as path from "node:path";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { describe, it } from "vitest";
import {
	loadAndParseConfig,
	loadAndParseConfigSettings,
} from "../config-loader";
import { findConfigFile, isJsonConfigPath } from "../discover";
import { generateConfigJsonSchema } from "../json";

const filename = "cloudflare.config.json";
const ctx = { mode: "staging", isPreview: false };
const worker = { name: "example", compatibilityDate: "2026-11-01" };
const counter = {
	type: "durable-object",
	storage: "sqlite",
	container: "counter",
};

describe("JSON project config", () => {
	runInTempDir();

	it("loads resolved config and tracks the file for reloads", async ({
		expect,
	}) => {
		const config = {
			accountId: "example-account",
			worker: {
				...worker,
				entrypoint: "./src/index.ts",
				exports: { Counter: counter },
			},
			containers: [{ name: "counter", image: { dockerfile: "./Dockerfile" } }],
		};
		const text = JSON.stringify(
			{ $schema: "./config-schema.json", ...config },
			null,
			2
		);
		writeFileSync(filename, "\uFEFF" + text.replaceAll("\n", "\r\n"));

		expect(findConfigFile(process.cwd())).toBe(path.resolve(filename));
		await expect(loadAndParseConfig(filename, ctx)).resolves.toEqual({
			config,
			dependencies: new Set([path.resolve(filename)]),
		});
	});

	it("can read just the account settings", async ({ expect }) => {
		writeFileSync(filename, '{"accountId":"example-account","worker":{}}');
		await expect(loadAndParseConfigSettings(filename, ctx)).resolves.toEqual({
			settings: { accountId: "example-account" },
			dependencies: new Set([path.resolve(filename)]),
		});
	});

	it.for(['{"worker": {},}', "export default {};"])(
		"rejects %s as invalid JSON",
		async (content, { expect }) => {
			writeFileSync(filename, content);
			await expect(loadAndParseConfig(filename, ctx)).rejects.toMatchObject({
				name: "ConfigSyntaxError",
				configPath: path.resolve(filename),
			});
		}
	);

	it.for([
		{ config: null, issuePath: [] },
		{ config: { $schema: 1 }, issuePath: ["$schema"] },
		{
			config: {
				worker: { ...worker, entrypoint: { default: "./src/index.ts" } },
			},
			issuePath: ["worker", "entrypoint"],
		},
		{
			config: { worker: { ...worker, exports: { Counter: counter } } },
			issuePath: ["worker", "exports", "Counter", "container"],
		},
	])(
		"reports invalid values at $issuePath",
		async ({ config, issuePath }, { expect }) => {
			writeFileSync(filename, JSON.stringify(config));
			await expect(loadAndParseConfig(filename, ctx)).rejects.toMatchObject({
				name: "ConfigValidationError",
				issues: [expect.objectContaining({ path: issuePath })],
			});
		}
	);

	it("reports conflicting config files", ({ expect }) => {
		writeFileSync("cloudflare.config.ts", "export default {};");
		writeFileSync(filename, "{}");
		expect(() => findConfigFile(process.cwd())).toThrow(
			"Found both `cloudflare.config.ts` and `cloudflare.config.json`"
		);
	});
});

it.for(["/project/cloudflare.config.json", "C:\\project\\config.JSON"])(
	"identifies %s as a JSON config",
	(configPath, { expect }) => expect(isJsonConfigPath(configPath)).toBe(true)
);

it("generates the editor schema for the resolved config", ({ expect }) => {
	expect(generateConfigJsonSchema()).toMatchObject({
		$schema: "http://json-schema.org/draft-07/schema#",
		additionalProperties: false,
		properties: {
			$schema: { type: "string" },
			worker: {
				properties: {
					entrypoint: { type: "string" },
					env: { additionalProperties: { anyOf: expect.any(Array) } },
				},
			},
		},
	});
});
