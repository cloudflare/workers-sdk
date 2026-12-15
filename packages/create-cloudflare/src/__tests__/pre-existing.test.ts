import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { CancelError } from "@cloudflare/cli-shared-helpers/error";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { describe, it, vi } from "vitest";
import {
	buildConfigure,
	copyExistingWorkerFiles,
} from "../../templates/pre-existing/c3";
import type { ConfigureParams } from "../../templates/pre-existing/c3";
import type { C3Context } from "types";

vi.mock("@cloudflare/cli-shared-helpers/command");

describe("copyExistingWorkerFiles", () => {
	runInTempDir();

	it("propagates a cancelled Wrangler download unchanged", async ({
		expect,
	}) => {
		const cancellation = new CancelError("Command cancelled", "SIGINT");
		vi.mocked(runCommand).mockRejectedValueOnce(cancellation);
		await expect(
			copyExistingWorkerFiles({
				args: { existingScript: "existing-worker" },
				project: { path: process.cwd() },
			} as C3Context)
		).rejects.toBe(cancellation);
	});

	it("reports a failed Wrangler download before copying any files", async ({
		expect,
	}) => {
		const cause = new Error();
		vi.mocked(runCommand).mockRejectedValueOnce(cause);
		const projectPath = process.cwd();
		await expect(
			copyExistingWorkerFiles({
				args: { existingScript: "existing-worker" },
				project: { path: projectPath },
			} as C3Context)
		).rejects.toMatchObject({
			message: "Failed to download existing Worker files.",
			cause,
		});
		expect(existsSync(join(projectPath, "src"))).toBe(false);
	});

	it("keeps Wrangler output visible when downloading an existing Worker", async ({
		expect,
	}) => {
		const existingScript = "existing-worker";
		const projectPath = process.cwd();
		const ctx = {
			args: { existingScript },
			project: { path: projectPath },
		} as C3Context;
		vi.mocked(runCommand).mockImplementationOnce(async (command, options) => {
			const downloadPath = options?.cwd;
			if (!downloadPath) {
				throw new Error("Expected a temporary download directory");
			}
			expect(command).toEqual(
				expect.arrayContaining([
					"--from-dash",
					existingScript,
					"--no-delegate-c3",
				])
			);
			expect(options.silent).toBe(false);
			expect(options.ignoreStdin).toBe(true);
			const workerPath = join(downloadPath, existingScript);
			await mkdir(join(workerPath, "src", "lib"), { recursive: true });
			await writeFile(
				join(workerPath, "src", "lib", "nested.js"),
				"export {};"
			);
			await writeFile(
				join(workerPath, "src", "index.js"),
				"export default {};"
			);
			await writeFile(join(workerPath, "wrangler.jsonc"), "{}");
			return "";
		});

		await copyExistingWorkerFiles(ctx);
		expect(await readFile(join(projectPath, "src", "index.js"), "utf8")).toBe(
			"export default {};"
		);
		expect(await readFile(join(projectPath, "wrangler.jsonc"), "utf8")).toBe(
			"{}"
		);
		expect(
			await readFile(join(projectPath, "src", "lib", "nested.js"), "utf8")
		).toBe("export {};");
	});

	it.for(["wrangler.jsonc", "wrangler.json", "wrangler.toml"])(
		"preserves an existing %s without copying sources",
		async (configFile, { expect }) => {
			const projectPath = process.cwd();
			const configPath = join(projectPath, configFile);
			const existingScript = "existing-worker";
			await writeFile(configPath, '{"name":"keep-me"}');
			vi.mocked(runCommand).mockImplementationOnce(
				async (_command, options) => {
					if (!options?.cwd) {
						throw new Error("Expected a temporary download directory");
					}
					const source = join(options.cwd, existingScript);
					await mkdir(join(source, "src"), { recursive: true });
					await writeFile(
						join(source, "src", "index.js"),
						"export default {};"
					);
					await writeFile(join(source, "wrangler.jsonc"), "{}");
					return "";
				}
			);
			await expect(
				copyExistingWorkerFiles({
					args: { existingScript },
					project: { path: projectPath },
				} as C3Context)
			).rejects.toThrow(`${configFile} already exists`);
			expect(existsSync(join(projectPath, "src"))).toBe(false);
			expect(await readFile(configPath, "utf8")).toBe('{"name":"keep-me"}');
		}
	);
});

describe("configure function", () => {
	const ctx = {
		args: { deploy: true },
	} as C3Context;

	it("should successfully configure when login is successful", async ({
		expect,
	}) => {
		const params: ConfigureParams = {
			login: vi.fn().mockResolvedValue(true),
			chooseAccount: vi.fn().mockResolvedValue(undefined),
			copyFiles: vi.fn().mockResolvedValue(undefined),
		};

		const configure = buildConfigure(params);
		await configure(ctx);

		expect(params.login).toHaveBeenCalledWith(ctx);
		expect(params.chooseAccount).toHaveBeenCalledWith(ctx);
		expect(params.copyFiles).toHaveBeenCalledWith(ctx);
		expect(ctx.args.deploy).toBe(false);
	});

	it("should throw an error when login fails", async ({ expect }) => {
		const params: ConfigureParams = {
			login: vi.fn().mockResolvedValue(false),
			chooseAccount: vi.fn(),
			copyFiles: vi.fn(),
		};

		const configure = buildConfigure(params);
		await expect(configure(ctx)).rejects.toThrow(
			"Failed to login to Cloudflare"
		);
		expect(params.chooseAccount).not.toHaveBeenCalled();
		expect(params.copyFiles).not.toHaveBeenCalled();
	});
});
