import { defineConfig } from "vite";
// The plugin depends on Workers Shared. Load the built plugin without adding
// a dependency that would create a workspace cycle.
import { cloudflare } from "../vite-plugin-cloudflare/dist/index.mjs";

export default defineConfig({
	plugins: [cloudflare()],
	build: {
		sourcemap: true,
		// Match the filename used by the Sentry frame rewriter.
		rolldownOptions: { output: { entryFileNames: "index.js" } },
	},
});
