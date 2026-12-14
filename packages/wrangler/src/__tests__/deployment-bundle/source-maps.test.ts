import { mkdtempSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "vitest";
import {
	loadSourceMaps,
	tryAttachSourcemapToModule,
} from "../../deployment-bundle/source-maps";
import { wasmModuleWithSourceMappingUrl } from "../helpers/wasm-module";
import type { SourceMapBundle } from "../../deployment-bundle/source-maps";
import type { CfModule } from "@cloudflare/workers-utils";

function createTempDir(): string {
	return mkdtempSync(path.join(tmpdir(), "source-maps-test-"));
}

function makeModule(
	name: string,
	filePath: string | undefined,
	content: string,
	type: CfModule["type"] = "esm"
): CfModule {
	return { name, filePath, content, type };
}

const validSourceMap = JSON.stringify({
	version: 3,
	sources: [],
	mappings: "AAAA",
});

describe("loadSourceMaps", () => {
	it("loads source maps from bundled metadata", ({ expect }) => {
		const dir = createTempDir();
		mkdirSync(path.join(dir, "src"), { recursive: true });
		writeFileSync(path.join(dir, "src/index.ts"), "const x = 1;\n");
		writeFileSync(path.join(dir, "src/index.ts.map"), validSourceMap);

		const main = makeModule(
			"src/index.ts",
			path.join(dir, "src/index.ts"),
			"const x = 1;\n"
		);
		const bundle: SourceMapBundle = {
			sourceMapPath: "src/index.ts.map",
			sourceMapMetadata: { tmpDir: dir, entryDirectory: dir },
		};

		const result = loadSourceMaps(main, [], bundle);

		expect(result).toHaveLength(1);
		expect(result[0].name).toBe("src/index.ts.map");
	});

	it("loads bundled source maps when the output path is absolute", ({
		expect,
	}) => {
		const entryDir = createTempDir();
		const outDir = createTempDir();
		writeFileSync(path.join(outDir, "index.js.map"), validSourceMap);

		const main = makeModule(
			"index.js",
			path.join(entryDir, "index.js"),
			"const x = 1;\n"
		);
		const bundle: SourceMapBundle = {
			sourceMapPath: path.join(outDir, "index.js.map"),
			sourceMapMetadata: { tmpDir: outDir, entryDirectory: entryDir },
		};

		const result = loadSourceMaps(main, [], bundle);

		expect(result).toHaveLength(1);
		expect(result[0].name).toBe("index.js.map");
	});

	it("throws when bundled source map file is missing", ({ expect }) => {
		const dir = createTempDir();
		const main = makeModule(
			"index.js",
			path.join(dir, "index.js"),
			"const x = 1;\n"
		);
		const bundle: SourceMapBundle = {
			sourceMapPath: "index.js.map",
			sourceMapMetadata: { tmpDir: dir, entryDirectory: dir },
		};

		expect(() => loadSourceMaps(main, [], bundle)).toThrow();
	});

	it("scans modules for sourceMappingURL when bundle has no metadata", ({
		expect,
	}) => {
		const dir = createTempDir();
		writeFileSync(path.join(dir, "index.js.map"), validSourceMap);

		const main = makeModule(
			"index.js",
			path.join(dir, "index.js"),
			`console.log("hello");\n//# sourceMappingURL=index.js.map`
		);
		const bundle: SourceMapBundle = {};

		const result = loadSourceMaps(main, [], bundle);

		expect(result).toHaveLength(1);
		expect(result[0].name).toBe("index.js.map");
	});

	it("skips unresolvable source maps in scan mode when not strict", ({
		expect,
	}) => {
		const dir = createTempDir();
		writeFileSync(path.join(dir, "other.js.map"), validSourceMap);

		const main = makeModule(
			"index.js",
			path.join(dir, "index.js"),
			`console.log("hello");\n//# sourceMappingURL=missing.js.map`
		);
		const other = makeModule(
			"other.js",
			path.join(dir, "other.js"),
			`console.log("other");\n//# sourceMappingURL=other.js.map`
		);

		expect(() => loadSourceMaps(main, [other], {})).toThrow();

		const result = loadSourceMaps(main, [other], {}, { strict: false });

		expect(result.map((sourceMap) => sourceMap.name)).toEqual(["other.js.map"]);
	});

	it("handles multiple modules with source maps in scan mode", ({ expect }) => {
		const dir = createTempDir();
		writeFileSync(path.join(dir, "a.js.map"), validSourceMap);
		writeFileSync(path.join(dir, "b.js.map"), validSourceMap);

		const main = makeModule(
			"a.js",
			path.join(dir, "a.js"),
			`//# sourceMappingURL=a.js.map`
		);
		const extra = makeModule(
			"b.js",
			path.join(dir, "b.js"),
			`//# sourceMappingURL=b.js.map`
		);
		const bundle: SourceMapBundle = {};

		const result = loadSourceMaps(main, [extra], bundle);

		expect(result).toHaveLength(2);
		expect(result[0].name).toBe("a.js.map");
		expect(result[1].name).toBe("b.js.map");
	});
});

describe("loadSourceMaps for WebAssembly modules", () => {
	function makeWasmModule(
		name: string,
		filePath: string | undefined,
		sourceMappingUrl?: string
	): CfModule {
		return {
			name,
			filePath,
			content: wasmModuleWithSourceMappingUrl(sourceMappingUrl),
			type: "compiled-wasm",
		};
	}

	// A map as worker-build writes it: `sources` are labels rather than paths
	// relative to the map, and the fields after `mappings` are read by the
	// Workers runtime and DevTools.
	const wasmSourceMap = {
		version: 3,
		file: "index_bg.wasm",
		sources: [
			"src/lib.rs",
			"worker-0.8.0/src/lib.rs",
			"/rustc/abc/library/core/src/panicking.rs",
		],
		sourcesContent: ["fn main() {}", null, null],
		names: ["x"],
		mappings: "gBAAA",
		scopes: "AAAA",
		ranges: "AAAA",
		x_cloudflare_wasm_function_names: ["", "hello::run"],
	};

	it("loads the source map named by the sourceMappingURL section alongside the bundle's", ({
		expect,
	}) => {
		const dir = createTempDir();
		writeFileSync(path.join(dir, "index.js.map"), validSourceMap);
		writeFileSync(
			path.join(dir, "index_bg.wasm.map"),
			JSON.stringify(wasmSourceMap)
		);
		const main = makeModule("index.js", path.join(dir, "index.js"), "");
		const wasm = makeWasmModule(
			"./0123abcd-index_bg.wasm",
			path.join(dir, "index_bg.wasm"),
			"index_bg.wasm.map"
		);
		const bundle: SourceMapBundle = {
			sourceMapPath: "index.js.map",
			sourceMapMetadata: { tmpDir: dir, entryDirectory: dir },
		};

		const result = loadSourceMaps(main, [wasm], bundle);

		expect(result.map((sourceMap) => sourceMap.name)).toEqual([
			"index.js.map",
			"./0123abcd-index_bg.wasm.map",
		]);
		expect(JSON.parse(result[1].content.toString())).toEqual({
			...wasmSourceMap,
			file: "./0123abcd-index_bg.wasm",
		});
	});

	it("loads the source map of an unbundled Worker's module", ({ expect }) => {
		const dir = createTempDir();
		writeFileSync(
			path.join(dir, "index_bg.wasm.map"),
			JSON.stringify(wasmSourceMap)
		);
		const main = makeModule("index.js", path.join(dir, "index.js"), "");
		const wasm = makeWasmModule(
			"index_bg.wasm",
			path.join(dir, "index_bg.wasm"),
			"index_bg.wasm.map"
		);

		const result = loadSourceMaps(main, [wasm], {});

		expect(result.map((sourceMap) => sourceMap.name)).toEqual([
			"index_bg.wasm.map",
		]);
		expect(JSON.parse(result[0].content.toString())).toEqual(wasmSourceMap);
	});

	it("ignores modules without a WebAssembly source map", ({ expect }) => {
		const dir = createTempDir();
		const main = makeModule("index.js", path.join(dir, "index.js"), "");
		const noSection = makeWasmModule("a.wasm", path.join(dir, "a.wasm"));
		const virtual = makeWasmModule("b.wasm", undefined, "b.wasm.map");
		expect(loadSourceMaps(main, [noSection, virtual], {})).toEqual([]);
	});

	it("throws when the source map is missing, unless not strict", ({
		expect,
	}) => {
		const dir = createTempDir();
		const main = makeModule("index.js", path.join(dir, "index.js"), "");
		const wasm = makeWasmModule(
			"index_bg.wasm",
			path.join(dir, "index_bg.wasm"),
			"index_bg.wasm.map"
		);

		expect(() => loadSourceMaps(main, [wasm], {})).toThrow(
			/Invalid source map path in .*index_bg\.wasm: .*index_bg\.wasm\.map does not exist\./
		);
		expect(loadSourceMaps(main, [wasm], {}, { strict: false })).toEqual([]);
	});

	it.for([
		"https://example.com/index_bg.wasm.map",
		"//example.com/index_bg.wasm.map",
	])(
		"skips a source map named by the URL %s, even when strict",
		(url, { expect }) => {
			const dir = createTempDir();
			const main = makeModule("index.js", path.join(dir, "index.js"), "");
			const wasm = makeWasmModule(
				"index_bg.wasm",
				path.join(dir, "index_bg.wasm"),
				url
			);

			expect(loadSourceMaps(main, [wasm], {})).toEqual([]);
		}
	);

	it.for([
		"../private.json",
		"maps/../../private.json",
		"/private.json",
		// A drive-letter path on Windows.
		path.join(tmpdir(), "private.json"),
		// A drive-relative path on Windows. Joining it to the module's directory
		// keeps `C:..` as a segment, so the `..` after it climb out of `pkg`.
		...(process.platform === "win32"
			? [`${tmpdir().slice(0, 2)}..\\..\\..\\private.json`]
			: []),
	])(
		"won't read %s outside the module's directory, unless not strict",
		(url, { expect }) => {
			const dir = createTempDir();
			mkdirSync(path.join(dir, "pkg"));
			writeFileSync(path.join(dir, "private.json"), validSourceMap);
			const main = makeModule("index.js", path.join(dir, "index.js"), "");
			const wasm = makeWasmModule(
				"index_bg.wasm",
				path.join(dir, "pkg", "index_bg.wasm"),
				url
			);

			expect(() => loadSourceMaps(main, [wasm], {})).toThrow(
				"expected a file in the module's directory"
			);
			expect(loadSourceMaps(main, [wasm], {}, { strict: false })).toEqual([]);
		}
	);

	// Creating symlinks on Windows needs extra privileges.
	it.skipIf(process.platform === "win32")(
		"won't follow a link in the module's directory to a file outside it, unless not strict",
		({ expect }) => {
			const dir = createTempDir();
			mkdirSync(path.join(dir, "pkg"));
			writeFileSync(path.join(dir, "private.json"), validSourceMap);
			symlinkSync(
				path.join(dir, "private.json"),
				path.join(dir, "pkg", "index_bg.wasm.map")
			);
			const main = makeModule("index.js", path.join(dir, "index.js"), "");
			const wasm = makeWasmModule(
				"index_bg.wasm",
				path.join(dir, "pkg", "index_bg.wasm"),
				"index_bg.wasm.map"
			);

			expect(() => loadSourceMaps(main, [wasm], {})).toThrow(
				"expected a file in the module's directory"
			);
			expect(loadSourceMaps(main, [wasm], {}, { strict: false })).toEqual([]);
		}
	);

	it("decodes escapes in the sourceMappingURL", ({ expect }) => {
		const dir = createTempDir();
		writeFileSync(path.join(dir, "index bg.wasm.map"), validSourceMap);
		const main = makeModule("index.js", path.join(dir, "index.js"), "");
		const wasm = makeWasmModule(
			"index_bg.wasm",
			path.join(dir, "index_bg.wasm"),
			"index%20bg.wasm.map"
		);

		expect(
			loadSourceMaps(main, [wasm], {}).map((sourceMap) => sourceMap.name)
		).toEqual(["index_bg.wasm.map"]);
	});

	it("keeps null sources and ignores a null sourceRoot", ({ expect }) => {
		const dir = createTempDir();
		const map = {
			version: 3,
			sourceRoot: null,
			sources: ["./src/lib.rs", null],
			names: [],
			mappings: "gBAAA",
		};
		writeFileSync(path.join(dir, "index_bg.wasm.map"), JSON.stringify(map));
		const main = makeModule("index.js", path.join(dir, "index.js"), "");
		const wasm = makeWasmModule(
			"index_bg.wasm",
			path.join(dir, "index_bg.wasm"),
			"index_bg.wasm.map"
		);

		const [uploaded] = loadSourceMaps(main, [wasm], {});
		expect(JSON.parse(uploaded.content.toString())).toMatchObject({
			sourceRoot: null,
			sources: ["src/lib.rs", null],
		});

		const outDir = path.join(dir, "out");
		const [written] = loadSourceMaps(
			main,
			[wasm],
			{},
			{
				sourceMapDirectory: outDir,
			}
		);
		const relocated = JSON.parse(written.content.toString());
		expect(relocated.sources).toEqual(["../src/lib.rs", null]);
		expect(relocated).not.toHaveProperty("sourceRoot");
	});

	it("throws on a data URL", ({ expect }) => {
		const dir = createTempDir();
		const main = makeModule("index.js", path.join(dir, "index.js"), "");
		const wasm = makeWasmModule(
			"index_bg.wasm",
			path.join(dir, "index_bg.wasm"),
			"data:application/json;base64,e30="
		);

		expect(() => loadSourceMaps(main, [wasm], {})).toThrow(
			"expected file path but found data URL"
		);
	});
});

describe("tryAttachSourcemapToModule", () => {
	it("attaches source map when module has file path and sourceMappingURL", ({
		expect,
	}) => {
		const dir = createTempDir();
		writeFileSync(path.join(dir, "index.js.map"), validSourceMap);

		const module = makeModule(
			"index.js",
			path.join(dir, "index.js"),
			`console.log("hello");\n//# sourceMappingURL=index.js.map`
		);

		tryAttachSourcemapToModule(module);

		expect(module.sourceMap).toBeDefined();
		expect(module.sourceMap?.name).toBe("index.js.map");
	});

	it("does nothing for non-js module types", ({ expect }) => {
		const module = makeModule(
			"data.wasm",
			"/tmp/data.wasm",
			"fake wasm content",
			"compiled-wasm"
		);

		tryAttachSourcemapToModule(module);

		expect(module.sourceMap).toBeUndefined();
	});

	it("does nothing for virtual modules without filePath", ({ expect }) => {
		const module = makeModule("virtual.js", undefined, `console.log("hello");`);

		tryAttachSourcemapToModule(module);

		expect(module.sourceMap).toBeUndefined();
	});

	it("does nothing when module has no sourceMappingURL comment", ({
		expect,
	}) => {
		const module = makeModule(
			"index.js",
			"/tmp/index.js",
			`console.log("hello");`
		);

		tryAttachSourcemapToModule(module);

		expect(module.sourceMap).toBeUndefined();
	});

	it("throws when sourceMappingURL points to missing file", ({ expect }) => {
		const module = makeModule(
			"index.js",
			"/tmp/index.js",
			`console.log("hello");\n//# sourceMappingURL=missing.js.map`
		);

		expect(() => tryAttachSourcemapToModule(module)).toThrow(
			"Invalid source map path"
		);
	});
});
