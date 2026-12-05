import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineProject, mergeConfig } from "vitest/config";
import configShared from "../../../vitest.shared";

export default mergeConfig(
	configShared,
	defineProject({
		plugins: [
			cloudflareTest({
				config: true,
				// Keep the Containers in `cloudflare.config.ts` but don't run them,
				// so these tests don't need Docker
				containers: false,
			}),
		],
		test: {
			include: ["test/container-disabled.test.ts"],
			name: "container-app-disabled",
		},
	})
);
