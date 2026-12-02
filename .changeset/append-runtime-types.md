---
"@cloudflare/runtime-types": minor
---

Add `appendRuntimeTypes()` for adding runtime types to a generated `.d.ts` file

`appendRuntimeTypes(content, options)` appends the runtime header, the `// Begin runtime types` marker and the runtime types to `content`, reusing the types from `options.existingContent` when its header matches. The section has to be the last thing in the file for that reuse to work, so tools should use this function instead of building the section themselves.

```ts
let content = generateTypes({
	configPath,
	outputPath,
	packageName: "cf/config",
});
if (includeRuntime) {
	content = await appendRuntimeTypes(content, {
		compatibilityDate,
		compatibilityFlags,
		existingContent,
	});
}
```
