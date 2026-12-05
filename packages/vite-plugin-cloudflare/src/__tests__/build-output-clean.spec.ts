import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { BUILD_OUTPUT_ROOT } from "@cloudflare/build-output-utils";
import { cloudflare } from "@cloudflare/vite-plugin";
import { resolveConfig } from "vite";
import { afterEach, beforeEach, test } from "vitest";

const fixturesPath = fileURLToPath(new URL("./fixtures", import.meta.url));

let root: string;

beforeEach(() => {
	// A copy, so that the shared fixture's Build Output is never touched
	root = fs.mkdtempSync(path.join(os.tmpdir(), "vite-plugin-clean-"));
	fs.cpSync(fixturesPath, root, { recursive: true });
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

test("resolving the config with the `build` command does not delete the previous Build Output", async ({
	expect,
}) => {
	// Tools such as `vp lint` resolve the config as `build` without running a build
	const marker = path.join(path.resolve(root, BUILD_OUTPUT_ROOT), "marker.txt");
	fs.mkdirSync(path.dirname(marker), { recursive: true });
	fs.writeFileSync(marker, "previous build");

	await resolveConfig(
		{
			root,
			logLevel: "silent",
			plugins: [cloudflare({ inspectorPort: false, persistState: false })],
		},
		"build"
	);

	expect(fs.existsSync(marker)).toBe(true);
});
