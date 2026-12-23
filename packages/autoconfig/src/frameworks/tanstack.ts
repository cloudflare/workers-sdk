import { Framework } from "./framework-class";
import { transformViteConfig } from "./utils/vite-config";
import { installCloudflareVitePlugin } from "./utils/vite-plugin";
import {
	CF_VITE_PLUGIN_VERSION_RANGE,
	WRANGLER_VITE_PLUGIN_VERSION_RANGE,
} from "./utils/vite-plugin-version";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";

export class TanstackStart extends Framework {
	readonly env = {
		CLOUDFLARE_VITE_FORCE_BUILD_OUTPUT: "true",
	} as const;

	async configure({
		dryRun,
		projectPath,
		packageManager,
		isWorkspaceRoot,
		target,
		wranglerConfig,
	}: ConfigurationOptions): Promise<ConfigurationResults> {
		if (!dryRun) {
			await installCloudflareVitePlugin({
				packageManager: packageManager.type,
				isWorkspaceRoot,
				projectPath,
				version:
					target === "cf"
						? CF_VITE_PLUGIN_VERSION_RANGE
						: WRANGLER_VITE_PLUGIN_VERSION_RANGE,
			});

			transformViteConfig(projectPath, { target, viteEnvironmentName: "ssr" });
		}

		return {
			buildTool: "vite",
			// A Wrangler config's `main` is the project's own Worker entry, which already serves the app
			entrypoint: wranglerConfig?.main ?? "@tanstack/react-start/server-entry",
		};
	}

	configurationDescription = "Configuring project for Tanstack Start";
}
