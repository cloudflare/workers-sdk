import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { cloudflare } from "@cloudflare/vite-plugin";
import { removeDirSync } from "@cloudflare/workers-utils";
import { createBuilder, createServer, preview } from "vite";
import { afterEach, describe, test } from "vitest";
import type { Logger } from "vite";

const FIXTURES_ROOT = path.resolve(__dirname, "fixtures", "request-logging");

function createCapturingLogger(): { logger: Logger; messages: string[] } {
	const messages: string[] = [];
	const logger: Logger = {
		info: (message) => messages.push(message),
		warn: (message) => messages.push(message),
		warnOnce: (message) => messages.push(message),
		error: (message) => messages.push(message),
		clearScreen: () => {},
		hasErrorLogged: () => false,
		hasWarned: false,
	};
	return { logger, messages };
}

/**
 * Miniflare's per-request log lines look like `GET / 200 OK (1ms)` once their
 * ANSI colour codes are stripped.
 */
function requestLines(messages: string[]): string[] {
	return messages.filter((message) =>
		/^GET \/\S* \d{3} .*\(\d+ms\)/.test(stripVTControlCharacters(message))
	);
}

/**
 * Request log lines are emitted asynchronously (via a `waitUntil` loopback
 * fetch), so give the buggy behaviour a chance to surface before asserting it
 * doesn't.
 */
async function waitForRequestLinesToSurface(messages: string[]) {
	const deadline = Date.now() + 3_000;
	while (Date.now() < deadline && requestLines(messages).length === 0) {
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

// Reference: https://github.com/cloudflare/workers-sdk/issues/16605
// `vite dev` sets `logRequests: false` on its Miniflare options, but
// `vite preview` does not, so preview inherits Miniflare's default (`true`)
// and logs a line for every request that dev does not.
describe("request logging in dev and preview", () => {
	const roots: string[] = [];

	afterEach(() => {
		for (const root of roots.splice(0)) {
			removeDirSync(root);
		}
	});

	// Each test gets its own root, so building it can't race with other specs
	// that build the shared fixture.
	function createWorker() {
		fs.mkdirSync(FIXTURES_ROOT, { recursive: true });
		const root = fs.realpathSync(
			fs.mkdtempSync(path.join(FIXTURES_ROOT, "case-"))
		);
		roots.push(root);
		fs.mkdirSync(path.join(root, "src"));
		fs.writeFileSync(
			path.join(root, "cloudflare.config.ts"),
			[
				"import { defineConfig } from '@cloudflare/config';",
				"export default defineConfig({",
				"  worker: {",
				"    name: 'worker',",
				"    entrypoint: './src/index.ts',",
				"    compatibilityDate: '2024-12-30',",
				"  },",
				"});",
			].join("\n")
		);
		fs.writeFileSync(
			path.join(root, "src/index.ts"),
			"export default { fetch: () => new Response('Hello World!') };"
		);
		return root;
	}

	test("preview does not log a line for every request, matching dev", async ({
		expect,
	}) => {
		const root = createWorker();

		// Build the Worker so there is a build output to preview.
		const builder = await createBuilder({
			root,
			configFile: false,
			logLevel: "silent",
			plugins: [cloudflare({ inspectorPort: false, persistState: false })],
		});
		await builder.buildApp();

		const { logger, messages } = createCapturingLogger();
		const previewServer = await preview({
			root,
			configFile: false,
			customLogger: logger,
			logLevel: "info",
			preview: { port: 0 },
			plugins: [cloudflare({ inspectorPort: false, persistState: false })],
		});
		try {
			const url = previewServer.resolvedUrls?.local[0];
			assert(url);
			const response = await fetch(url);
			expect(await response.text()).toBe("Hello World!");

			await waitForRequestLinesToSurface(messages);
			expect(requestLines(messages)).toEqual([]);
		} finally {
			await previewServer.close();
		}
	});

	test("dev does not log a line for every request", async ({ expect }) => {
		const root = createWorker();
		const { logger, messages } = createCapturingLogger();
		const server = await createServer({
			root,
			configFile: false,
			customLogger: logger,
			logLevel: "info",
			plugins: [cloudflare({ inspectorPort: false, persistState: false })],
		});
		try {
			await server.listen(0);
			const url = server.resolvedUrls?.local[0];
			assert(url);
			const response = await fetch(url);
			expect(await response.text()).toBe("Hello World!");

			await waitForRequestLinesToSurface(messages);
			expect(requestLines(messages)).toEqual([]);
		} finally {
			await server.close();
		}
	});
});
