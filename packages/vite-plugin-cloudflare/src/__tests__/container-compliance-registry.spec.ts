import fs from "node:fs";
import path from "node:path";
import { runInTempDir } from "@cloudflare/workers-utils/test-helpers";
import { resolveConfig } from "vite";
import { describe, test, vi } from "vitest";
import * as wrangler from "wrangler";
import { PluginContext } from "../context";
import {
	getDevMiniflareOptions,
	getPreviewMiniflareOptions,
} from "../miniflare-options";
import type { PreviewPluginContext, WorkersPluginContext } from "../context";
import type { ResolvedPluginConfig } from "../plugin-config";
import type * as vite from "vite";
import type { Unstable_Config } from "wrangler";

// The dev test inspects configuration without executing the embedded Worker scripts.
vi.mock("node:fs", async (importOriginal) => {
	const original = await importOriginal<typeof import("node:fs")>();
	const { fileURLToPath } = await import("node:url");
	const sourceWorkers = fileURLToPath(new URL("../workers/", import.meta.url));
	return {
		...original,
		readFileSync(
			file: Parameters<typeof original.readFileSync>[0],
			options?: Parameters<typeof original.readFileSync>[1]
		) {
			if (
				typeof file === "string" &&
				file.startsWith(sourceWorkers) &&
				file.endsWith(".js")
			) {
				return "export default {};";
			}
			return original.readFileSync(file, options);
		},
	};
});

const DIGEST = `sha256:${"a".repeat(64)}`;

describe("Container registry selection by compliance region", () => {
	runInTempDir();

	function createWorkerConfig(): Unstable_Config {
		fs.writeFileSync("index.js", "export default {};");
		fs.writeFileSync(
			"wrangler.jsonc",
			JSON.stringify({
				name: "worker",
				account_id: "fedramp-account",
				compliance_region: "fedramp_high",
				main: "./index.js",
				compatibility_date: "2026-09-05",
				containers: [
					{
						name: "managed-container",
						scheduling_policy: "durable_object",
						// A digest-pinned image without a registry host is pulled from the
						// registry that the Worker's compliance region selects.
						images: { app: { image: `fedramp-account/app@${DIGEST}` } },
					},
				],
				exports: {
					ContainerDO: {
						type: "durable-object",
						storage: "sqlite",
						container: "managed-container",
					},
				},
				durable_objects: {
					bindings: [{ name: "CONTAINER", class_name: "ContainerDO" }],
				},
			})
		);
		return wrangler.unstable_readConfig({
			config: path.resolve("wrangler.jsonc"),
		});
	}

	function stubEnv() {
		vi.stubEnv("WRANGLER_DOCKER_HOST", "unix:///test/docker.sock");
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", undefined);
		vi.stubEnv("CLOUDFLARE_CONTAINER_REGISTRY", undefined);
		vi.stubEnv("WRANGLER_API_ENVIRONMENT", undefined);
	}

	function getImageUris(
		containerOptionsByWorker: Map<unknown, readonly object[]>
	) {
		return [...containerOptionsByWorker.values()].flatMap((options) =>
			options.flatMap((option) =>
				"image_uri" in option && typeof option.image_uri === "string"
					? [option.image_uri]
					: []
			)
		);
	}

	test("dev pulls hostless Durable Object images from the Worker's compliance registry", async ({
		expect,
	}) => {
		stubEnv();
		const workerConfig = createWorkerConfig();
		const resolvedViteConfig = await resolveConfig(
			{ logLevel: "silent", root: process.cwd() },
			"serve"
		);
		const worker = { config: workerConfig };
		const resolvedPluginConfig = {
			type: "workers",
			remoteBindings: false,
			inspectorPort: false,
			persistState: false,
			containers: [],
			workers: [workerConfig],
			entryWorkerEnvironmentName: "worker",
			environmentNameToWorkerMap: new Map([["worker", worker]]),
		} as unknown as ResolvedPluginConfig;
		const ctx = new PluginContext({
			hasShownWorkerConfigWarnings: false,
			restartingDevServerCount: 0,
			tunnelHostnames: new Set(),
		});
		ctx.setResolvedPluginConfig(resolvedPluginConfig);
		ctx.setWorkerNameToExportTypesMap(new Map([["worker", {}]]));
		ctx.setResolvedViteConfig(resolvedViteConfig);

		const { containerOptionsByWorker } = await getDevMiniflareOptions(
			ctx as WorkersPluginContext,
			{ config: resolvedViteConfig } as vite.ViteDevServer
		);

		expect(getImageUris(containerOptionsByWorker)).toEqual([
			`registry.fed.cloudflare.com/fedramp-account/app@${DIGEST}`,
		]);
	});

	test("preview pulls hostless Durable Object images from the Worker's compliance registry", async ({
		expect,
	}) => {
		stubEnv();
		const workerConfig = createWorkerConfig();
		const resolvedViteConfig = await resolveConfig(
			{ logLevel: "silent", root: process.cwd() },
			"serve"
		);
		const ctx = {
			resolvedPluginConfig: {
				type: "preview",
				workers: [workerConfig],
				persistState: false,
				inspectorPort: false,
				experimental: { headersAndRedirectsDevModeSupport: false },
				remoteBindings: false,
				tunnel: { autoStart: false },
			},
			resolvedViteConfig,
			remoteProxySessions: new Map(),
		} as unknown as PreviewPluginContext;

		const { containerOptionsByWorker } = await getPreviewMiniflareOptions(ctx, {
			config: resolvedViteConfig,
		} as vite.PreviewServer);

		expect(getImageUris(containerOptionsByWorker)).toEqual([
			`registry.fed.cloudflare.com/fedramp-account/app@${DIGEST}`,
		]);
	});
});
