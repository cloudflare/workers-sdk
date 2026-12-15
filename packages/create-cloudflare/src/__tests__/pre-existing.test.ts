import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { removeDir } from "@cloudflare/workers-utils";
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

	it("keeps Wrangler output visible when downloading an existing Worker", async ({
		expect,
		onTestFinished,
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
			onTestFinished(() => removeDir(downloadPath));
			expect(command).toEqual(
				expect.arrayContaining([
					"--from-dash",
					existingScript,
					"--no-delegate-c3",
				])
			);
			expect(options.silent).toBe(false);
			const workerPath = join(downloadPath, existingScript);
			await mkdir(join(workerPath, "src"), { recursive: true });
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
	});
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
