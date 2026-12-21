import { writeFileSync } from "node:fs";
import { logRaw, warn } from "@cloudflare/cli-shared-helpers";
import { runCommand } from "@cloudflare/cli-shared-helpers/command";
import { CancelError } from "@cloudflare/cli-shared-helpers/error";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { beforeEach, describe, test, vi } from "vitest";
import tanstackStart from "../../templates/tanstack-start/c3";
import { createTestContext } from "./helpers";

vi.mock("@cloudflare/cli-shared-helpers/command", () => ({
	runCommand: vi.fn(),
}));

vi.mock("@cloudflare/cli-shared-helpers", async (importOriginal) => ({
	...(await importOriginal<typeof import("@cloudflare/cli-shared-helpers")>()),
	warn: vi.fn(),
	logRaw: vi.fn(),
}));

async function configure(scripts: Record<string, string>) {
	writeFileSync("package.json", JSON.stringify({ scripts }));
	if (!tanstackStart.configure) {
		throw new Error("The TanStack Start template must generate the route tree");
	}
	await tanstackStart.configure(createTestContext());
}

describe("TanStack Start route tree generation", () => {
	runInTempDir();

	beforeEach(() => {
		vi.mocked(runCommand).mockReset();
		vi.mocked(warn).mockReset();
		vi.mocked(logRaw).mockReset();
	});

	test("skips projects without a generate-routes script", async ({
		expect,
	}) => {
		await configure({ dev: "vite dev" });
		expect(runCommand).not.toHaveBeenCalled();
	});

	test("runs the generate-routes script", async ({ expect }) => {
		vi.mocked(runCommand).mockResolvedValue("");
		await configure({ "generate-routes": "tsr generate" });
		expect(runCommand).toHaveBeenCalledWith(
			[expect.any(String), "run", "generate-routes"],
			expect.objectContaining({ silent: true })
		);
		expect(warn).not.toHaveBeenCalled();
	});

	test("warns and continues when generation fails", async ({ expect }) => {
		vi.mocked(runCommand).mockRejectedValue(new Error("build failed"));
		await configure({ "generate-routes": "tsr generate" });
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining("run generate-routes` in your project to retry")
		);
		expect(logRaw).toHaveBeenCalledWith(
			expect.stringContaining("build failed")
		);
	});

	test("stops when the user cancels", async ({ expect }) => {
		vi.mocked(runCommand).mockRejectedValue(new CancelError("cancelled"));
		await expect(
			configure({ "generate-routes": "tsr generate" })
		).rejects.toBeInstanceOf(CancelError);
		expect(warn).not.toHaveBeenCalled();
	});
});
