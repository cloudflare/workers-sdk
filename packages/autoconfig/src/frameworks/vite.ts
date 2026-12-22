import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { usesTypescript } from "../uses-typescript";
import { Framework } from "./framework-class";
import {
	checkIfViteConfigUsesCloudflarePlugin,
	configureViteConfig,
	hasViteConfig,
} from "./utils/vite-config";
import { installCloudflareVitePlugin } from "./utils/vite-plugin";
import {
	CF_VITE_PLUGIN_VERSION_RANGE,
	WRANGLER_VITE_PLUGIN_VERSION_RANGE,
} from "./utils/vite-plugin-version";
import type { AutoConfigTarget } from "../context";
import type {
	ConfigurationOptions,
	ConfigurationResults,
} from "./framework-class";

export class Vite extends Framework {
	override readonly supportsMode = true;

	readonly env = {
		CLOUDFLARE_VITE_FORCE_BUILD_OUTPUT: "true",
	} as const;

	isConfigured(
		projectPath: string,
		{ target = "cf" }: { target?: AutoConfigTarget } = {}
	): boolean {
		if (target !== "wrangler") {
			return false;
		}
		if (!hasViteConfig(projectPath)) {
			return false;
		}
		return checkIfViteConfigUsesCloudflarePlugin(projectPath);
	}

	async configure({
		dryRun,
		projectPath,
		packageManager,
		isWorkspaceRoot,
		target,
		wranglerConfig,
	}: ConfigurationOptions): Promise<ConfigurationResults> {
		if (hasViteConfig(projectPath)) {
			configureViteConfig(projectPath, false, target);
		}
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

			if (hasViteConfig(projectPath)) {
				configureViteConfig(projectPath, true, target);
			} else {
				createViteConfig(projectPath, target);
			}
		}

		return {
			buildTool: "vite",
			// A Wrangler config already decides how unmatched paths are routed
			assets: wranglerConfig?.configPath
				? undefined
				: { notFoundHandling: "single-page-application" },
		};
	}
}

/**
 * Creates a minimal `vite.config` file with the Cloudflare plugin already
 * configured. Used when a project that builds with Vite has no config file (e.g. projects
 * scaffolded with `npm create vite@latest --template vanilla`, or a Hono app).
 *
 * Use an explicit ESM extension for cf so the config can load the ESM-only
 * plugin without changing the project's package.json module type.
 */
export function createViteConfig(
	projectPath: string,
	target: AutoConfigTarget
): void {
	const ext =
		target === "cf" ? "mts" : usesTypescript(projectPath) ? "ts" : "js";
	const filePath = join(projectPath, `vite.config.${ext}`);
	const content = `import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
\tplugins: [cloudflare()],
});
`;
	writeFileSync(filePath, content, { flag: "wx" });
}
