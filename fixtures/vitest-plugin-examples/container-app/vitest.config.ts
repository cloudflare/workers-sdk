import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineProject, mergeConfig } from "vitest/config";
import configShared from "../../../vitest.shared";

export default mergeConfig(
	configShared,
	defineProject({
		plugins: [
			cloudflareTest({
				config: true,
			}),
		],
		test: {
			include: ["test/container.test.ts"],
			name: "container-app",
		},
	})
);
