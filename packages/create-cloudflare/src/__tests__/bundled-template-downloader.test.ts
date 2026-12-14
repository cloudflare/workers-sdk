import { resolve } from "node:path";
import { build } from "esbuild";
import { describe, test } from "vitest";

/**
 * `create-cloudflare` inlines every dependency into `dist/cli.js`, and `degit`
 * inlines its own copy of `tar` into its bundle. The tar code we ship therefore
 * appears in neither `package.json` nor the lockfile, so no dependency audit can
 * flag it. Bundle `degit` the way the build does and inspect the tar copy it
 * brings with it.
 *
 * See https://github.com/cloudflare/workers-sdk/issues/17627
 */
const bundleTemplateDownloader = async () => {
	const { outputFiles } = await build({
		stdin: {
			contents: `export { default } from "degit";`,
			loader: "ts",
			resolveDir: resolve(__dirname, "../.."),
		},
		bundle: true,
		format: "cjs",
		logLevel: "silent",
		platform: "node",
		write: false,
	});

	return outputFiles.map((file) => file.text).join("\n");
};

describe("bundled template downloader", () => {
	test("inlines a tar copy that sanitises absolute paths", async ({ expect }) => {
		const bundle = await bundleTemplateDownloader();

		// tar 6.1.1 added stripAbsolutePath() to stop an archive entry from
		// creating or overwriting a file outside the extraction directory
		// (CVE-2021-32804).
		expect(bundle).toContain("stripAbsolutePath");
	});

	test("inlines a tar copy that limits the depth of archive paths", async ({
		expect,
	}) => {
		const bundle = await bundleTemplateDownloader();

		// tar 6.2.1 added this guard so a crafted archive cannot exhaust the
		// stack while parsing (CVE-2024-28863).
		expect(bundle).toContain("path excessively deep");
	});
});
