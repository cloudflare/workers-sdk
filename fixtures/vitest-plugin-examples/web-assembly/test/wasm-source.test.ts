// Regression test for https://github.com/cloudflare/workers-sdk/issues/17921
// Vite 8.4+ rewrites `import source mod from "./mod.wasm"` to
// `./mod.wasm?source`, keeping any other query params. That specifier must
// resolve to a compiled `WebAssembly.Module`, just like `.wasm` and
// `.wasm?module`.
import { describe, it } from "vitest";

function add(module: WebAssembly.Module, a: number, b: number): number {
	const instance = new WebAssembly.Instance(module);
	return (instance.exports.add as (a: number, b: number) => number)(a, b);
}

// The modules are imported dynamically so a failure to load one fails its
// test rather than the whole file.
describe("source phase imports of WebAssembly modules", () => {
	it("loads .wasm?source as a compiled WebAssembly.Module", async ({
		expect,
	}) => {
		const { default: addModule } = await import("../src/add.wasm?source");
		expect(addModule).toBeInstanceOf(WebAssembly.Module);
		expect(add(addModule, 1, 2)).toBe(3);
	});

	it("loads .wasm?source with other query params as a compiled WebAssembly.Module", async ({
		expect,
	}) => {
		const { default: addModule } =
			await import("../src/add.wasm?source&mode=test");
		expect(addModule).toBeInstanceOf(WebAssembly.Module);
		expect(add(addModule, 2, 3)).toBe(5);
	});
});
