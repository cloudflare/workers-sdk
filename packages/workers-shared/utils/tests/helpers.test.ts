import { mkdtempSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "vitest";
import {
	createAssetsCopyFilter,
	createAssetsIgnoreFunction,
	getContentType,
	InvalidAssetsIgnoreError,
} from "../helpers";

describe("assets", () => {
	const tmpDir = mkdtempSync(join(tmpdir(), "wrangler-tests"));

	describe(".assetsignore", () => {
		it("should ignore metafiles by default", async ({ expect }) => {
			const { assetsIgnoreFunction, assetsIgnoreFilePresent } =
				await createAssetsIgnoreFunction(tmpDir);

			expect(assetsIgnoreFilePresent).toBe(false);

			expect(assetsIgnoreFunction(".assetsignore")).toBeTruthy();
			expect(assetsIgnoreFunction("_redirects")).toBeTruthy();
			expect(assetsIgnoreFunction("_headers")).toBeTruthy();

			// don't ignore metafiles in child directories
			expect(assetsIgnoreFunction(join("child", ".assetsignore"))).toBeFalsy();
			expect(assetsIgnoreFunction(join("child", "_redirects"))).toBeFalsy();
			expect(assetsIgnoreFunction(join("child", "_headers"))).toBeFalsy();
		});

		it("should allow users to force opt-in metafiles", async ({ expect }) => {
			await writeFile(
				join(tmpDir, "./.assetsignore"),
				"!.assetsignore\n!_redirects\n!_headers"
			);
			const { assetsIgnoreFunction } = await createAssetsIgnoreFunction(tmpDir);

			expect(assetsIgnoreFunction(".assetsignore")).toBeFalsy();
			expect(assetsIgnoreFunction("_redirects")).toBeFalsy();
			expect(assetsIgnoreFunction("_headers")).toBeFalsy();
		});

		it("should allow users to ignore files", async ({ expect }) => {
			await writeFile(
				join(tmpDir, "./.assetsignore"),
				"logo.png\nchild/**/*.svg\n!child/nope.svg\n/*.js"
			);
			const { assetsIgnoreFunction } = await createAssetsIgnoreFunction(tmpDir);

			expect(assetsIgnoreFunction("abc")).toBeFalsy();
			expect(assetsIgnoreFunction("logo.png")).toBeTruthy();
			expect(assetsIgnoreFunction(join("child", "logo.png"))).toBeTruthy();
			expect(assetsIgnoreFunction("foo.js")).toBeTruthy();
			expect(assetsIgnoreFunction(join("child", "foo.js"))).toBeFalsy();
			expect(assetsIgnoreFunction(join("child", "yup.svg"))).toBeTruthy();
			expect(
				assetsIgnoreFunction(join("child", "a", "b", "c", "yup.svg"))
			).toBeTruthy();
			expect(assetsIgnoreFunction(join("child", "nope.svg"))).toBeFalsy();
		});

		it.for(["", "\ufeff"])(
			"reads CRLF-separated UTF-8 patterns with an optional BOM (%j)",
			async (bom, { expect }) => {
				await writeFile(
					join(tmpDir, ".assetsignore"),
					`${bom}café.txt\r\nchild/*.txt\r\n!child/keep.txt\r\n`
				);
				const { assetsIgnoreFunction, assetsIgnoreFilePresent } =
					await createAssetsIgnoreFunction(tmpDir);

				expect(assetsIgnoreFilePresent).toBe(true);
				expect(assetsIgnoreFunction("café.txt")).toBe(true);
				expect(assetsIgnoreFunction("child/ignore.txt")).toBe(true);
				expect(assetsIgnoreFunction("child/keep.txt")).toBe(false);
			}
		);

		it.for([
			["UTF-16 LE", Buffer.from("\ufeffignored.txt", "utf16le")],
			["UTF-16 BE", Buffer.from("\ufeffignored.txt", "utf16le").swap16()],
			["UTF-16 without a BOM", Buffer.from("ignored.txt", "utf16le")],
			["invalid UTF-8", Buffer.from([0xff])],
			["null characters", Buffer.from("ignored\0.txt")],
		] as const)(
			"rejects %s instead of ignoring its patterns",
			async ([, contents], { expect }) => {
				await writeFile(join(tmpDir, ".assetsignore"), contents);

				await expect(createAssetsIgnoreFunction(tmpDir)).rejects.toBeInstanceOf(
					InvalidAssetsIgnoreError
				);
				await expect(createAssetsIgnoreFunction(tmpDir)).rejects.toThrow(
					"Save the file as UTF-8 and try again."
				);
			}
		);

		it("preserves an intentionally empty ignore file", async ({ expect }) => {
			await writeFile(join(tmpDir, ".assetsignore"), "");
			const { assetsIgnoreFunction, assetsIgnoreFilePresent } =
				await createAssetsIgnoreFunction(tmpDir);

			expect(assetsIgnoreFilePresent).toBe(true);
			expect(assetsIgnoreFunction("keep.txt")).toBe(false);
			expect(assetsIgnoreFunction(".assetsignore")).toBe(true);
		});
	});

	describe("createAssetsCopyFilter", () => {
		it.for([undefined, "", "/notes.txt\n"])(
			"applies fallback rules only if .assetsignore is absent (%j)",
			async (rules, { expect }) => {
				const root = await mkdtemp(join(tmpdir(), "assets-fallback-"));
				await mkdir(join(root, "cache"));
				await writeFile(join(root, "notes.txt"), "notes");
				if (rules !== undefined) {
					await writeFile(join(root, ".assetsignore"), rules);
				}
				const filter = await createAssetsCopyFilter(root, ["/cache/"]);
				await expect(filter("cache")).resolves.toBe(rules !== undefined);
				await expect(filter("notes.txt")).resolves.toBe(!rules);
			}
		);

		it("keeps root asset metadata even when the rules exclude it", async ({
			expect,
		}) => {
			await writeFile(join(tmpDir, ".assetsignore"), "*\n");
			const filter = await createAssetsCopyFilter(tmpDir);

			await expect(filter(".assetsignore")).resolves.toBe(true);
			await expect(filter("_headers")).resolves.toBe(true);
			await expect(filter("_redirects")).resolves.toBe(true);
			await expect(filter("nested/_headers")).resolves.toBe(false);
		});

		it("applies directory-only rules according to the entry's actual type", async ({
			expect,
		}) => {
			await writeFile(join(tmpDir, ".assetsignore"), "/cache-*/\n");
			await writeFile(join(tmpDir, "cache-file"), "asset");
			await mkdir(join(tmpDir, "cache-directory"));
			const filter = await createAssetsCopyFilter(tmpDir);

			await expect(filter("cache-file")).resolves.toBe(true);
			await expect(filter("cache-directory")).resolves.toBe(false);
		});
	});
});

describe("getContentType", () => {
	it("should return 'text/javascript", ({ expect }) => {
		const contentType = getContentType("/_astro/sponsors.CIiPz7eJ.js");
		expect(contentType).toBe("text/javascript; charset=utf-8");
	});
});
