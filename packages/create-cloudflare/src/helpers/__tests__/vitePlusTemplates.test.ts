import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { VITE_PLUS_VERSION } from "helpers/vitePlus";
import { test } from "vitest";
import type { PackageJson } from "types";

const templatesDir = join(__dirname, "../../../templates");

test("the built-in templates pin the `vite-plus` release that `VITE_PLUS_NODE_VERSION` is taken from", ({
	expect,
}) => {
	const pins = Object.fromEntries(
		readdirSync(templatesDir, { recursive: true, encoding: "utf8" })
			.filter(
				(file) =>
					basename(file) === "package.json" && !file.includes("node_modules")
			)
			.flatMap((file) => {
				const { dependencies, devDependencies } = JSON.parse(
					readFileSync(join(templatesDir, file), "utf8")
				) as PackageJson;
				const pin =
					dependencies?.["vite-plus"] ?? devDependencies?.["vite-plus"];
				return pin ? [[file, pin]] : [];
			})
	);

	expect(Object.keys(pins).length).toBeGreaterThan(0);
	for (const [file, pin] of Object.entries(pins)) {
		expect(pin, file).toBe(VITE_PLUS_VERSION);
	}
});
