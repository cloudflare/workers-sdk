import { DEFAULT_COMPAT_DATE } from "@cloudflare/workers-utils";
import { ConfigChangeCoordinator } from "./config-change-coordinator";
import { PluginContext } from "./context";
import { resolvePluginConfig } from "./plugin-config";
import { additionalModulesPlugin } from "./plugins/additional-modules";
import {
	buildOutputCleanPlugin,
	buildOutputPlugin,
} from "./plugins/build-output";
import { configPlugin } from "./plugins/config";
import { debugPlugin } from "./plugins/debug";
import {
	nodeJsAlsPlugin,
	nodeJsCompatPlugin,
	nodeJsCompatWarningsPlugin,
} from "./plugins/nodejs-compat";
import { rscPlugin } from "./plugins/rsc";
import {
	agentHintPlugin,
	devPlugin,
	previewPlugin,
	shortcutsPlugin,
} from "./plugins/runtime";
import { triggerHandlersPlugin } from "./plugins/trigger-handlers";
import { tunnelPlugin } from "./plugins/tunnel";
import {
	virtualClientFallbackPlugin,
	virtualModulesPlugin,
} from "./plugins/virtual-modules";
import { wasmHelperPlugin } from "./plugins/wasm";
import { debuglog } from "./utils";
import type { SharedContext } from "./context";
import type { PluginConfig } from "./plugin-config";
import type { CompatDate } from "@cloudflare/workers-utils";
import type * as vite from "vite";

// TODO: simplify this function in the next major release (DEVX-2533)
/**
 * @deprecated Set a compatibility date explicitly instead (as `YYYY-MM-DD`)
 *
 * Gets the compatibility date to use with the local workerd version.
 *
 * Note: the function's signature is as is because it needs to be backward compatibly with
 *       a previous iteration of this, it will be simplified in the next major version of this package.
 *
 * @param _options Unused argument (present only for backward compatibility)
 * @returns Object containing the compatibility date (this is not the date directly for backward compatibility)
 */
export function getLocalWorkerdCompatibilityDate(_options?: {
	projectPath?: string;
}): { date: CompatDate; source: "workerd" | "fallback" } {
	return { date: DEFAULT_COMPAT_DATE, source: "workerd" };
}

export type {
	CloudflareConfig,
	PluginConfig,
	WorkerConfig,
} from "./plugin-config";

const sharedContext: SharedContext = {
	configChangeCoordinator: new ConfigChangeCoordinator(),
	restartingDevServerCount: 0,
	tunnelHostnames: new Set(),
};

/**
 * Vite plugin that enables a full-featured integration between Vite and the Cloudflare Workers runtime.
 *
 * See the [README](https://github.com/cloudflare/workers-sdk/tree/main/packages/vite-plugin-cloudflare#readme) for more details.
 *
 * @param pluginConfig An optional {@link PluginConfig} object.
 */
export function cloudflare(pluginConfig: PluginConfig = {}): vite.Plugin[] {
	const ctx = new PluginContext(sharedContext);

	return [
		{
			name: "vite-plugin-cloudflare",
			sharedDuringBuild: true,
			async config(userConfig, env) {
				ctx.setResolvedPluginConfig(
					await resolvePluginConfig(pluginConfig, userConfig, env)
				);

				if (env.command === "build") {
					process.env.CLOUDFLARE_VITE_BUILD = "true";
				}
			},
			async configureServer(viteDevServer) {
				ctx.configChangeCoordinator.registerServer(ctx, viteDevServer);

				// Patch the `server.restart` method to track whether the server is restarting or not.
				// The dev plugin keeps the Miniflare instance across a restart for the restarted
				// server to reuse, so dispose it if the restarted config drops the dev plugin.
				// When the restart fails, Vite keeps this server, so configure Miniflare for it again
				// if the replacement server configured Miniflare before failing.
				const restartServer = viteDevServer.restart.bind(viteDevServer);
				viteDevServer.restart = async () => {
					try {
						ctx.beginRestartingDevServer();
						// Don't start a restart while a recovery from a failed restart is running.
						await ctx.devServerRecovery;
						debuglog("From server.restart(): Restarting server...");
						await restartServer();
						if (
							!viteDevServer.config.plugins.some(
								(plugin) => plugin.name === "vite-plugin-cloudflare:dev"
							)
						) {
							try {
								await ctx.disposeMiniflare();
							} catch (error) {
								debuglog("Failed to dispose Miniflare instance:", error);
							}
						} else {
							// Callers that shared this restart all wait for the same recovery.
							await ctx.recoverDevServer(async () => {
								try {
									const { restoreMiniflareAfterFailedRestart } =
										await import("./plugins/dev");
									await restoreMiniflareAfterFailedRestart(ctx, viteDevServer);
								} catch (error) {
									viteDevServer.config.logger.error(
										`Failed to reconnect the Worker runtime after the restart failed: ${error instanceof Error ? error.message : String(error)}`,
										{
											timestamp: true,
											error: error instanceof Error ? error : undefined,
										}
									);
								}
							});
						}
						debuglog("From server.restart(): Restarted server...");
					} finally {
						ctx.endRestartingDevServer();
						ctx.configChangeCoordinator.restartCompleted();
					}
				};
			},
		},
		configPlugin(ctx),
		rscPlugin(ctx),
		devPlugin(ctx),
		tunnelPlugin(ctx),
		previewPlugin(ctx),
		shortcutsPlugin(ctx),
		agentHintPlugin(ctx),
		debugPlugin(ctx),
		triggerHandlersPlugin(ctx),
		virtualModulesPlugin(ctx),
		virtualClientFallbackPlugin(ctx),
		buildOutputCleanPlugin(ctx),
		buildOutputPlugin(ctx),
		wasmHelperPlugin(ctx),
		additionalModulesPlugin(ctx),
		nodeJsAlsPlugin(ctx),
		nodeJsCompatPlugin(ctx),
		nodeJsCompatWarningsPlugin(ctx),
	];
}
