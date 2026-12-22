import assert from "node:assert";
import { prepareContainerImagesForCfConfig } from "@cloudflare/containers-shared";
import { generateStaticRoutingRuleMatcher } from "@cloudflare/workers-shared/asset-worker/src/utils/rules-engine";
import { getDockerPath } from "@cloudflare/workers-utils/docker-path";
import { buildPublicUrl, CoreHeaders } from "miniflare";
import colors from "picocolors";
import { initRunners } from "../cloudflare-environment";
import {
	ASSET_WORKER_NAME,
	DOCKER_UNAVAILABLE_HINT,
	kRequestType,
	ROUTER_WORKER_NAME,
} from "../constants";
import { assertIsNotPreview } from "../context";
import {
	compareExportTypes,
	compareWorkerNameToExportTypesMaps,
	getCurrentWorkerNameToExportTypesMap,
} from "../export-types";
import { getDevMiniflareOptions } from "../miniflare-options";
import { createRequestHandler, resolveRequestTarget } from "../request-handler";
import { UNKNOWN_HOST } from "../shared";
import { debuglog } from "../utils";
import { handleWebSocket } from "../websockets";
import type {
	AssetsOnlyPluginContext,
	PluginContext,
	WorkersPluginContext,
} from "../context";
import type { ResolvedPluginConfig } from "../plugin-config";
import type { ContainerDevOptions } from "@cloudflare/containers-shared";
import type { StaticRouting } from "@cloudflare/workers-shared/utils/types";
import type * as vite from "vite";

/**
 * Configures Miniflare for `viteDevServer` again after a restart failed.
 * The replacement server may have configured Miniflare and connected the module runners to
 * itself before it failed. Vite then keeps `viteDevServer`, whose requests and file changes
 * would otherwise no longer reach the runners.
 */
export async function restoreMiniflareAfterFailedRestart(
	ctx: PluginContext,
	viteDevServer: vite.ViteDevServer,
	resolvedConfigs: {
		resolvedPluginConfig: ResolvedPluginConfig;
		resolvedViteConfig: vite.ResolvedConfig;
	}
): Promise<void> {
	if (!ctx.isMiniflareConfiguredForOtherDevServer(viteDevServer)) {
		return;
	}

	debuglog("Restart failed. Configuring Miniflare for the previous server");
	ctx.setMiniflareDevServer(viteDevServer);
	// Vite reuses plugin instances that are passed inline, so the replacement server may
	// have replaced the configs that `ctx` holds for `viteDevServer`.
	ctx.setResolvedPluginConfig(resolvedConfigs.resolvedPluginConfig);
	ctx.setResolvedViteConfig(resolvedConfigs.resolvedViteConfig);
	assertIsNotPreview(ctx);
	const { miniflareOptions, containerOptions } = await getDevMiniflareOptions(
		ctx,
		viteDevServer
	);
	await ctx.startOrUpdateMiniflare(miniflareOptions);

	if (ctx.resolvedPluginConfig.type === "workers") {
		await initRunners(ctx.resolvedPluginConfig, viteDevServer, ctx.miniflare);
	}

	// The options name new image tags for the containers, so build them again.
	if (containerOptions !== undefined) {
		await prepareContainerImages(ctx, viteDevServer, containerOptions);
	}
}

/** Builds or pulls the container images that the Miniflare options name. */
async function prepareContainerImages(
	ctx: AssetsOnlyPluginContext | WorkersPluginContext,
	viteDevServer: vite.ViteDevServer,
	containerOptions: ContainerDevOptions[]
): Promise<void> {
	const dockerPath = getDockerPath();
	viteDevServer.config.logger.info(
		colors.dim(
			colors.yellow("∷ Building container images for local development...\n")
		)
	);

	await prepareContainerImagesForCfConfig({
		dockerPath,
		containerOptions,
		settings: ctx.resolvedPluginConfig.settings,
		logger: viteDevServer.config.logger,
		dockerUnavailableHint: DOCKER_UNAVAILABLE_HINT,
	});

	viteDevServer.config.logger.info(
		colors.dim(
			colors.yellow(
				"\n⚡️ Containers successfully built. To rebuild your containers during development, restart the Vite dev server (r + enter)."
			)
		)
	);
}

/** Configure the Cloudflare runtime for Vite development. */
export async function configureDevServer(
	ctx: PluginContext,
	viteDevServer: vite.ViteDevServer
) {
	assertIsNotPreview(ctx);
	const initialOptions = await getDevMiniflareOptions(ctx, viteDevServer);
	let containerOptions = initialOptions.containerOptions;
	ctx.setMiniflareDevServer(viteDevServer);
	await ctx.startOrUpdateMiniflare(initialOptions.miniflareOptions);

	// Dispose Miniflare when the dev server shuts down.
	// Note Vite's `restartServer` calls `server.close()` on every restart, so we skip
	// teardown while restarting.
	const closeServer = viteDevServer.close.bind(viteDevServer);
	viteDevServer.close = async () => {
		try {
			await closeServer();
		} finally {
			if (!ctx.isRestartingDevServer) {
				try {
					await ctx.disposeMiniflare();
				} catch (error) {
					debuglog("Failed to dispose Miniflare instance:", error);
				}
			}
		}
	};

	// Once the HTTP server is listening, update Miniflare's publicUrl with
	// the actual address. This ensures "Cloudflare Stream" preview URLs always reflect
	// the real server URL — even if Vite bumped the port.
	if (viteDevServer.httpServer) {
		viteDevServer.httpServer.on("listening", () => {
			const addr = viteDevServer.httpServer?.address();
			if (typeof addr === "object" && addr !== null) {
				const serverConfig = viteDevServer.config.server;
				ctx.miniflare.publicUrl = buildPublicUrl({
					hostname:
						typeof serverConfig.host === "string"
							? serverConfig.host
							: undefined,
					port: addr.port,
					secure: !!serverConfig.https,
				});
			}
		});
	}

	if (ctx.resolvedPluginConfig.type === "workers") {
		debuglog("Initializing the Vite module runners");
		await initRunners(ctx.resolvedPluginConfig, viteDevServer, ctx.miniflare);
		const currentWorkerNameToExportTypesMap =
			await getCurrentWorkerNameToExportTypesMap(
				ctx.resolvedPluginConfig,
				viteDevServer,
				ctx.miniflare
			);
		const hasChanged = compareWorkerNameToExportTypesMaps(
			ctx.workerNameToExportTypesMap,
			currentWorkerNameToExportTypesMap
		);

		if (hasChanged) {
			ctx.setWorkerNameToExportTypesMap(currentWorkerNameToExportTypesMap);
			const updatedOptions = await getDevMiniflareOptions(ctx, viteDevServer);
			containerOptions = updatedOptions.containerOptions;
			await ctx.startOrUpdateMiniflare(updatedOptions.miniflareOptions);
			await initRunners(ctx.resolvedPluginConfig, viteDevServer, ctx.miniflare);
		}

		for (const environmentName of ctx.resolvedPluginConfig.environmentNameToWorkerMap.keys()) {
			const environment = viteDevServer.environments[environmentName];
			assert(
				environment,
				`Expected environment "${environmentName}" to be defined`
			);
			environment.hot.on(
				"vite-plugin-cloudflare:worker-export-types",
				async (newExportTypes) => {
					const workerConfig = ctx.getWorkerConfig(environmentName);
					assert(
						workerConfig,
						`Expected workerConfig for environment "${environmentName}" to be defined`
					);
					const oldExportTypes = ctx.workerNameToExportTypesMap.get(
						workerConfig.name
					);
					assert(
						oldExportTypes,
						`Expected export types for Worker "${workerConfig.name}" to be defined`
					);
					const exportTypeHasChanged = compareExportTypes(
						oldExportTypes,
						newExportTypes
					);

					if (exportTypeHasChanged) {
						viteDevServer.config.logger.info(
							colors.dim(
								colors.yellow(
									"Worker exports have changed. Restarting dev server."
								)
							)
						);
						await viteDevServer.restart();
					}
				}
			);
		}

		const entryWorkerConfig = ctx.entryWorkerConfig;
		assert(entryWorkerConfig, `No entry Worker config`);
		const entryWorkerName = entryWorkerConfig.name;

		// The HTTP server is not available in middleware mode
		if (viteDevServer.httpServer) {
			handleWebSocket(
				viteDevServer.httpServer,
				ctx.miniflare,
				entryWorkerName,
				viteDevServer.config.server.ws !== false
			);
		}

		const staticRouting: StaticRouting | undefined =
			entryWorkerConfig.assets?.runWorkerFirst === true
				? { user_worker: ["/*"] }
				: ctx.resolvedPluginConfig.staticRouting;

		if (staticRouting) {
			const excludeRulesMatcher = generateStaticRoutingRuleMatcher(
				staticRouting.asset_worker ?? []
			);
			const includeRulesMatcher = generateStaticRoutingRuleMatcher(
				staticRouting.user_worker
			);
			const userWorkerHandler = createRequestHandler(async (request) => {
				request.headers.set(CoreHeaders.ROUTE_OVERRIDE, entryWorkerName);

				return ctx.miniflare.dispatchFetch(request, {
					redirect: "manual",
				});
			});

			viteDevServer.middlewares.use(
				function cloudflarePreMiddleware(req, res, next) {
					assert(req.url, `req.url not defined`);
					// Only the URL pathname is used to match rules
					const request = new Request(
						resolveRequestTarget(req.url, UNKNOWN_HOST)
					);

					if (req[kRequestType] === "asset") {
						next();
					} else if (excludeRulesMatcher({ request })) {
						req[kRequestType] = "asset";
						next();
					} else if (includeRulesMatcher({ request })) {
						void userWorkerHandler(req, res, next);
					} else {
						next();
					}
				}
			);
		}

		if (containerOptions !== undefined) {
			await prepareContainerImages(ctx, viteDevServer, containerOptions);
		}
	}

	return () => {
		// post middleware
		viteDevServer.middlewares.use(
			createRequestHandler(async (request, req) => {
				if (req[kRequestType] === "asset") {
					request.headers.set(CoreHeaders.ROUTE_OVERRIDE, ASSET_WORKER_NAME);

					return ctx.miniflare.dispatchFetch(request, {
						redirect: "manual",
					});
				} else {
					request.headers.set(CoreHeaders.ROUTE_OVERRIDE, ROUTER_WORKER_NAME);

					return ctx.miniflare.dispatchFetch(request, {
						redirect: "manual",
					});
				}
			})
		);
	};
}
