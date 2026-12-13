import assert from "node:assert";
import { prepareContainerImagesForCfConfig } from "@cloudflare/containers-shared";
import { generateStaticRoutingRuleMatcher } from "@cloudflare/workers-shared/asset-worker/src/utils/rules-engine";
import { getDockerPath } from "@cloudflare/workers-utils/docker-path";
import { buildPublicUrl, CoreHeaders } from "miniflare";
import colors from "picocolors";
import { initRunners } from "../cloudflare-environment";
import {
	ASSET_WORKER_NAME,
	kRequestType,
	ROUTER_WORKER_NAME,
} from "../constants";
import { assertIsNotPreview } from "../context";
import {
	compareExportTypes,
	compareWorkerNameToExportTypesMaps,
	getCurrentWorkerNameToExportTypesMap,
} from "../export-types";
import {
	getDevMiniflareOptions,
	isFileWithExactPath,
} from "../miniflare-options";
import { createRequestHandler, resolveRequestTarget } from "../request-handler";
import { UNKNOWN_HOST } from "../shared";
import { debuglog } from "../utils";
import { handleWebSocket } from "../websockets";
import type { PluginContext } from "../context";
import type { StaticRouting } from "@cloudflare/workers-shared/utils/types";
import type * as vite from "vite";

/** Configure the Cloudflare runtime for Vite development. */
export async function configureDevServer(
	ctx: PluginContext,
	viteDevServer: vite.ViteDevServer
) {
	assertIsNotPreview(ctx);
	const initialOptions = await getDevMiniflareOptions(ctx, viteDevServer);
	const workersRequestHandler = createRequestHandler(async (request, req) => {
		request.headers.set(
			CoreHeaders.ROUTE_OVERRIDE,
			req[kRequestType] === "asset" ? ASSET_WORKER_NAME : ROUTER_WORKER_NAME
		);

		return ctx.miniflare.dispatchFetch(request, {
			redirect: "manual",
		});
	});
	let containerOptions = initialOptions.containerOptions;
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
			const dockerPath = getDockerPath();
			viteDevServer.config.logger.info(
				colors.dim(
					colors.yellow(
						"∷ Building container images for local development...\n"
					)
				)
			);

			await prepareContainerImagesForCfConfig({
				dockerPath,
				containerOptions,
				settings: ctx.resolvedPluginConfig.settings,
				logger: viteDevServer.config.logger,
			});

			viteDevServer.config.logger.info(
				colors.dim(
					colors.yellow(
						"\n⚡️ Containers successfully built. To rebuild your containers during development, restart the Vite dev server (r + enter)."
					)
				)
			);
		}
	}

	// Vite serves files in the public directory for any request method, but the
	// asset Worker only serves GET and HEAD requests and answers others with a 405.
	// Send other requests for public files to the Workers before Vite serves them.
	// This runs before Vite's internal middleware and before middleware added by
	// plugins listed after this one. Requests matching `server.proxy` are left to
	// Vite, without calling a `bypass` callback, which then handles them as before.
	viteDevServer.middlewares.use(
		function cloudflarePublicFileMiddleware(req, res, next) {
			if (
				req.method === "GET" ||
				req.method === "HEAD" ||
				!req.url ||
				isProxiedRequest(req.url, viteDevServer.config)
			) {
				next();
				return;
			}

			void isPublicFileRequest(req.url, viteDevServer.config).then(
				(isPublicFile) => {
					if (isPublicFile) {
						void workersRequestHandler(req, res, next);
					} else {
						next();
					}
				},
				next
			);
		}
	);

	return () => {
		// post middleware
		viteDevServer.middlewares.use(workersRequestHandler);
	};
}

/**
 * Returns whether Vite's `server.proxy` handles the request target.
 * Vite adds its proxy middleware after the plugin's middleware, so requests it handles are left to it.
 *
 * @param url The request target, in origin form
 * @param config The resolved Vite config
 */
function isProxiedRequest(url: string, config: vite.ResolvedConfig): boolean {
	const { proxy } = config.server;

	return (
		proxy !== undefined &&
		Object.keys(proxy).some((context) =>
			context.startsWith("^")
				? new RegExp(context).test(url)
				: url.startsWith(context)
		)
	);
}

/**
 * Returns whether Vite's public directory middleware would serve a file for the request target.
 *
 * @param url The request target, in origin form
 * @param config The resolved Vite config
 */
async function isPublicFileRequest(
	url: string,
	config: vite.ResolvedConfig
): Promise<boolean> {
	const { base, publicDir } = config;

	if (!publicDir || !url.startsWith("/")) {
		return false;
	}

	let pathname = url.replace(/[?#].*$/s, "");

	// Vite strips `base` from the request target before serving public files
	if (base !== "/") {
		if (!pathname.startsWith(base)) {
			return false;
		}

		pathname = pathname.slice(base.length - 1);
	}

	try {
		pathname = decodeURI(pathname);
	} catch {
		return false;
	}

	return isFileWithExactPath(publicDir, pathname);
}
