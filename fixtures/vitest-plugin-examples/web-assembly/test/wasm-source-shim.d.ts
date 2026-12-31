// Vite 8.4+ rewrites `import source mod from "./mod.wasm"` to these
// specifiers, which `wasm-source.test.ts` imports directly.
declare module "*.wasm?source" {
	const value: WebAssembly.Module;
	export default value;
}

declare module "*.wasm?source&mode=test" {
	const value: WebAssembly.Module;
	export default value;
}
