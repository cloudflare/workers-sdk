---
"wrangler": minor
---

Upload source maps for WebAssembly modules

`upload_source_maps` now also covers WebAssembly modules. When a module has a `sourceMappingURL` custom section, such as the one `worker-build` writes for Rust Workers with `source-map = true`, Wrangler uploads the map it names as `<module>.map`, with `file` set to the module's uploaded name, so the Workers runtime can show source locations for WebAssembly frames in stack traces. As for JavaScript maps, `sources` and `sourceRoot` are normalized; `mappings`, `names` and the other fields are uploaded unchanged. `--outdir` gets a copy of the uploaded map beside the module, under its uploaded name, to show what is uploaded; the module's own section isn't changed there.

The rules are the same as for JavaScript source maps: unset uploads maps when observability is enabled and skips a map that can't be read, `true` always uploads them and fails on a map that can't be read, and `false` uploads none. The map must be in the module's directory. A map named by a remote URL is left out, and an inline `data:` URL isn't supported.
