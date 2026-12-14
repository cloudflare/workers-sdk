import { defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "cloudflare-devtools",
		compatibilityDate: "2025-07-01",
		workersDev: true,
		previewUrls: true,
	},
});
