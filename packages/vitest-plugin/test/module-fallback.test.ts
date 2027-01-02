import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { removeDirSync } from "@cloudflare/workers-utils";
import { Request } from "miniflare";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { createViteServer } from "vitest/node";
import { realPackagePath } from "../src/pool/helpers";
import {
	decodeEncodedSpecifier,
	encodeRedirectLocation,
	handleModuleFallbackRequest,
} from "../src/pool/module-fallback";
import {
	ENCODED_PATH_PREFIX,
	markCreateRequireUrl,
} from "../src/shared/module-path";
import type { Vite } from "vitest/node";

// The fallback handler only reads `vite.environments.ssr.config` and
// `vite.environments.ssr.pluginContainer.resolveId`, and only when a specifier
// can't be resolved directly from the filesystem. Returning `null` mimics Vite
// failing to resolve, exercising the 404 fall-through.
function fakeVite(): Vite.ViteDevServer {
	return {
		environments: {
			ssr: {
				config: { resolve: { preserveSymlinks: false } },
				pluginContainer: {
					resolveId: async () => null,
				},
			},
		},
	} as unknown as Vite.ViteDevServer;
}

// As above, but Vite resolves every specifier to `id`. Used to drive the
// handler to a specific `filePath` without touching the filesystem.
//
// Note the built-in module list is a build-time define, stubbed to `[]` for
// these unit tests (see `vitest.config.mts`), so the `workerdBuiltinModules`
// branch in `resolve()` can't be exercised here. Resolving through Vite to the
// same rooted path that branch would have produced reaches the same place.
function fakeViteResolvingTo(id: string): Vite.ViteDevServer {
	return {
		environments: {
			ssr: {
				config: { resolve: { preserveSymlinks: false } },
				pluginContainer: {
					resolveId: async () => ({ id }),
				},
			},
		},
	} as unknown as Vite.ViteDevServer;
}

/** Creates a Vite server stub that resolves selected specifiers. */
function fakeViteResolving(
	resolvedIds: Record<string, string>
): Vite.ViteDevServer {
	return {
		environments: {
			ssr: {
				config: { resolve: { preserveSymlinks: false } },
				pluginContainer: {
					resolveId: async (specifier: string) => {
						const id = resolvedIds[specifier];
						return id === undefined ? null : { id };
					},
				},
			},
		},
	} as unknown as Vite.ViteDevServer;
}

function moduleFallbackRequest(options: {
	method: "import" | "require";
	specifier: string;
	referrer: string;
	rawSpecifier?: string;
}): Request {
	const url = new URL("http://localhost/");
	// `URLSearchParams` handles transport encoding, so the handler reads back the
	// exact `specifier`/`referrer` string — just as it would from `workerd`.
	url.searchParams.set("specifier", options.specifier);
	url.searchParams.set("referrer", options.referrer);
	if (options.rawSpecifier !== undefined) {
		url.searchParams.set("rawSpecifier", options.rawSpecifier);
	}
	return new Request(url.href, {
		headers: { "X-Resolve-Method": options.method },
	});
}

/** Creates a Workerd V2 module fallback request. */
function v2ModuleFallbackRequest(options: {
	type: "import" | "require" | "internal";
	specifier: string;
	referrer: string;
	rawSpecifier?: string;
}): Request {
	return new Request("http://localhost/", {
		method: "POST",
		body: JSON.stringify(options),
	});
}

// `workerd` hands the fallback service POSIX-style, root-anchored specifiers,
// even on Windows: a real path like `C:\a\b` arrives as `/C:/a/b`. The handler
// relies on that shape (it runs `posixPath.dirname()` on the referrer and only
// strips a *leading* slash to recover a Windows `fs` path). Building request
// inputs with `path.join()` would send backslash, un-rooted paths on Windows
// and diverge from production, so mirror workerd's transform here.
function toWorkerdSpecifier(realPath: string): string {
	const posix = realPath.replaceAll("\\", "/");
	return posix.startsWith("/") ? posix : `/${posix}`;
}

describe("encodeRedirectLocation / decodeEncodedSpecifier", () => {
	it("leaves pure-ASCII paths untouched (no sentinel)", ({ expect }) => {
		const p = "/a/b/c.js";
		expect(encodeRedirectLocation(p)).toBe(p);
		expect(decodeEncodedSpecifier(p)).toBe(p);
	});

	it("leaves an ASCII path containing a literal % untouched", ({ expect }) => {
		// Regression guard: the previous `safeDecodeURI()` approach would decode
		// this `%20` to a space and silently resolve the wrong path. A value we
		// never encoded has no sentinel, so it must be passed through verbatim.
		const p = "/a/build%20output/c.js";
		expect(encodeRedirectLocation(p)).toBe(p);
		expect(decodeEncodedSpecifier(p)).toBe(p);
	});

	it("round-trips a non-ASCII path via the sentinel", ({ expect }) => {
		const p = "/a/開発/c.js";
		const encoded = encodeRedirectLocation(p);
		expect(encoded.startsWith(ENCODED_PATH_PREFIX)).toBe(true);
		expect(encoded).toContain("%E9%96%8B%E7%99%BA");
		expect(encoded).not.toContain("開発");
		expect(decodeEncodedSpecifier(encoded)).toBe(p);
	});

	it("preserves / and : so Windows drive-letter paths round-trip", ({
		expect,
	}) => {
		const p = "/C:/開発/c.js";
		const encoded = encodeRedirectLocation(p);
		expect(encoded).toBe(`${ENCODED_PATH_PREFIX}/C:/%E9%96%8B%E7%99%BA/c.js`);
		expect(decodeEncodedSpecifier(encoded)).toBe(p);
	});

	it("round-trips a path mixing non-ASCII and a literal %", ({ expect }) => {
		// `encodeURI()`/`decodeURI()` can't do this: `decodeURI` throws on the bare
		// `%of`. Escaping `%` first (to `%25`) makes the transform reversible.
		const p = "/a/開発/50%off/c.js";
		const encoded = encodeRedirectLocation(p);
		expect(encoded).toContain("50%25off");
		expect(decodeEncodedSpecifier(encoded)).toBe(p);
	});

	it("round-trips astral characters (surrogate pairs)", ({ expect }) => {
		const p = "/a/😀/c.js";
		const encoded = encodeRedirectLocation(p);
		expect(encoded.startsWith(ENCODED_PATH_PREFIX)).toBe(true);
		expect(decodeEncodedSpecifier(encoded)).toBe(p);
	});

	it("leaves bare module specifiers untouched", ({ expect }) => {
		expect(decodeEncodedSpecifier("cloudflare:test-internal")).toBe(
			"cloudflare:test-internal"
		);
		expect(decodeEncodedSpecifier("node:assert")).toBe("node:assert");
	});

	it("does not throw on an un-encoded value with an invalid % escape", ({
		expect,
	}) => {
		// The exact input that made the old blind `decodeURI()` throw `URIError`.
		// Without a sentinel we never decode, so there is nothing to throw.
		const p = "/a/50%off/c.js";
		expect(() => decodeEncodedSpecifier(p)).not.toThrow();
		expect(decodeEncodedSpecifier(p)).toBe(p);
	});
});

describe("markCreateRequireUrl", () => {
	it("marks and decodes file URLs containing spaces", ({ expect }) => {
		const url = "file:///a/my%20project/index.cjs";
		const markedPath = new URL(markCreateRequireUrl(url)).pathname;
		expect(markedPath.startsWith(ENCODED_PATH_PREFIX)).toBe(true);
		expect(decodeEncodedSpecifier(markedPath)).toBe("/a/my project/index.cjs");
	});

	it("preserves literal percent sequences", ({ expect }) => {
		const url = "file:///C:/my%20project/build%2520output/index.cjs";
		const markedPath = new URL(markCreateRequireUrl(url)).pathname;
		expect(decodeEncodedSpecifier(markedPath)).toBe(
			"/C:/my project/build%20output/index.cjs"
		);
	});

	it("leaves file URLs without encoded characters untouched", ({ expect }) => {
		const url = "file:///a/project/index.cjs";
		expect(markCreateRequireUrl(url)).toBe(url);
	});
});

describe("handleModuleFallbackRequest non-ASCII paths", () => {
	let tmp: string;

	beforeEach(() => {
		tmp = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "mf-fallback-"))
		);
	});

	afterEach(() => {
		removeDirSync(tmp);
	});

	it("percent-encodes a non-ASCII redirect Location without throwing", async ({
		expect,
	}) => {
		// Requiring a directory redirects to its resolved `index.js`; the resolved
		// path contains CJK characters, which previously threw when set as the
		// `Location` header ("Cannot convert argument to a ByteString...").
		const pkgDir = path.join(tmp, "開発", "pkg");
		fs.mkdirSync(pkgDir, { recursive: true });
		fs.writeFileSync(
			path.join(pkgDir, "index.js"),
			"module.exports = { ok: true };"
		);

		const specifier = toWorkerdSpecifier(pkgDir);
		const res = await handleModuleFallbackRequest(
			fakeVite(),
			moduleFallbackRequest({
				method: "require",
				specifier,
				referrer: toWorkerdSpecifier(path.join(tmp, "entry.js")),
			})
		);

		expect(res.status).toBe(301);
		const location = res.headers.get("Location");
		assert(location !== null, "expected a Location header");
		expect(location.startsWith(ENCODED_PATH_PREFIX)).toBe(true);
		// It must round-trip back to the real (decoded) index path + shim suffix.
		expect(decodeEncodedSpecifier(location)).toBe(
			`${specifier}/index.js?mf_vitest_no_cjs_esm_shim`
		);
	});

	it("decodes an echoed sentinel specifier back to the real non-ASCII file", async ({
		expect,
	}) => {
		const pkgDir = path.join(tmp, "開発", "pkg");
		fs.mkdirSync(pkgDir, { recursive: true });
		// A `.cjs` fixture is unambiguously CommonJS. A `.js` file would instead be
		// treated as ESM whenever an ancestor `package.json` declares
		// `"type": "module"` (true under some OS temp roots), yielding an
		// `esModule` field — but the module *type* is irrelevant to what this test
		// checks (that the sentinel specifier is decoded to the real file).
		fs.writeFileSync(
			path.join(pkgDir, "index.cjs"),
			"module.exports = { ok: 123 };"
		);

		// Simulate `workerd` echoing our previous redirect `Location` verbatim.
		const echoed = encodeRedirectLocation(
			`${toWorkerdSpecifier(pkgDir)}/index.cjs?mf_vitest_no_cjs_esm_shim`
		);
		const res = await handleModuleFallbackRequest(
			fakeVite(),
			moduleFallbackRequest({
				method: "require",
				specifier: echoed,
				referrer: toWorkerdSpecifier(path.join(tmp, "entry.js")),
			})
		);

		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			name: string;
			commonJsModule?: string;
		};
		// `name` must match the exact (still-encoded) specifier `workerd` sent,
		// minus the leading slash (the response name is posix-relative to root).
		expect(body.name).toBe(echoed.replace(/^\//, ""));
		expect(body.commonJsModule).toContain("ok: 123");
	});

	it("resolves an original path containing a literal % (never decoded)", async ({
		expect,
	}) => {
		// The previous `safeDecodeURI()` would decode `%20` → space here and 404.
		// `.cjs` keeps the module unambiguously CommonJS (see the sibling test);
		// this test is about the literal `%` never being decoded, not module type.
		const dir = path.join(tmp, "build%20output");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, "dep.cjs"),
			"module.exports = { pct: true };"
		);

		const res = await handleModuleFallbackRequest(
			fakeVite(),
			moduleFallbackRequest({
				method: "require",
				specifier: toWorkerdSpecifier(path.join(dir, "dep.cjs")),
				referrer: toWorkerdSpecifier(path.join(tmp, "entry.js")),
			})
		);

		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			name: string;
			commonJsModule?: string;
		};
		expect(body.commonJsModule).toContain("pct: true");
	});

	it("falls through to a 404 for an unresolvable specifier", async ({
		expect,
	}) => {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const res = await handleModuleFallbackRequest(
				fakeVite(),
				moduleFallbackRequest({
					method: "import",
					specifier: "totally-nonexistent-package",
					referrer: toWorkerdSpecifier(path.join(tmp, "entry.js")),
				})
			);
			expect(res.status).toBe(404);
		} finally {
			errorSpy.mockRestore();
		}
	});
});

// `workerd` resolves `node:*`/`cloudflare:*`/`workerd:*` specifiers at the
// modules root rather than relative to the referrer, and strips the leading `/`
// before asking us about them. Answering with a redirect to `/${target}` names
// the module `workerd` is already resolving, and its module registry follows
// that self-redirect with no cycle check and no recursion bound — recursing
// until the stack overflows and the runtime dies with
// `*** Received signal #11: Segmentation fault`, naming no module.
// See https://github.com/cloudflare/workers-sdk/issues/14590
describe("built-ins unavailable at the Worker's compatibility settings", () => {
	const referrer = "/repro/node_modules/vitest/dist/module-evaluator.js";

	async function fallbackFor(options: {
		method: "import" | "require";
		specifier: string;
		resolvesTo: string;
	}) {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const res = await handleModuleFallbackRequest(
				fakeViteResolvingTo(options.resolvesTo),
				moduleFallbackRequest({
					method: options.method,
					specifier: options.specifier,
					referrer,
				})
			);
			// Snapshot the calls before restoring, which clears them.
			const logged = errorSpy.mock.calls.map((call) => call.join(" "));
			return { res, logged };
		} finally {
			errorSpy.mockRestore();
		}
	}

	it("404s instead of self-redirecting an imported `node:*` built-in", async ({
		expect,
	}) => {
		const { res } = await fallbackFor({
			method: "import",
			specifier: "node:child_process",
			resolvesTo: "/node:child_process",
		});
		// Previously a 301 to `/node:child_process` — the specifier `workerd` was
		// already resolving.
		expect(res.status).toBe(404);
		expect(res.headers.get("Location")).toBe(null);
	});

	it("404s instead of self-redirecting a required `node:*` built-in", async ({
		expect,
	}) => {
		// The redirect was previously emitted for `require()` too, so guarding
		// only the `import` path would leave this crashing.
		const { res } = await fallbackFor({
			method: "require",
			specifier: "node:child_process",
			resolvesTo: "/node:child_process",
		});
		expect(res.status).toBe(404);
		expect(res.headers.get("Location")).toBe(null);
	});

	it("404s instead of self-redirecting a `cloudflare:*` built-in", async ({
		expect,
	}) => {
		// `cloudflare:*` modules are compatibility-gated too, so the guard must
		// not be `node:`-only.
		const { res } = await fallbackFor({
			method: "import",
			specifier: "cloudflare:sockets",
			resolvesTo: "/cloudflare:sockets",
		});
		expect(res.status).toBe(404);
		expect(res.headers.get("Location")).toBe(null);
	});

	it("advises on compatibility flags rather than bundling", async ({
		expect,
	}) => {
		// Bundling can't provide a module that's built into `workerd` and simply
		// switched off, so the generic module-resolution advice is wrong here.
		const { logged } = await fallbackFor({
			method: "import",
			specifier: "node:child_process",
			resolvesTo: "/node:child_process",
		});
		expect(logged).toHaveLength(1);
		expect(logged[0]).toContain("node:child_process");
		expect(logged[0]).toContain("nodejs_compat");
		expect(logged[0]).not.toContain("bundling");
	});

	it("still redirects a prefixed specifier that resolves elsewhere", async ({
		expect,
	}) => {
		// Pool-internal modules such as `cloudflare:test` resolve to a real file,
		// so the redirect is genuine progress and must be preserved.
		const { res } = await fallbackFor({
			method: "import",
			specifier: "cloudflare:test-internal",
			resolvesTo: "/pool/dist/worker/lib/cloudflare/test-internal.mjs",
		});
		expect(res.status).toBe(301);
		expect(res.headers.get("Location")).toBe(
			"/pool/dist/worker/lib/cloudflare/test-internal.mjs"
		);
	});
});

it("preserves Vitest 5's import.meta.url diagnostic", async ({ expect }) => {
	const filePath = fileURLToPath(
		new URL("module-evaluator.js", import.meta.resolve("vitest"))
	);
	const contents = fs.readFileSync(filePath, "utf8");
	expect(contents).toContain("createRequire(import.meta.url)");

	const response = await handleModuleFallbackRequest(
		fakeVite(),
		moduleFallbackRequest({
			method: "import",
			specifier: toWorkerdSpecifier(filePath),
			referrer: toWorkerdSpecifier(import.meta.filename),
		})
	);

	expect(response.status).toBe(200);
	const body = (await response.json()) as { esModule?: string };
	expect(body.esModule).toContain(contents);
});

it("only rewrites executable import.meta.url in legacy modules", async ({
	expect,
}) => {
	const tmp = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "mf-meta-"))
	);
	try {
		const filePath = path.join(tmp, "module.mjs");
		fs.writeFileSync(
			filePath,
			[
				"export const actual = import.meta.url;",
				"export const spaced = import . meta . url;",
				"export const commented = import /*meta*/ . meta /*url*/ . url;",
				'export const message = "Unexpected import.meta.url";',
				"// import.meta.url",
				"export const literal = `import.meta.url` ;",
				"export const template = `url: ${import.meta.url}`;",
				"export const pattern = /import.meta.url/;",
				"export const other = import.meta.urlSuffix;",
			].join("\n")
		);
		const response = await handleModuleFallbackRequest(
			fakeVite(),
			moduleFallbackRequest({
				method: "import",
				specifier: toWorkerdSpecifier(filePath),
				referrer: toWorkerdSpecifier(path.join(tmp, "entry.mjs")),
			})
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as { esModule?: string };
		expect(body.esModule).toContain(
			`export const actual = ${JSON.stringify(pathToFileURL(filePath).href)};`
		);
		expect(body.esModule).toContain(
			`export const spaced = ${JSON.stringify(pathToFileURL(filePath).href)};`
		);
		expect(body.esModule).toContain(
			`export const commented = ${JSON.stringify(pathToFileURL(filePath).href)};`
		);
		expect(body.esModule).toContain(
			'export const message = "Unexpected import.meta.url";'
		);
		expect(body.esModule).toContain("// import.meta.url");
		expect(body.esModule).toContain("`import.meta.url`");
		expect(body.esModule).toContain(
			"`url: ${" + JSON.stringify(pathToFileURL(filePath).href) + "}`"
		);
		expect(body.esModule).toContain("/import.meta.url/");
		expect(body.esModule).toContain("import.meta.urlSuffix");
	} finally {
		removeDirSync(tmp);
	}
});

describe("handleModuleFallbackRequest new module registry", () => {
	let tmp: string;

	beforeEach(() => {
		tmp = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "mf-fallback-v2-"))
		);
	});

	afterEach(() => {
		removeDirSync(tmp);
	});

	it("preserves canonical URLs and native import.meta in ES modules", async ({
		expect,
	}) => {
		const filePath = path.join(tmp, "module.mjs");
		const contents = "export default import.meta.url;";
		fs.writeFileSync(filePath, contents);
		const specifier = pathToFileURL(filePath).href;

		const response = await handleModuleFallbackRequest(
			fakeVite(),
			v2ModuleFallbackRequest({
				type: "import",
				specifier,
				rawSpecifier: "./module.mjs",
				referrer: pathToFileURL(path.join(tmp, "entry.mjs")).href,
			})
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			name: specifier,
			esModule: contents,
		});
	});

	it("returns native CommonJS modules with their named exports", async ({
		expect,
	}) => {
		const filePath = path.join(tmp, "module.cjs");
		const contents = "exports.value = 42;";
		fs.writeFileSync(filePath, contents);
		const specifier = pathToFileURL(filePath).href;

		const response = await handleModuleFallbackRequest(
			fakeVite(),
			v2ModuleFallbackRequest({
				type: "import",
				specifier,
				rawSpecifier: "./module.cjs",
				referrer: pathToFileURL(path.join(tmp, "entry.mjs")).href,
			})
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			name: specifier,
			commonJsModule: contents,
			namedExports: ["value"],
		});
	});

	it("reads a nested package's type even after an ancestor's type was cached", async ({
		expect,
	}) => {
		// The project root is `"type": "module"`
		fs.writeFileSync(
			path.join(tmp, "package.json"),
			JSON.stringify({ type: "module" })
		);
		// A `.js` file with no `package.json` of its own, as emitted by a bundler,
		// is classified by the project root, which caches that answer
		fs.mkdirSync(path.join(tmp, "vendor"));
		const vendorPath = path.join(tmp, "vendor", "empty.js");
		fs.writeFileSync(vendorPath, "");
		// A dependency with its own `"type": "commonjs"` package.json
		const depDir = path.join(tmp, "node_modules", "cjs-dep");
		fs.mkdirSync(path.join(depDir, "lib"), { recursive: true });
		fs.writeFileSync(
			path.join(depDir, "package.json"),
			JSON.stringify({ name: "cjs-dep", type: "commonjs" })
		);
		const depPath = path.join(depDir, "lib", "index.js");
		const depContents = "exports.value = 42;";
		fs.writeFileSync(depPath, depContents);
		const referrer = pathToFileURL(path.join(tmp, "entry.mjs")).href;

		const vendorResponse = await handleModuleFallbackRequest(
			fakeVite(),
			v2ModuleFallbackRequest({
				type: "import",
				specifier: pathToFileURL(vendorPath).href,
				rawSpecifier: "./vendor/empty.js",
				referrer,
			})
		);
		expect(await vendorResponse.json()).toMatchObject({ esModule: "" });

		const depSpecifier = pathToFileURL(depPath).href;
		const depResponse = await handleModuleFallbackRequest(
			fakeVite(),
			v2ModuleFallbackRequest({
				type: "import",
				specifier: depSpecifier,
				rawSpecifier: "cjs-dep",
				referrer,
			})
		);
		expect(await depResponse.json()).toEqual({
			name: depSpecifier,
			commonJsModule: depContents,
			namedExports: ["value"],
		});
	});

	it("preserves forced module types encoded in URL queries", async ({
		expect,
	}) => {
		const filePath = path.join(tmp, "module.txt");
		const contents = "plain text";
		fs.writeFileSync(filePath, contents);
		const specifier = `${pathToFileURL(filePath).href}?mf_vitest_force=Text`;

		const response = await handleModuleFallbackRequest(
			fakeVite(),
			v2ModuleFallbackRequest({
				type: "import",
				specifier,
				rawSpecifier: specifier,
				referrer: pathToFileURL(path.join(tmp, "entry.mjs")).href,
			})
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			name: specifier,
			text: contents,
		});
	});

	it("uses module types selected by Vite", async ({ expect }) => {
		const filePath = path.join(tmp, "module.sql");
		const contents = "SELECT 1;";
		fs.writeFileSync(filePath, contents);
		const specifier = pathToFileURL(filePath).href;

		const response = await handleModuleFallbackRequest(
			fakeVite(),
			v2ModuleFallbackRequest({
				type: "import",
				specifier,
				rawSpecifier: `${filePath}?mf_vitest_force=Text`,
				referrer: pathToFileURL(path.join(tmp, "entry.mjs")).href,
			})
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			name: specifier,
			text: contents,
		});
	});

	it("preserves query and fragment identity while reading the file path", async ({
		expect,
	}) => {
		const filePath = path.join(tmp, "module.mjs");
		const contents = "export const value = 42;";
		fs.writeFileSync(filePath, contents);
		const baseSpecifier = pathToFileURL(filePath).href;

		for (const suffix of ["?variant", "#one", "#two", "?variant#three"]) {
			const specifier = baseSpecifier + suffix;
			const response = await handleModuleFallbackRequest(
				fakeVite(),
				v2ModuleFallbackRequest({
					type: "import",
					specifier,
					rawSpecifier: `./module.mjs${suffix}`,
					referrer: pathToFileURL(path.join(tmp, "entry.mjs")).href,
				})
			);

			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({
				name: specifier,
				esModule: contents,
			});
		}
	});

	it("does not confuse an encoded hash in a filename with a URL fragment", async ({
		expect,
	}) => {
		const filePath = path.join(tmp, "dep#name.mjs");
		const contents = "export const value = 42;";
		fs.writeFileSync(filePath, contents);
		const specifier = `${pathToFileURL(filePath).href}?variant#instance`;

		const response = await handleModuleFallbackRequest(
			fakeVite(),
			v2ModuleFallbackRequest({
				type: "import",
				specifier,
				rawSpecifier: "./dep%23name.mjs?variant#instance",
				referrer: pathToFileURL(path.join(tmp, "entry.mjs")).href,
			})
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			name: specifier,
			esModule: contents,
		});
	});

	it.skipIf(process.platform === "win32")(
		"does not confuse an encoded question mark in a filename with a URL query",
		async ({ expect }) => {
			const filePath = path.join(tmp, "dep?name.mjs");
			const contents = "export const value = 42;";
			fs.writeFileSync(filePath, contents);
			const specifier = pathToFileURL(filePath).href;

			const response = await handleModuleFallbackRequest(
				fakeVite(),
				v2ModuleFallbackRequest({
					type: "import",
					specifier,
					rawSpecifier: "./dep%3Fname.mjs",
					referrer: pathToFileURL(path.join(tmp, "entry.mjs")).href,
				})
			);

			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({
				name: specifier,
				esModule: contents,
			});
		}
	);

	it("preserves query and fragment identity in canonical redirects", async ({
		expect,
	}) => {
		const filePath = path.join(tmp, "module.mjs");
		const resolvedId = `${filePath}?variant#fragment`;

		const response = await handleModuleFallbackRequest(
			fakeViteResolvingTo(resolvedId),
			v2ModuleFallbackRequest({
				type: "import",
				specifier: "file:///bundle/module?variant#fragment",
				rawSpecifier: "module?variant#fragment",
				referrer: "file:///bundle/entry.mjs",
			})
		);

		expect(response.status).toBe(301);
		expect(response.headers.get("Location")).toBe(
			`${pathToFileURL(filePath).href}?variant#fragment`
		);
	});

	it("adapts required wasm modules without replacing the native module", async ({
		expect,
	}) => {
		const filePath = path.join(tmp, "module.wasm");
		fs.writeFileSync(filePath, "");
		const specifier = pathToFileURL(filePath).href;

		const response = await handleModuleFallbackRequest(
			fakeVite(),
			v2ModuleFallbackRequest({
				type: "require",
				specifier,
				rawSpecifier: "./module.wasm?module",
				referrer: pathToFileURL(path.join(tmp, "module.cjs")).href,
			})
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			name: specifier,
			esModule: `import wasm from ${JSON.stringify(`${specifier}.__mf_vitest_compiled_wasm`)}; export default wasm;`,
		});
	});

	it("loads the native wasm module behind a require adapter", async ({
		expect,
	}) => {
		const filePath = path.join(tmp, "module.wasm");
		fs.writeFileSync(filePath, "wasm");
		const specifier = pathToFileURL(
			`${filePath}.__mf_vitest_compiled_wasm`
		).href;

		const response = await handleModuleFallbackRequest(
			fakeVite(),
			v2ModuleFallbackRequest({
				type: "import",
				specifier,
				rawSpecifier: specifier,
				referrer: `${pathToFileURL(filePath).href}?module`,
			})
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			name: specifier,
			wasm: [119, 97, 115, 109],
		});
	});

	it("decodes marked createRequire URLs before resolving", async ({
		expect,
	}) => {
		const directory = path.join(tmp, "encoded path");
		const filePath = path.join(directory, "dependency.cjs");
		fs.mkdirSync(directory);
		fs.writeFileSync(filePath, "exports.value = 42;");

		const canonicalSpecifier = pathToFileURL(filePath).href;
		const response = await handleModuleFallbackRequest(
			fakeVite(),
			v2ModuleFallbackRequest({
				type: "require",
				specifier: markCreateRequireUrl(canonicalSpecifier),
				referrer: markCreateRequireUrl(
					pathToFileURL(path.join(directory, "index.cjs")).href
				),
			})
		);

		expect(response.status).toBe(301);
		expect(response.headers.get("Location")).toBe(canonicalSpecifier);
	});

	it("redirects aliases to canonical module URLs", async ({ expect }) => {
		const filePath = path.join(tmp, "package.mjs");

		const response = await handleModuleFallbackRequest(
			fakeViteResolvingTo(filePath),
			v2ModuleFallbackRequest({
				type: "import",
				specifier: "file:///bundle/package",
				rawSpecifier: "package",
				referrer: "file:///bundle/entry.mjs",
			})
		);

		expect(response.status).toBe(301);
		expect(response.headers.get("Location")).toBe(pathToFileURL(filePath).href);
	});

	it("reports readable module names when resolution fails", async ({
		expect,
	}) => {
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const response = await handleModuleFallbackRequest(
				fakeVite(),
				v2ModuleFallbackRequest({
					type: "import",
					specifier: "file:///bundle/missing?variant#instance",
					rawSpecifier: "missing?variant#instance",
					referrer: "file:///bundle/entry.mjs",
				})
			);

			expect(response.status).toBe(404);
			expect(errorSpy.mock.calls[0]?.[0]).toBe(
				'[vitest-plugin] Failed to import "/bundle/missing?variant#instance" from "/bundle/entry.mjs".'
			);
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("preserves static and dynamic ES module dependencies", async ({
		expect,
	}) => {
		const filePath = path.join(tmp, "module.mjs");
		const contents = [
			'import value from "package";',
			'export const lazy = import("./lazy.mjs");',
		].join("\n");
		fs.writeFileSync(filePath, contents);

		const response = await handleModuleFallbackRequest(
			fakeVite(),
			v2ModuleFallbackRequest({
				type: "import",
				specifier: pathToFileURL(filePath).href,
				rawSpecifier: "./module.mjs",
				referrer: pathToFileURL(path.join(tmp, "entry.mjs")).href,
			})
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			name: pathToFileURL(filePath).href,
			esModule: contents,
		});
	});

	it("links only the internal Vitest bootstrap graph", async ({ expect }) => {
		const snapshotPath = path.join(tmp, "snapshot.mjs");
		const vitestRuntimePath = path.join(tmp, "vitest-runtime.mjs");
		const contents = [
			'import assert from "node:assert";',
			'import { VitestSnapshotEnvironment } from "vitest/runtime";',
		].join("\n");
		fs.writeFileSync(snapshotPath, contents);

		const vite = fakeViteResolving({
			"cloudflare:snapshot": snapshotPath,
			"vitest/runtime": vitestRuntimePath,
		});
		const redirect = await handleModuleFallbackRequest(
			vite,
			v2ModuleFallbackRequest({
				type: "internal",
				specifier: "cloudflare:snapshot",
				referrer: "file:///bundle/entry.mjs",
			})
		);
		const canonicalSpecifier = pathToFileURL(snapshotPath).href;
		expect(redirect.status).toBe(301);
		expect(redirect.headers.get("Location")).toBe(canonicalSpecifier);

		const response = await handleModuleFallbackRequest(
			vite,
			v2ModuleFallbackRequest({
				type: "internal",
				specifier: canonicalSpecifier,
				referrer: "file:///bundle/entry.mjs",
			})
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			name: canonicalSpecifier,
			esModule: [
				'import assert from "node:assert";',
				`import { VitestSnapshotEnvironment } from ${JSON.stringify(pathToFileURL(vitestRuntimePath).href)};`,
			].join("\n"),
		});
	});
});

describe("realPackagePath", () => {
	let tmp: string;

	beforeEach(() => {
		tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mf-real-")));
		fs.mkdirSync(path.join(tmp, "store/pkg"), { recursive: true });
		fs.writeFileSync(path.join(tmp, "store/pkg/index.js"), "");
		fs.mkdirSync(path.join(tmp, "node_modules/.store/pkg"), {
			recursive: true,
		});
		fs.writeFileSync(path.join(tmp, "node_modules/.store/pkg/index.js"), "");
		fs.symlinkSync(
			path.join(tmp, "store/pkg"),
			path.join(tmp, "node_modules/pkg"),
			"junction"
		);
		fs.symlinkSync(
			path.join(tmp, "node_modules/.store/pkg"),
			path.join(tmp, "node_modules/store-pkg"),
			"junction"
		);
	});

	afterEach(() => {
		removeDirSync(tmp);
	});

	it("maps a package linked from a store to its real path", ({ expect }) => {
		const root = tmp.replaceAll("\\", "/");
		expect(realPackagePath(`${root}/node_modules/store-pkg/index.js?v=1`)).toBe(
			`${root}/node_modules/.store/pkg/index.js?v=1`
		);
	});

	it("keeps the fragment of a package path", ({ expect }) => {
		const root = tmp.replaceAll("\\", "/");
		expect(realPackagePath(`${root}/node_modules/store-pkg/index.js#a`)).toBe(
			`${root}/node_modules/.store/pkg/index.js#a`
		);
	});

	it("maps a file with # in its path", ({ expect }) => {
		const root = tmp.replaceAll("\\", "/");
		fs.mkdirSync(path.join(tmp, "node_modules/.store/pkg/#"));
		fs.writeFileSync(path.join(tmp, "node_modules/.store/pkg/#/index.js"), "");
		expect(realPackagePath(`${root}/node_modules/store-pkg/#/index.js`)).toBe(
			`${root}/node_modules/.store/pkg/#/index.js`
		);
	});

	it("keeps the symlinked path of a package linked from outside node_modules", ({
		expect,
	}) => {
		const root = tmp.replaceAll("\\", "/");
		expect(realPackagePath(`${root}/node_modules/pkg/index.js`)).toBe(
			`${root}/node_modules/pkg/index.js`
		);
	});

	it("leaves missing files unchanged", ({ expect }) => {
		const root = tmp.replaceAll("\\", "/");
		expect(realPackagePath(`${root}/node_modules/missing/index.js`)).toBe(
			`${root}/node_modules/missing/index.js`
		);
	});
});

describe("resolving the runner's Vitest entry point", () => {
	let tmp: string;
	let vite: Vite.ViteDevServer;

	// The project root can't resolve `vitest`, as in a workspace whose root
	// package doesn't depend on it. The runner must still load the Vitest that
	// this package resolves.
	beforeEach(async () => {
		tmp = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "mf-fallback-vitest-"))
		);
		vite = await createViteServer({
			root: tmp,
			configFile: false,
			logLevel: "silent",
			server: { middlewareMode: true, ws: false },
		});
	});

	afterEach(async () => {
		await vite.close();
		removeDirSync(tmp);
	});

	const vitestWorkerPath = fileURLToPath(import.meta.resolve("vitest/worker"));

	it("resolves `vitest/worker` from this package with the legacy registry", async ({
		expect,
	}) => {
		const response = await handleModuleFallbackRequest(
			vite,
			moduleFallbackRequest({
				method: "import",
				specifier: "/vitest/worker",
				referrer: "/index.mjs",
				rawSpecifier: "vitest/worker",
			})
		);

		expect(response.status).toBe(301);
		expect(response.headers.get("Location")).toBe(
			toWorkerdSpecifier(vitestWorkerPath)
		);
	});

	it("resolves `vitest/worker` from this package with the new registry", async ({
		expect,
	}) => {
		const response = await handleModuleFallbackRequest(
			vite,
			v2ModuleFallbackRequest({
				type: "import",
				specifier: "file:///vitest/worker",
				referrer: "file:///index.mjs",
				rawSpecifier: "vitest/worker",
			})
		);

		expect(response.status).toBe(301);
		expect(response.headers.get("Location")).toBe(
			pathToFileURL(vitestWorkerPath).href
		);
	});
});

describe("handleModuleFallbackRequest dual-format packages", () => {
	let tmp: string;

	beforeEach(() => {
		tmp = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "mf-fallback-dual-"))
		);
	});

	afterEach(() => {
		removeDirSync(tmp);
	});

	async function load(dir: string, fileName: string): Promise<unknown> {
		const response = await handleModuleFallbackRequest(
			fakeVite(),
			moduleFallbackRequest({
				method: "require",
				specifier: toWorkerdSpecifier(path.join(dir, fileName)),
				referrer: toWorkerdSpecifier(path.join(tmp, "entry.js")),
			})
		);
		return await response.json();
	}

	it("keeps a package's CommonJS entry CommonJS after its ES module entry is loaded", async ({
		expect,
	}) => {
		// A dual-format package with no `type` field: `module` points at the ESM
		// build, `main` at the CommonJS one, both `.js` and in the same directory.
		const pkgDir = path.join(tmp, "node_modules", "dual-pkg");
		fs.mkdirSync(path.join(pkgDir, "dist"), { recursive: true });
		fs.writeFileSync(
			path.join(pkgDir, "package.json"),
			JSON.stringify({
				name: "dual-pkg",
				main: "dist/index.cjs.js",
				module: "dist/index.esm.js",
			})
		);
		fs.writeFileSync(
			path.join(pkgDir, "dist", "index.esm.js"),
			"export const value = 1;"
		);
		fs.writeFileSync(
			path.join(pkgDir, "dist", "index.cjs.js"),
			"module.exports = { value: 1 };"
		);

		const distDir = path.join(pkgDir, "dist");
		expect(await load(distDir, "index.esm.js")).toHaveProperty("esModule");
		expect(await load(distDir, "index.cjs.js")).toHaveProperty(
			"commonJsModule"
		);
	});

	it("loads every file of a multi-file ES module build as an ES module", async ({
		expect,
	}) => {
		// A package with no `type` field whose ESM and CommonJS builds are both
		// split into chunks, emitted as `.js` files in the same directory.
		const pkgDir = path.join(tmp, "node_modules", "multi-file-pkg");
		const distDir = path.join(pkgDir, "dist");
		fs.mkdirSync(distDir, { recursive: true });
		fs.writeFileSync(
			path.join(pkgDir, "package.json"),
			JSON.stringify({
				name: "multi-file-pkg",
				main: "dist/index.cjs.js",
				module: "dist/index.esm.js",
			})
		);
		const files = {
			"index.esm.js":
				'import "./init-esm.js"; export { value } from "./chunk-esm.js";',
			"chunk-esm.js": "export const value = 1;",
			// Top-level `await` is the only module syntax of this file
			"init-esm.js": "await Promise.resolve();",
			"index.cjs.js": 'module.exports = require("./chunk-cjs.js");',
			"chunk-cjs.js": "exports.value = 1;",
			"async-cjs.js": "exports.load = async () => { await null; };",
			// CommonJS files can redeclare the names that are in scope for them
			"dirname-cjs.js":
				'const __dirname = "/"; exports.load = async () => { await null; };',
		};
		for (const [fileName, contents] of Object.entries(files)) {
			fs.writeFileSync(path.join(distDir, fileName), contents);
		}

		expect(await load(distDir, "index.esm.js")).toHaveProperty("esModule");
		expect(await load(distDir, "chunk-esm.js")).toHaveProperty("esModule");
		expect(await load(distDir, "init-esm.js")).toHaveProperty("esModule");
		expect(await load(distDir, "index.cjs.js")).toHaveProperty(
			"commonJsModule"
		);
		expect(await load(distDir, "chunk-cjs.js")).toHaveProperty(
			"commonJsModule"
		);
		expect(await load(distDir, "async-cjs.js")).toHaveProperty(
			"commonJsModule"
		);
		expect(await load(distDir, "dirname-cjs.js")).toHaveProperty(
			"commonJsModule"
		);
	});
});
