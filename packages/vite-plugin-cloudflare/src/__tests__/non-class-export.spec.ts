import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { Miniflare } from "miniflare";
import { createServer } from "vite";
import { afterEach, describe, test, vi } from "vitest";
import type { ViteDevServer } from "vite";

const fixturePath = fileURLToPath(
	new URL("./fixtures/non-class-export", import.meta.url)
);

describe("Worker entry exporting a non-class function", () => {
	let server: ViteDevServer | undefined;

	afterEach(async () => {
		vi.restoreAllMocks();
		await server?.close();
		server = undefined;
	});

	// Reference: https://github.com/cloudflare/workers-sdk/issues/17608
	test("does not update Miniflare after starting it", async ({ expect }) => {
		const setOptions = vi.spyOn(Miniflare.prototype, "setOptions");

		server = await createServer({
			root: fixturePath,
			logLevel: "silent",
			plugins: [cloudflare({ inspectorPort: false, persistState: false })],
		});
		await server.listen();

		const address = server.resolvedUrls?.local[0];
		if (!address) {
			throw new Error("Server address is undefined");
		}
		const response = await fetch(address);
		expect(await response.text()).toBe("Hello World!");

		// Miniflare is started once with the options derived from the config,
		// so there is nothing to update
		expect(setOptions).not.toHaveBeenCalled();
	});
});
