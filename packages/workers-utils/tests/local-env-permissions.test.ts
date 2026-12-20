import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { afterEach, describe, it, vi } from "vitest";
import { loadDevVars, loadEnv } from "../src/local-env";

vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs/promises")>();
	return { ...actual, stat: vi.fn(actual.stat) };
});

// Simulates a sandbox (e.g. macOS sandbox-exec) that denies stat on one file
// while every other path behaves normally.
function denyStatOf(fileName: string, code: string) {
	const realStat = vi.mocked(fsPromises.stat).getMockImplementation() as (
		...args: unknown[]
	) => Promise<unknown>;
	vi.mocked(fsPromises.stat).mockImplementation(((
		filePath: string,
		...rest: unknown[]
	) => {
		if (String(filePath).endsWith(fileName)) {
			return Promise.reject(
				Object.assign(
					new Error(`${code}: operation not permitted, stat '${filePath}'`),
					{ code, syscall: "stat", path: String(filePath) }
				)
			);
		}
		return realStat(filePath, ...rest);
	}) as unknown as typeof fsPromises.stat);
}

describe("env files that cannot be stat'd", () => {
	runInTempDir();

	afterEach(() => {
		vi.mocked(fsPromises.stat).mockReset();
	});

	for (const code of ["EPERM", "EACCES"]) {
		it(`loadEnv skips a .env file whose stat fails with ${code}`, async ({
			expect,
		}) => {
			denyStatOf(".env", code);

			const result = await loadEnv(process.cwd(), "production");

			expect(result.values.FILE_VALUE).toBeUndefined();
		});

		it(`loadEnv still loads other files when .env stat fails with ${code}`, async ({
			expect,
		}) => {
			fs.writeFileSync(".env.production", "MODE_VALUE=mode");
			denyStatOf(".env", code);

			const result = await loadEnv(process.cwd(), "production");

			expect(result.values.MODE_VALUE).toBe("mode");
		});

		it(`loadDevVars skips a .dev.vars file whose stat fails with ${code}`, async ({
			expect,
		}) => {
			denyStatOf(".dev.vars", code);

			await expect(loadDevVars(process.cwd())).resolves.toBeUndefined();
		});
	}
});
