import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "vitest";
import { isBuild, rootDir } from "../../../__test-utils__";

test.runIf(isBuild)(
	"emits source maps and sets `upload_source_maps` to `true` by default when observability is enabled",
	({ expect }) => {
		const outputDir = path.join(rootDir, "dist", "observability", "worker");
		const wranglerConfig = JSON.parse(
			fs.readFileSync(path.join(outputDir, "wrangler.json"), "utf-8")
		);
		expect(wranglerConfig.upload_source_maps).toBe(true);
		expect(
			fs.existsSync(path.join(outputDir, `${wranglerConfig.main}.map`))
		).toBe(true);
	}
);
