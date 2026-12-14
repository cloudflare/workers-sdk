---
"wrangler": minor
"@cloudflare/vite-plugin": minor
---

Upload source maps for WebAssembly modules

`upload_source_maps` now also covers WebAssembly modules. When a module has a `sourceMappingURL` custom section, such as the one `worker-build` writes for Rust Workers with `source-map = true`, Wrangler uploads the map it names as `<module>.map`, with `file` set to the module's uploaded name, so the Workers runtime can show source locations for WebAssembly frames in stack traces. Its `mappings`, `names` and other fields are uploaded unchanged, and `--outdir` gets a copy beside the module.

The rules are the same as for JavaScript source maps: unset uploads maps when observability is enabled and skips a map that can't be read, `true` always uploads them and fails on a map that can't be read, and `false` uploads none. The map must be in the module's directory; a map named by a URL is left out.

The experimental Build Output (`wrangler build --experimental-cf-build-output`) also gets the map beside the module, named after it, with the module's `sourceMappingURL` section pointing at it, so a debugger that loads the module from that directory finds the map.

The Vite plugin copies the same map next to a WebAssembly module it emits, when `build.sourcemap` is on for the Worker (by default, when observability is enabled). The copy is named after the module, which the module's `sourceMappingURL` section is updated to, its `file` names the module as the Build Output manifest does, and its `sources` are rewritten relative to the copy.
