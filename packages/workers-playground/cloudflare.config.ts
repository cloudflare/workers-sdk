import { defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "workers-playground",
		compatibilityDate: "2025-07-01",
		assets: { notFoundHandling: "single-page-application" },
		workersDev: true,
		previewUrls: true,
	},
});
