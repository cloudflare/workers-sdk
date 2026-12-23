import path from "node:path";
import { maybeStartOrUpdateRemoteProxySession } from "@cloudflare/remote-bindings";
import { normalizeAndValidateConfig } from "@cloudflare/workers-utils/config";
import { createLogger } from "vite";
import { test, vi } from "vitest";
import { PluginContext } from "../context";
import {
	getDevMiniflareOptions,
	getPreviewMiniflareOptions,
} from "../miniflare-options";
import type { PreviewPluginContext, WorkersPluginContext } from "../context";
import type { ResolvedPluginConfig } from "../plugin-config";
import type { RemoteProxySessionData } from "@cloudflare/remote-bindings";
import type { RemoteProxyConnectionString } from "miniflare";
import type * as vite from "vite";

vi.mock("@cloudflare/remote-bindings", () => ({
	maybeStartOrUpdateRemoteProxySession: vi.fn(),
}));

// These tests inspect configuration without executing the embedded Worker scripts.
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

test.for([
	["dev", true],
	["dev", false],
	["preview", true],
	["preview", false],
] as const)(
	"keeps remote sessions when remote bindings are disabled and disposes them with Miniflare in %s (Worker config file: %s)",
	async ([mode, hasConfigFile], { expect }) => {
		const sessionData: RemoteProxySessionData = {
			session: {
				ready: Promise.resolve(),
				dispose: vi.fn(async () => {}),
				updateBindings: vi.fn(),
				remoteProxyConnectionString: new URL(
					"http://localhost:8787"
				) as RemoteProxyConnectionString,
			},
			remoteBindings: {},
		};
		const startSession = vi.mocked(maybeStartOrUpdateRemoteProxySession);
		startSession.mockReset().mockResolvedValue(sessionData);
		const workerName = `shared-remote-${mode}`;
		const workerConfig = normalizeAndValidateConfig(
			{
				name: workerName,
				compatibility_date: "2026-01-01",
				ai: { binding: "AI" },
			},
			path.resolve(`shared-remote-${mode}/wrangler.json`),
			undefined,
			{}
		).config;
		if (!hasConfigFile) {
			workerConfig.configPath = undefined;
		}
		const worker = { config: workerConfig };
		const resolvedPluginConfig = {
			type: mode === "dev" ? "workers" : "preview",
			remoteBindings: true,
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
		ctx.setWorkerNameToExportTypesMap(new Map([[workerName, {}]]));
		const config = {
			root: process.cwd(),
			mode: "development",
			logger: createLogger("silent"),
			logLevel: "silent",
			server: { port: 0, headers: {} },
			preview: { port: 0 },
		} as unknown as vite.ResolvedConfig;
		ctx.setResolvedViteConfig(config);
		async function getOptions() {
			return mode === "dev"
				? getDevMiniflareOptions(
						ctx as WorkersPluginContext,
						{
							config,
						} as vite.ViteDevServer
					)
				: getPreviewMiniflareOptions(
						ctx as PreviewPluginContext,
						{
							config,
						} as vite.PreviewServer
					);
		}

		await getOptions();
		expect(startSession).toHaveBeenCalledOnce();
		resolvedPluginConfig.remoteBindings = false;
		const disabled = await getOptions();
		expect(startSession).toHaveBeenCalledOnce();
		expect(
			disabled.miniflareOptions.workers.find(
				(candidate) => candidate.config.name === worker.config.name
			)?.dev?.remoteProxyConnectionString
		).toBeUndefined();
		expect(sessionData.session.dispose).not.toHaveBeenCalled();

		resolvedPluginConfig.remoteBindings = true;
		const enabled = await getOptions();
		expect(startSession).toHaveBeenCalledTimes(2);
		expect(startSession.mock.calls[1]?.[1]).toBe(sessionData);
		expect(
			enabled.miniflareOptions.workers.find(
				(candidate) => candidate.config.name === worker.config.name
			)?.dev?.remoteProxyConnectionString
		).toBe(sessionData.session.remoteProxyConnectionString);
		expect(sessionData.session.dispose).not.toHaveBeenCalled();

		await ctx.disposeMiniflare();
		expect(sessionData.session.dispose).toHaveBeenCalledOnce();

		// A server created later in the same process starts its own session
		await getOptions();
		expect(startSession.mock.calls[2]?.[1]).toBeNull();
	}
);
