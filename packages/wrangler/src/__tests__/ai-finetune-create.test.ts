import fs from "node:fs";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { http, HttpResponse } from "msw";
import { describe, it } from "vitest";
import { mockAccountId, mockApiToken } from "./helpers/mock-account-id";
import { mockConsoleMethods } from "./helpers/mock-console";
import { createFetchResult, msw } from "./helpers/msw";
import { runWrangler } from "./helpers/run-wrangler";

const MODEL = "@cf/mistral/mistral-7b-instruct-v0.2-lora";

describe("ai finetune create", () => {
	mockAccountId();
	mockApiToken();
	runInTempDir();
	mockConsoleMethods();

	it("should fail when the folder does not exist", async ({ expect }) => {
		await expect(
			runWrangler(`ai finetune create ${MODEL} my-ft ./does-not-exist`)
		).rejects.toThrow();
	});

	it("should fail when the required assets are missing", async ({ expect }) => {
		fs.mkdirSync("empty-folder");
		await expect(
			runWrangler(`ai finetune create ${MODEL} my-ft ./empty-folder`)
		).rejects.toThrow();
	});

	it("should fail when the finetune cannot be created", async ({ expect }) => {
		writeAssets();
		msw.use(
			http.post("*/accounts/:accountId/ai/finetunes", () =>
				HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 1000, message: "create failed" },
					]),
					{ status: 400 }
				)
			)
		);
		await expect(
			runWrangler(`ai finetune create ${MODEL} my-ft ./assets`)
		).rejects.toThrow();
	});

	it("should fail when uploading an asset fails", async ({ expect }) => {
		writeAssets();
		msw.use(
			http.post("*/accounts/:accountId/ai/finetunes", () =>
				HttpResponse.json(
					createFetchResult({ id: "ft-id-123", name: "my-ft", description: "" })
				)
			),
			http.post("*/accounts/:accountId/ai/finetunes/:id/finetune-assets", () =>
				HttpResponse.json(
					createFetchResult(null, false, [
						{ code: 1000, message: "upload failed" },
					]),
					{ status: 500 }
				)
			)
		);
		await expect(
			runWrangler(`ai finetune create ${MODEL} my-ft ./assets`)
		).rejects.toThrow();
	});
});

function writeAssets() {
	fs.mkdirSync("assets");
	fs.writeFileSync("assets/adapter_config.json", "{}");
	fs.writeFileSync("assets/adapter_model.safetensors", "data");
}
