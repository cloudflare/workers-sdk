import { describe, it } from "vitest";
import { renderCloudflareConfig } from "../../src/cloudflare-config/render";
import { convertWranglerConfig } from "../../src/wrangler-config/convert";
import type { RawConfig } from "@cloudflare/workers-utils/config";

describe("Vectorize binding conversion", () => {
	it("preserves V2 inference without changing legacy binding inference", ({
		expect,
	}) => {
		const vectorize = [
			{
				binding: "CURRENT",
				index_name: "current-index",
				index_version: "v2" as const,
				remote: true,
			},
			{
				binding: "LEGACY",
				index_name: "legacy-index",
				index_version: "v1" as const,
			},
			{ binding: "UNVERSIONED", index_name: "unversioned-index" },
		];
		const converted = convertWranglerConfig(
			{
				compatibility_date: "2026-09-23",
				name: "search",
				vectorize,
			} satisfies RawConfig,
			"wrangler",
			[]
		);

		expect(converted.followUps).toEqual([]);
		expect(renderCloudflareConfig(converted)).toMatchInlineSnapshot(`
			"import { bindings, defineConfig } from "cf/config";

			export default defineConfig({
				worker: {
					name: "search",
					compatibilityDate: "2026-09-23",
					env: {
						CURRENT: bindings.vectorizeV2({
							name: "current-index",
							dev: {
								remote: true,
							},
						}),
						LEGACY: bindings.vectorize({
							name: "legacy-index",
						}),
						UNVERSIONED: bindings.vectorize({
							name: "unversioned-index",
						}),
					},
				},
			});
			"
		`);
	});
});
