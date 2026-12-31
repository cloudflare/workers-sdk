import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineProject, mergeConfig } from "vitest/config";
import configShared from "../../../vitest.shared";

export default mergeConfig(
	configShared,
	defineProject({
		plugins: [cloudflareTest({ config: true })],
		// `createWorker()` builds the Worker with this Vite config, so defines,
		// aliases and plugins apply to it too
		define: { __APP_VERSION__: JSON.stringify("1.2.3") },
	})
);
