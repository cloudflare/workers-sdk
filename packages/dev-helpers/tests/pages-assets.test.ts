import { generateASSETSBinding } from "@cloudflare/dev-helpers/pages-assets";
import { runInTempDir, seed } from "@cloudflare/workers-utils/test-helpers";
import { Request } from "miniflare";
import { test, vi } from "vitest";

runInTempDir();

test("applies Pages headers from repeated path blocks", async ({
	expect,
	onTestFinished,
}) => {
	await seed({
		"public/index.html": "hello",
		"public/_headers":
			"/*\n  X-Example: first\n\n/*\n  ! X-Example\n  ! Content-Type\n  x-example: second\n  X-Other: kept\n",
	});
	const controller = new AbortController();
	onTestFinished(() => controller.abort());
	const fetch = await generateASSETSBinding({
		directory: "public",
		log: {
			debug: vi.fn(),
			log: vi.fn(),
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
		},
		signal: controller.signal,
	});
	const response = await fetch(new Request("https://example.com/"));
	expect(response.status).toBe(200);
	expect(await response.text()).toBe("hello");
	expect(response.headers.get("x-example")).toBe("first, second");
	expect(response.headers.get("x-other")).toBe("kept");
	expect(response.headers.has("content-type")).toBe(false);
});
