import assert from "node:assert";
import * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { removeDirSync } from "@cloudflare/workers-utils";
import { createServer } from "vite";
import { afterEach, beforeEach, test } from "vitest";

const fixturesPath = fileURLToPath(new URL("./fixtures", import.meta.url));
const require = createRequire(import.meta.url);
const fsPromises: typeof import("node:fs/promises") = require("node:fs/promises");

/**
 * Resolves `target` the way a case-insensitive filesystem (such as the macOS
 * and Windows defaults) would: each segment matches an entry of any case.
 */
function resolveCaseInsensitively(target: string): string {
	const { root } = path.parse(target);
	let resolved = root;
	for (const segment of target.slice(root.length).split(path.sep)) {
		if (segment === "") {
			continue;
		}
		const candidate = path.join(resolved, segment);
		if (fs.existsSync(candidate)) {
			resolved = candidate;
			continue;
		}
		let entries: string[];
		try {
			entries = fs.readdirSync(resolved);
		} catch {
			return candidate;
		}
		const match = entries.find(
			(entry) => entry.toLowerCase() === segment.toLowerCase()
		);
		resolved = path.join(resolved, match ?? segment);
	}
	return resolved;
}

const originalStat = fsPromises.stat;
const originalReadFile = fsPromises.readFile;

// Emulate a case-insensitive filesystem for `stat()` and `readFile()`, so the
// test reproduces what happens on macOS and Windows on any CI runner.
beforeEach(() => {
	fsPromises.stat = ((target: fs.PathLike, ...args: unknown[]) =>
		(originalStat as (...a: unknown[]) => unknown)(
			typeof target === "string" ? resolveCaseInsensitively(target) : target,
			...args
		)) as typeof fsPromises.stat;
	fsPromises.readFile = ((target: unknown, ...args: unknown[]) =>
		(originalReadFile as (...a: unknown[]) => unknown)(
			typeof target === "string" ? resolveCaseInsensitively(target) : target,
			...args
		)) as typeof fsPromises.readFile;
	syncBuiltinESMExports();
});

afterEach(() => {
	fsPromises.stat = originalStat;
	fsPromises.readFile = originalReadFile;
	syncBuiltinESMExports();
});

test("matches HTML paths case-sensitively in dev on a case-insensitive filesystem", async ({
	expect,
}) => {
	const root = fs.mkdtempSync(path.join(fixturesPath, "html-path-case-"));
	fs.mkdirSync(path.join(root, "public"));
	fs.writeFileSync(
		path.join(root, "public", "page.html"),
		"<p>Public page</p>"
	);
	fs.writeFileSync(path.join(root, "about.html"), "<p>Root page</p>");
	fs.writeFileSync(
		path.join(root, "cloudflare.config.ts"),
		`
		import { defineConfig } from "@cloudflare/config";
		export default defineConfig({ worker: {
			name: "html-path-case",
			compatibilityDate: "2024-12-30",
			assets: {},
		} });
	`
	);

	const server = await createServer({
		root,
		configFile: false,
		logLevel: "silent",
		plugins: [cloudflare({ inspectorPort: false, persistState: false })],
	});
	try {
		await server.listen(0);
		const serverUrl = server.resolvedUrls?.local[0];
		assert(serverUrl);

		// The exact case still matches, as it does in production.
		const publicPage = await fetch(new URL("/page", serverUrl));
		expect(publicPage.status).toBe(200);
		expect(await publicPage.text()).toContain("Public page");
		const rootPage = await fetch(new URL("/about", serverUrl));
		expect(rootPage.status).toBe(200);
		expect(await rootPage.text()).toContain("Root page");

		// A different case misses, as it does in `vite preview` and production.
		for (const pathname of ["/Page", "/PAGE.html", "/About", "/ABOUT.html"]) {
			const response = await fetch(new URL(pathname, serverUrl));
			const body = await response.text();
			expect(
				{ pathname, status: response.status },
				`${pathname} should miss`
			).toEqual({ pathname, status: 404 });
			expect(body).not.toContain("Public page");
			expect(body).not.toContain("Root page");
		}
	} finally {
		await server.close();
		removeDirSync(root);
	}
});
