import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve, sep } from "node:path";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { describe, test } from "vitest";
import { runCommand } from "../command";

describe.runIf(process.platform === "win32")("Windows batch commands", () => {
	runInTempDir();

	test.for(["print-own-dir", "print-own-dir.cmd"])(
		"resolves %s from PATH with its own directory",
		async (command, { expect }) => {
			const binDir = resolve("bin with spaces");
			const cwd = resolve("project");
			mkdirSync(binDir);
			mkdirSync(cwd);
			// Package manager launchers use %~dp0 to find files beside the batch file.
			writeFileSync(join(binDir, "print-own-dir.cmd"), "@echo %~dp0\r\n");
			const pathKey =
				Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ??
				"PATH";

			const output = await runCommand([command], {
				cwd,
				env: {
					[pathKey]: `${binDir}${delimiter}${process.env[pathKey] ?? ""}`,
				},
				silent: true,
				useSpinner: false,
			});

			expect(output.trim().toLowerCase()).toBe(`${binDir}${sep}`.toLowerCase());
		}
	);
});
