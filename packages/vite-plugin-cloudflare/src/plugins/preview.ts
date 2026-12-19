import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { prepareContainerImagesForCfConfig } from "@cloudflare/containers-shared";
import { removeDir, removeDirSync } from "@cloudflare/workers-utils";
import { getDockerPath } from "@cloudflare/workers-utils/docker-path";
import { buildPublicUrl } from "miniflare";
import colors from "picocolors";
import { DOCKER_UNAVAILABLE_HINT } from "../constants";
import { assertIsPreview } from "../context";
import { getPreviewMiniflareOptions } from "../miniflare-options";
import { createRequestHandler } from "../request-handler";
import { debuglog } from "../utils";
import { handleWebSocket } from "../websockets";
import type { PluginContext, PreviewPluginContext } from "../context";
import type * as vite from "vite";

const isolatedPaths = new Set<string>();
// Ctrl+C exits through Miniflare's SIGINT handler without closing the server
process.on("exit", () => {
	for (const isolatedPath of isolatedPaths) {
		try {
			removeDirSync(isolatedPath);
		} catch (error) {
			debuglog("Failed to remove isolated preview storage", error);
		}
	}
});

/** Configure the Cloudflare runtime for Vite preview. */
export async function configurePreviewServer(
	ctx: PluginContext,
	vitePreviewServer: vite.PreviewServer
) {
	assertIsPreview(ctx);

	const sharedStorage = await createSharedStorage(ctx);

	// Ensure Miniflare is disposed when the preview server is closed during prerendering
	const closePreviewServer = vitePreviewServer.close.bind(vitePreviewServer);
	vitePreviewServer.close = async () => {
		const results = await Promise.allSettled([
			ctx.disposeMiniflare(),
			closePreviewServer(),
		]);
		// workerd must release the directory before it can be removed
		await sharedStorage?.remove();
		const failure = results.find(
			(result): result is PromiseRejectedResult => result.status === "rejected"
		);
		if (failure) {
			throw failure.reason;
		}
	};

	const { miniflareOptions, containerOptions } =
		await getPreviewMiniflareOptions(ctx, vitePreviewServer, sharedStorage);
	await ctx.startOrUpdateMiniflare(miniflareOptions);

	if (containerOptions !== undefined) {
		vitePreviewServer.config.logger.info(
			colors.dim(colors.yellow("∷ Preparing Containers for local preview...\n"))
		);
		// Local application images were prepared by the build and are
		// referenced directly from Build Output. Remote references are pulled
		// here so managed registry authentication can be applied. The
		// Miniflare Container sidecar is always prepared as well.
		await prepareContainerImagesForCfConfig({
			dockerPath: getDockerPath(),
			containerOptions,
			settings: ctx.resolvedPluginConfig.settings,
			logger: vitePreviewServer.config.logger,
			dockerUnavailableHint: DOCKER_UNAVAILABLE_HINT,
		});
	}

	// Once the HTTP server is listening, update Miniflare's publicUrl with
	// the actual address. This ensures "Cloudflare Stream" preview URLs always reflect
	// the real server URL — even if Vite bumped the port.
	if (vitePreviewServer.httpServer) {
		vitePreviewServer.httpServer.on("listening", () => {
			const addr = vitePreviewServer.httpServer?.address();
			if (typeof addr === "object" && addr !== null) {
				const serverConfig = vitePreviewServer.config.preview;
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
	handleWebSocket(vitePreviewServer.httpServer, ctx.miniflare);

	// In preview mode we put our middleware at the front of the chain so that all assets are handled in Miniflare
	vitePreviewServer.middlewares.use(
		createRequestHandler((request) => {
			return ctx.miniflare.dispatchFetch(request, { redirect: "manual" });
		})
	);
}

async function createSharedStorage(
	ctx: PreviewPluginContext
): Promise<
	| { isolatedResourcePersistencePath: string; remove: () => Promise<void> }
	| undefined
> {
	const { experimental, persistState } = ctx.resolvedPluginConfig;
	// Shared storage is coordinated through the persisted state directory
	if (!experimental.sharedPreviewStorage || persistState === false) {
		return;
	}

	const isolatedPath = await fsp.mkdtemp(
		path.join(os.tmpdir(), "vite-plugin-cloudflare-")
	);
	isolatedPaths.add(isolatedPath);

	return {
		isolatedResourcePersistencePath: isolatedPath,
		async remove() {
			await removeDir(isolatedPath);
			isolatedPaths.delete(isolatedPath);
		},
	};
}
