import { closeSync, openSync, writeFileSync } from "node:fs";
import readline from "node:readline";
import { UserError } from "@cloudflare/workers-utils";
import { parseAndExpandDotEnv } from "@cloudflare/workers-utils/local-env";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { describe, it, vi } from "vitest";
import { parseBulkInputToObject } from "../src/deploy/helpers/parse-bulk-input";
import type { Interface } from "node:readline";

describe("parseBulkInputToObject", () => {
	runInTempDir();

	it("expands dotenv values from a file", async ({ expect }) => {
		vi.stubEnv("API_TOKEN", "process-token");
		writeFileSync(
			"secrets.env",
			[
				"VERSION=v1",
				"API_URL=https://api.example.com/$VERSION",
				"API_TOKEN=file-token",
			].join("\n")
		);

		await expect(
			parseBulkInputToObject("secrets.env", false, parseAndExpandDotEnv)
		).resolves.toEqual({
			content: {
				VERSION: "v1",
				API_URL: "https://api.example.com/v1",
				API_TOKEN: "process-token",
			},
			secretSource: "file",
			secretFormat: "dotenv",
		});
	});

	it("expands dotenv values from stdin", async ({ expect }) => {
		vi.spyOn(readline, "createInterface").mockImplementation(
			() =>
				[
					"VERSION=v1",
					"API_URL=https://api.example.com/$VERSION",
				] as unknown as Interface
		);

		await expect(
			parseBulkInputToObject(undefined, false, parseAndExpandDotEnv)
		).resolves.toEqual({
			content: {
				VERSION: "v1",
				API_URL: "https://api.example.com/v1",
			},
			secretSource: "stdin",
			secretFormat: "dotenv",
		});
	});

	it.for(["file", "stdin"])(
		"preserves literal dotenv values from %s by default",
		async (source, { expect }) => {
			vi.stubEnv("API_TOKEN", "process-token");
			vi.stubEnv("EMPTY_SECRET", "");
			const lines = [
				"API_TOKEN=file-token",
				"EMPTY_SECRET=file-value",
				"PASSWORD=pa$word",
				"REFERENCE=${API_TOKEN}",
			];
			if (source === "file") {
				writeFileSync("secrets.env", lines.join("\n"));
			} else {
				vi.spyOn(readline, "createInterface").mockImplementation(
					() => lines as unknown as Interface
				);
			}

			await expect(
				parseBulkInputToObject(source === "file" ? "secrets.env" : undefined)
			).resolves.toEqual({
				content: {
					API_TOKEN: "file-token",
					EMPTY_SECRET: "file-value",
					PASSWORD: "pa$word",
					REFERENCE: "${API_TOKEN}",
				},
				secretSource: source,
				secretFormat: "dotenv",
			});
		}
	);

	it("preserves JSON values when dotenv expansion is enabled", async ({
		expect,
	}) => {
		vi.stubEnv("API_TOKEN", "process-token");
		const content = { API_TOKEN: "${API_TOKEN}", PASSWORD: "pa$word" };
		writeFileSync("secrets.json", JSON.stringify(content));

		await expect(
			parseBulkInputToObject("secrets.json", false, parseAndExpandDotEnv)
		).resolves.toEqual({
			content,
			secretSource: "file",
			secretFormat: "json",
		});
	});

	describe.skipIf(process.platform === "win32")("/dev/fd paths", () => {
		it("reads an open file descriptor", async ({ expect }) => {
			writeFileSync("secrets.env", "API_TOKEN=file-token\n");
			const fd = openSync("secrets.env", "r");
			try {
				await expect(parseBulkInputToObject(`/dev/fd/${fd}`)).resolves.toEqual({
					content: { API_TOKEN: "file-token" },
					secretSource: "file",
					secretFormat: "dotenv",
				});
			} finally {
				closeSync(fd);
			}
		});

		// https://github.com/cloudflare/workers-sdk/issues/16425
		it("explains a closed file descriptor, as package-manager launchers leave it", async ({
			expect,
		}) => {
			writeFileSync("secrets.env", "API_TOKEN=file-token\n");
			const fd = openSync("secrets.env", "r");
			closeSync(fd);

			const error = await parseBulkInputToObject(`/dev/fd/${fd}`).catch(
				(e: unknown) => e
			);

			expect(error).toBeInstanceOf(UserError);
			expect(error).toHaveProperty(
				"message",
				[
					`Could not read "/dev/fd/${fd}": its file descriptor was closed before Wrangler could read it.`,
					"This usually happens when Wrangler is run through a package-manager launcher such as `npx` or `pnpm dlx`, which closes the descriptor that Bash process substitution (`<(...)`) passes.",
					"Pipe the secrets in and pass `/dev/stdin` as the path instead, or write them to a file.",
				].join("\n")
			);
		});
	});
});
