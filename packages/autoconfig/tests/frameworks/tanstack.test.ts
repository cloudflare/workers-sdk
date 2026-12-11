import { describe, it } from "vitest";
import { TanstackStart } from "../../src/frameworks/tanstack";

describe("TanStack Start framework", () => {
	// TanStack Start builds and runs through `vite build` and `vite dev`, which accept `--mode`
	it("accepts Cloudflare modes", ({ expect }) => {
		const framework = new TanstackStart({
			id: "tanstack-start",
			name: "TanStack Start",
		});

		expect(framework.supportsMode).toBe(true);
	});
});
