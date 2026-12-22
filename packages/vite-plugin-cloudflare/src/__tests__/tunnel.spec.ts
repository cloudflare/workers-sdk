import { stripVTControlCharacters } from "node:util";
import { resolveNamedTunnel, startTunnel } from "@cloudflare/workers-utils";
import { createDeferred } from "@cloudflare/workers-utils/test-helpers";
import { createServer, preview } from "vite";
import {
	afterEach,
	beforeEach,
	describe,
	it,
	onTestFinished,
	vi,
} from "vitest";
import { createAuth, createAuthForProfile, createLogger } from "../auth";
import { PluginContext } from "../context";
import {
	QUICK_TUNNEL_ALLOWED_HOST,
	resolveDevTunnelOrigin,
	setupPreviewTunnel,
	TunnelManager,
	toggleTunnel,
	setupDevTunnel,
	tunnelPlugin,
} from "../plugins/tunnel";
import type { TunnelConfig } from "../plugin-config";
import type * as vite from "vite";

vi.mock("@cloudflare/workers-utils");
vi.mock("../auth", () => ({
	USER_AGENT: "vite-plugin/test",
	createLogger: vi.fn(() => ({})),
	resolveAuthProfile: vi.fn(() => "default"),
	createAuthForProfile: vi.fn(() => ({
		getActiveProfile: vi.fn(() => "default"),
		requireAuth: vi.fn(
			(options: { account_id?: string }) =>
				options.account_id ?? "selected-account-id"
		),
		requireApiToken: vi.fn(() => ({ apiToken: "test-token" })),
	})),
	createAuth: vi.fn(() => ({
		getActiveProfile: vi.fn(() => "default"),
		requireAuth: vi.fn(
			(options: { account_id?: string }) =>
				options.account_id ?? "selected-account-id"
		),
		requireApiToken: vi.fn(() => ({ apiToken: "test-token" })),
	})),
}));

function createMockPluginContext(options: {
	type: "workers" | "preview";
	tunnel?: TunnelConfig;
	account_id?: string;
	complianceRegion?: "public" | "fedramp-high";
}) {
	const ctx = new PluginContext({
		restartingDevServerCount: 0,
		tunnelHostnames: new Set(),
	});
	Object.defineProperty(ctx, "resolvedPluginConfig", {
		value: {
			type: options.type,
			settings: {
				accountId: options.account_id,
				complianceRegion: options.complianceRegion,
			},
			tunnel: {
				autoStart: options.tunnel?.autoStart ?? false,
				name: options.tunnel?.name,
				allowedMail: options.tunnel?.allowedMail,
			},
		},
	});
	return ctx;
}

describe("tunnel plugin", () => {
	beforeEach(() => {
		vi.mocked(startTunnel).mockReturnValue({
			ready: vi.fn().mockResolvedValue({
				mode: "quick",
				publicUrl: new URL("https://example.trycloudflare.com"),
			}),
			isOpen: vi.fn(() => true),
			extendExpiry: vi.fn(),
			dispose: vi.fn(),
		});
	});

	afterEach(() => {
		vi.resetAllMocks();
	});

	it("starts a tunnel after the server starts listening", async ({
		expect,
	}) => {
		vi.mocked(startTunnel).mockReturnValue({
			ready: vi.fn().mockResolvedValue({
				mode: "quick",
				publicUrl: new URL("https://example.trycloudflare.com"),
			}),
			isOpen: vi.fn(() => true),
			extendExpiry: vi.fn(),
			dispose: vi.fn(),
		});

		const server = await createServer();
		const ctx = createMockPluginContext({
			type: "workers",
			tunnel: { autoStart: true },
		});
		const tunnelManager = new TunnelManager(server.config.logger);
		const restart = vi.spyOn(server, "restart").mockResolvedValue();

		const info = vi
			.spyOn(server.config.logger, "info")
			.mockReturnValue(undefined);
		const error = vi
			.spyOn(server.config.logger, "error")
			.mockReturnValue(undefined);

		onTestFinished(() => server.close());

		await server.listen(0);
		await setupDevTunnel(server, ctx, tunnelManager);

		expect(ctx.getTunnelHostnames()).toEqual(["example.trycloudflare.com"]);
		expect(restart).toHaveBeenCalledTimes(1);
		expect(startTunnel).toHaveBeenCalledWith({
			origin: new URL(server.resolvedUrls?.local?.[0] ?? ""),
			token: undefined,
			allowedMail: undefined,
			extendHint: "Press a + enter to extend by 1 hour.",
			logger: expect.objectContaining({
				log: expect.any(Function),
				warn: expect.any(Function),
				debug: expect.any(Function),
			}),
		});
		expect(startTunnel).toHaveBeenCalledTimes(1);
		expect(error).not.toHaveBeenCalled();
		expect(tunnelManager.publicUrls).toEqual([
			"https://example.trycloudflare.com/",
		]);

		const infoLog = info.mock.calls
			.map(([message]) => stripVTControlCharacters(message))
			.join("\n");
		expect(infoLog).not.toContain("Tunnel:");
	});

	it("reuses the same tunnel when the origin is unchanged", async ({
		expect,
	}) => {
		vi.mocked(startTunnel).mockReturnValue({
			ready: vi.fn().mockResolvedValue({
				mode: "quick",
				publicUrl: new URL("https://example.trycloudflare.com"),
			}),
			isOpen: vi.fn(() => true),
			extendExpiry: vi.fn(),
			dispose: vi.fn(),
		});

		const server = await createServer();
		const ctx = createMockPluginContext({
			type: "workers",
			tunnel: { autoStart: true },
		});
		const tunnelManager = new TunnelManager(server.config.logger);
		const restart = vi.spyOn(server, "restart").mockResolvedValue();

		onTestFinished(() => server.close());

		await server.listen(0);
		await setupDevTunnel(server, ctx, tunnelManager);

		expect(startTunnel).toHaveBeenCalledTimes(1);
		expect(restart).toHaveBeenCalledTimes(1);
		restart.mockClear();

		await server.restart();

		expect(startTunnel).toHaveBeenCalledTimes(1);
		expect(restart).toHaveBeenCalledTimes(1);
		restart.mockClear();

		await setupDevTunnel(server, ctx, tunnelManager);

		expect(startTunnel).toHaveBeenCalledTimes(1);
		expect(restart).not.toHaveBeenCalled();
	});

	it("restarts the tunnel when the allowed mail list changes", async ({
		expect,
	}) => {
		const server = await createServer();
		const ctx = createMockPluginContext({
			type: "workers",
			tunnel: {
				autoStart: true,
				allowedMail: ["alice@example.com"],
			},
		});
		const tunnelManager = new TunnelManager(server.config.logger);
		vi.spyOn(server, "restart").mockResolvedValue();

		onTestFinished(() => server.close());

		await server.listen(0);
		await setupDevTunnel(server, ctx, tunnelManager);

		expect(startTunnel).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({ allowedMail: ["alice@example.com"] })
		);

		ctx.resolvedPluginConfig.tunnel.allowedMail = ["bob@example.com"];
		await setupDevTunnel(server, ctx, tunnelManager);

		expect(startTunnel).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({ allowedMail: ["bob@example.com"] })
		);
	});

	it("treats an empty allowed mail list as unprotected", async ({ expect }) => {
		const server = await createServer();
		const ctx = createMockPluginContext({
			type: "workers",
			tunnel: {
				autoStart: true,
				allowedMail: [],
			},
		});
		const tunnelManager = new TunnelManager(server.config.logger);
		const restart = vi.spyOn(server, "restart").mockResolvedValue();

		onTestFinished(() => server.close());

		await server.listen(0);
		await setupDevTunnel(server, ctx, tunnelManager);

		expect(startTunnel).toHaveBeenCalledWith(
			expect.objectContaining({ allowedMail: undefined })
		);

		restart.mockClear();
		ctx.resolvedPluginConfig.tunnel.allowedMail = undefined;
		await setupDevTunnel(server, ctx, tunnelManager);

		expect(startTunnel).toHaveBeenCalledTimes(1);
		expect(restart).not.toHaveBeenCalled();
	});

	it("starts a new tunnel when the origin changes", async ({ expect }) => {
		vi.mocked(startTunnel)
			.mockReturnValueOnce({
				ready: vi.fn().mockResolvedValue({
					mode: "quick",
					publicUrl: new URL("https://foo.trycloudflare.com"),
				}),
				isOpen: vi.fn(() => true),
				extendExpiry: vi.fn(),
				dispose: vi.fn(),
			})
			.mockReturnValueOnce({
				ready: vi.fn().mockResolvedValue({
					mode: "quick",
					publicUrl: new URL("https://bar.trycloudflare.com"),
				}),
				isOpen: vi.fn(() => true),
				extendExpiry: vi.fn(),
				dispose: vi.fn(),
			});

		const server1 = await createServer();
		const ctx = createMockPluginContext({
			type: "workers",
			tunnel: { autoStart: true },
		});
		const tunnelManager = new TunnelManager(server1.config.logger);
		const restart1 = vi.spyOn(server1, "restart").mockResolvedValue();
		onTestFinished(() => server1.close());

		await server1.listen(0);
		await setupDevTunnel(server1, ctx, tunnelManager);

		expect(ctx.getTunnelHostnames()).toEqual(["foo.trycloudflare.com"]);
		expect(restart1).toHaveBeenCalledTimes(1);
		expect(startTunnel).toHaveBeenCalledTimes(1);
		expect(startTunnel).toHaveBeenNthCalledWith(1, {
			origin: new URL(server1.resolvedUrls?.local?.[0] ?? ""),
			token: undefined,
			allowedMail: undefined,
			extendHint: "Press a + enter to extend by 1 hour.",
			logger: expect.objectContaining({
				log: expect.any(Function),
				warn: expect.any(Function),
				debug: expect.any(Function),
			}),
		});

		const server2 = await createServer();
		const restart2 = vi.spyOn(server2, "restart").mockResolvedValue();
		onTestFinished(() => server2.close());

		await server2.listen(0);

		expect(server2.resolvedUrls?.local?.[0]).not.toBe(
			server1.resolvedUrls?.local?.[0]
		);

		await setupDevTunnel(server2, ctx, tunnelManager);

		expect(ctx.getTunnelHostnames()).toEqual(["bar.trycloudflare.com"]);
		expect(restart2).toHaveBeenCalledTimes(1);
		expect(startTunnel).toHaveBeenCalledTimes(2);
		expect(startTunnel).toHaveBeenNthCalledWith(2, {
			origin: new URL(server2.resolvedUrls?.local?.[0] ?? ""),
			token: undefined,
			allowedMail: undefined,
			extendHint: "Press a + enter to extend by 1 hour.",
			logger: expect.objectContaining({
				log: expect.any(Function),
				warn: expect.any(Function),
				debug: expect.any(Function),
			}),
		});
	});

	it("rejects tunnel sharing in middleware mode", async ({ expect }) => {
		const server = { httpServer: null } as unknown as vite.ViteDevServer;

		await expect(resolveDevTunnelOrigin(server)).rejects.toThrow(
			"No HTTP server available for tunnel sharing. Tunnels are not supported in middleware mode."
		);
	});

	it("rejects when disposing the previous tunnel fails", async ({ expect }) => {
		const disposeError = new Error("dispose failed");
		vi.mocked(startTunnel)
			.mockReturnValueOnce({
				ready: vi.fn().mockResolvedValue({
					mode: "quick",
					publicUrl: new URL("https://foo.trycloudflare.com"),
				}),
				isOpen: vi.fn(() => true),
				extendExpiry: vi.fn(),
				dispose: vi.fn(() => {
					throw disposeError;
				}),
			})
			.mockReturnValueOnce({
				ready: vi.fn().mockResolvedValue({
					mode: "quick",
					publicUrl: new URL("https://bar.trycloudflare.com"),
				}),
				isOpen: vi.fn(() => true),
				extendExpiry: vi.fn(),
				dispose: vi.fn().mockResolvedValue(undefined),
			});

		const server = await createServer();
		const tunnelManager = new TunnelManager(server.config.logger);

		onTestFinished(() => server.close());

		await tunnelManager.startTunnel({
			origin: "http://localhost:3000",
			name: undefined,
			allowedMail: undefined,
			mode: "dev",
			allowedHosts: true,
			accountId: undefined,
			complianceRegion: undefined,
			getAuth: () =>
				createAuth(server.config.root, createLogger(server.config.logger)),
		});

		await expect(
			tunnelManager.startTunnel({
				origin: "http://localhost:3001",
				name: undefined,
				allowedMail: undefined,
				mode: "dev",
				allowedHosts: true,
				accountId: undefined,
				complianceRegion: undefined,
				getAuth: () =>
					createAuth(server.config.root, createLogger(server.config.logger)),
			})
		).rejects.toBe(disposeError);

		expect(startTunnel).toHaveBeenCalledTimes(1);
		expect(tunnelManager.publicUrls).toBeUndefined();
	});

	it("rejects server.listen when tunnel startup fails", async ({ expect }) => {
		const tunnelError = new Error("quick tunnel rate limited");
		const disposeError = new Error("failed to dispose tunnel");
		const server = await createServer();
		const ctx = createMockPluginContext({
			type: "workers",
			tunnel: { autoStart: true },
		});

		vi.mocked(startTunnel).mockReturnValue({
			ready: vi.fn().mockRejectedValue(tunnelError),
			isOpen: vi.fn(() => true),
			extendExpiry: vi.fn(),
			dispose: vi.fn(() => {
				throw disposeError;
			}),
		});
		const plugin = tunnelPlugin(ctx);
		const close = vi.spyOn(server, "close");

		onTestFinished(() => server.close());

		// @ts-expect-error The tunnel plugin accepts a server instance directly without relying on `this`
		await plugin.configureServer(server);

		await expect(() => server.listen(0)).rejects.toBe(tunnelError);
		expect(close).toHaveBeenCalledTimes(1);
		expect(server.httpServer?.listening).toBe(false);
	});

	it("fails preview startup when tunnel startup fails", async ({ expect }) => {
		const tunnelError = new Error("quick tunnel rate limited");
		vi.mocked(startTunnel).mockReturnValue({
			ready: vi.fn().mockRejectedValue(tunnelError),
			isOpen: vi.fn(() => true),
			extendExpiry: vi.fn(),
			dispose: vi.fn(),
		});

		const previewServer = await preview({
			preview: {
				allowedHosts: [QUICK_TUNNEL_ALLOWED_HOST],
			},
		});
		const ctx = createMockPluginContext({
			type: "preview",
			tunnel: { autoStart: true },
		});

		onTestFinished(() => previewServer.close());

		const plugin = tunnelPlugin(ctx);

		await expect(
			// @ts-expect-error The tunnel plugin accepts a server instance directly without relying on `this`
			plugin.configurePreviewServer(previewServer)
		).rejects.toBe(tunnelError);
	});

	it("fails preview startup for a quick tunnel when preview.allowedHosts is missing", async ({
		expect,
	}) => {
		const previewServer = await preview();
		const ctx = createMockPluginContext({
			type: "preview",
			tunnel: { autoStart: true },
		});

		onTestFinished(() => previewServer.close());

		const plugin = tunnelPlugin(ctx);

		await expect(
			// @ts-expect-error The tunnel plugin accepts a server instance directly without relying on `this`
			plugin.configurePreviewServer(previewServer)
		).rejects.toThrowErrorMatchingInlineSnapshot(`
			[Error: Quick tunnel hostnames are not allowed by Vite preview host validation.
			Add \`.trycloudflare.com\` to \`preview.allowedHosts\` in your Vite config.
			]
		`);
	});

	it("prints tunnel details with server.printUrls", async ({ expect }) => {
		vi.mocked(startTunnel).mockReturnValue({
			ready: vi.fn().mockResolvedValue({
				mode: "quick",
				publicUrl: new URL("https://example.trycloudflare.com"),
			}),
			isOpen: vi.fn(() => true),
			extendExpiry: vi.fn(),
			dispose: vi.fn().mockResolvedValue(undefined),
		});

		const server = await createServer();
		const ctx = createMockPluginContext({
			type: "workers",
			tunnel: { autoStart: true },
		});
		const info = vi
			.spyOn(server.config.logger, "info")
			.mockReturnValue(undefined);

		const plugin = tunnelPlugin(ctx);
		vi.spyOn(server, "restart").mockResolvedValue();

		onTestFinished(() => server.close());

		// @ts-expect-error The tunnel plugin accepts a server instance directly without relying on `this`
		await plugin.configureServer(server);
		await server.listen(0);

		server.printUrls();

		const infoLog = info.mock.calls
			.map(([message]) => stripVTControlCharacters(message))
			.join("\n");

		expect(infoLog).toContain("Tunnel:  https://example.trycloudflare.com/");
	});

	it("prints preview tunnel warning without dev-only caveats", async ({
		expect,
	}) => {
		const previewServer = await preview({
			preview: {
				allowedHosts: [QUICK_TUNNEL_ALLOWED_HOST],
			},
		});
		const infoMock = vi
			.spyOn(previewServer.config.logger, "info")
			.mockReturnValue(undefined);

		const ctx = createMockPluginContext({
			type: "preview",
			tunnel: { autoStart: true },
		});
		const plugin = tunnelPlugin(ctx);

		onTestFinished(() => previewServer.close());

		// @ts-expect-error The tunnel plugin accepts a server instance directly without relying on `this`
		await plugin.configurePreviewServer(previewServer);

		previewServer.printUrls();

		const infoLog = infoMock.mock.calls
			.map(([message]) => stripVTControlCharacters(message))
			.join("\n");

		expect(infoLog).toContain("Tunnel:  https://example.trycloudflare.com/");
	});

	it("starts a preview tunnel with the resolved preview port", async ({
		expect,
	}) => {
		const previewServer = await preview({
			preview: {
				allowedHosts: [QUICK_TUNNEL_ALLOWED_HOST],
			},
		});
		const tunnelManager = new TunnelManager(
			previewServer.config.logger as vite.Logger
		);
		const ctx = createMockPluginContext({
			type: "preview",
			tunnel: { autoStart: true },
		});

		onTestFinished(() => previewServer.close());

		await setupPreviewTunnel(previewServer, ctx, tunnelManager);

		const startTunnelCall = vi.mocked(startTunnel).mock.calls[0]?.[0];
		expect(startTunnelCall).toMatchObject({
			extendHint: "Press a + enter to extend by 1 hour.",
			logger: expect.objectContaining({
				log: expect.any(Function),
				warn: expect.any(Function),
				debug: expect.any(Function),
			}),
		});
		expect(startTunnelCall?.origin).toBeInstanceOf(URL);
		expect(startTunnelCall?.origin.hostname).toBe("localhost");
		expect(startTunnelCall?.origin.port).toBe(
			String(previewServer.config.preview.port)
		);
		expect(previewServer.config.preview.strictPort).toBe(true);
	});

	it("starts a named preview tunnel and keeps only allowed hosts", async ({
		expect,
	}) => {
		vi.mocked(resolveNamedTunnel).mockResolvedValue({
			hostnames: [
				"dev.example.com",
				"preview.example.com",
				"something-else.com",
			],
			token: "TOKEN",
		});
		vi.mocked(startTunnel).mockReturnValue({
			ready: vi.fn().mockResolvedValue({
				mode: "named",
			}),
			isOpen: vi.fn(() => true),
			extendExpiry: vi.fn(),
			dispose: vi.fn(),
		});

		const previewServer = await preview({
			preview: {
				allowedHosts: [".example.com"],
			},
		});
		const tunnelManager = new TunnelManager(
			previewServer.config.logger as vite.Logger
		);
		const ctx = createMockPluginContext({
			type: "preview",
			tunnel: { autoStart: true, name: "my-tunnel" },
			account_id: "account-id",
		});

		onTestFinished(() => previewServer.close());

		await setupPreviewTunnel(previewServer, ctx, tunnelManager);

		expect(resolveNamedTunnel).toHaveBeenCalledWith(
			"my-tunnel",
			expect.any(URL),
			{
				abortSignal: expect.any(AbortSignal),
				accountId: "account-id",
				apiToken: { apiToken: "test-token" },
				complianceRegion: "public",
				logger: expect.any(Object),
				userAgent: expect.stringMatching(/^vite-plugin\//),
			}
		);
		expect(tunnelManager.publicUrls).toEqual([
			"https://dev.example.com",
			"https://preview.example.com",
		]);
	});

	it.for<{
		name: string;
		variable: string | undefined;
		region: string;
	}>([
		{
			name: "the configured region",
			variable: undefined,
			region: "fedramp_high",
		},
		{
			name: "CLOUDFLARE_COMPLIANCE_REGION over the configured region",
			variable: "public",
			region: "public",
		},
	])(
		"uses $name for a named tunnel",
		async ({ variable, region }, { expect }) => {
			vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", variable);
			onTestFinished(() => {
				vi.unstubAllEnvs();
			});
			vi.mocked(resolveNamedTunnel).mockResolvedValue({
				hostnames: ["preview.example.com"],
				token: "TOKEN",
			});
			vi.mocked(startTunnel).mockReturnValue({
				ready: vi.fn().mockResolvedValue({ mode: "named" }),
				isOpen: vi.fn(() => true),
				extendExpiry: vi.fn(),
				dispose: vi.fn(),
			});
			const previewServer = await preview({
				preview: { allowedHosts: [".example.com"] },
			});
			onTestFinished(() => previewServer.close());
			const tunnelManager = new TunnelManager(
				previewServer.config.logger as vite.Logger
			);
			const ctx = createMockPluginContext({
				type: "preview",
				tunnel: { autoStart: true, name: "my-tunnel" },
				account_id: "account-id",
				complianceRegion: "fedramp-high",
			});

			await setupPreviewTunnel(previewServer, ctx, tunnelManager);

			const auth = vi.mocked(createAuthForProfile).mock.results.at(-1)?.value;
			expect(auth?.requireAuth).toHaveBeenCalledWith({
				account_id: "account-id",
				compliance_region: region,
			});
			expect(resolveNamedTunnel).toHaveBeenCalledWith(
				"my-tunnel",
				expect.any(URL),
				expect.objectContaining({ complianceRegion: region })
			);
		}
	);

	it("throws when no named preview tunnel hosts are allowed", async ({
		expect,
	}) => {
		vi.mocked(resolveNamedTunnel).mockResolvedValue({
			hostnames: ["dev.example.com", "preview.example.com"],
			token: "TOKEN",
		});
		vi.mocked(startTunnel).mockReturnValue({
			ready: vi.fn().mockResolvedValue({
				mode: "named",
			}),
			isOpen: vi.fn(() => true),
			extendExpiry: vi.fn(),
			dispose: vi.fn(),
		});

		const previewServer = await preview();
		const tunnelManager = new TunnelManager(
			previewServer.config.logger as vite.Logger
		);
		const ctx = createMockPluginContext({
			type: "preview",
			tunnel: { autoStart: true, name: "my-tunnel" },
			account_id: "account-id",
		});

		onTestFinished(() => previewServer.close());

		await expect(setupPreviewTunnel(previewServer, ctx, tunnelManager)).rejects
			.toThrowErrorMatchingInlineSnapshot(`
			[Error: The resolved tunnel hostnames are not allowed by Vite preview host validation.

			Add at least one of these hosts to \`preview.allowedHosts\` in your Vite config.
			You can use exact hostnames or a domain suffix:
			  - dev.example.com
			  - preview.example.com
			  - .example.com
			]
		`);
	});

	it("cancels a named tunnel without clearing a replacement", async ({
		expect,
	}) => {
		vi.mocked(resolveNamedTunnel).mockImplementation(
			(_name, _origin, options) =>
				new Promise((_resolve, reject) => {
					const { abortSignal } = options;
					if (abortSignal?.aborted) {
						reject(abortSignal.reason);
						return;
					}
					abortSignal?.addEventListener(
						"abort",
						() => reject(abortSignal.reason),
						{ once: true }
					);
				})
		);

		const server = await createServer();
		const tunnelManager = new TunnelManager(server.config.logger);

		onTestFinished(() => server.close());

		const startPromise = tunnelManager.startTunnel({
			origin: "http://localhost:3000",
			name: "my-tunnel",
			allowedMail: undefined,
			mode: "dev",
			allowedHosts: true,
			accountId: "account-id",
			complianceRegion: undefined,
			getAuth: () =>
				createAuth(server.config.root, createLogger(server.config.logger)),
		});

		expect(tunnelManager.isOpen()).toBe(true);
		tunnelManager.dispose();

		const replacementPromise = tunnelManager.startTunnel({
			origin: "http://localhost:3001",
			name: undefined,
			allowedMail: undefined,
			mode: "dev",
			allowedHosts: true,
			accountId: "account-id",
			complianceRegion: undefined,
			getAuth: () =>
				createAuth(server.config.root, createLogger(server.config.logger)),
		});

		await expect(startPromise).resolves.toBeNull();
		await expect(replacementPromise).resolves.toEqual([
			"https://example.trycloudflare.com/",
		]);
		expect(
			tunnelManager.isStarted("http://localhost:3001", undefined, undefined)
		).toBe(true);
	});

	it("logs tunnel closed only after tunnel startup begins", async ({
		expect,
	}) => {
		const namedTunnelDeferred = createDeferred<{
			hostnames: string[];
			token: string;
		}>();
		vi.mocked(resolveNamedTunnel).mockReturnValue(namedTunnelDeferred.promise);

		const server = await createServer();
		const tunnelManager = new TunnelManager(server.config.logger);
		const info = vi
			.spyOn(server.config.logger, "info")
			.mockReturnValue(undefined);
		const getInfoLogs = () =>
			info.mock.calls
				.map(([message]) => stripVTControlCharacters(message))
				.join("\n");

		onTestFinished(() => server.close());

		tunnelManager.dispose();
		expect(getInfoLogs()).not.toContain("Tunnel closed");

		const startPromise = tunnelManager.startTunnel({
			origin: "http://localhost:3000",
			name: "my-tunnel",
			allowedMail: undefined,
			mode: "dev",
			allowedHosts: true,
			accountId: "account-id",
			complianceRegion: undefined,
			getAuth: () =>
				createAuth(server.config.root, createLogger(server.config.logger)),
		});

		tunnelManager.dispose();

		namedTunnelDeferred.resolve({
			hostnames: ["dev.example.com"],
			token: "TOKEN",
		});

		await expect(startPromise).resolves.toBeNull();
		expect(startTunnel).not.toHaveBeenCalled();
		expect(getInfoLogs()).toContain("Tunnel closed");
	});

	it("does not auto-start when the tunnel is configured but disabled", async ({
		expect,
	}) => {
		const previewServer = await preview();
		const ctx = createMockPluginContext({
			type: "preview",
			tunnel: { autoStart: false, name: "my-tunnel" },
		});

		onTestFinished(() => previewServer.close());

		const plugin = tunnelPlugin(ctx);
		// @ts-expect-error The tunnel plugin accepts a server instance directly without relying on `this`
		await plugin.configurePreviewServer(previewServer);

		expect(startTunnel).not.toHaveBeenCalled();
	});

	it("allows starting a quick tunnel from the shortcut without tunnel config when preview allows the host", async ({
		expect,
	}) => {
		const previewServer = await preview({
			preview: {
				allowedHosts: [QUICK_TUNNEL_ALLOWED_HOST],
			},
		});
		const ctx = createMockPluginContext({ type: "preview" });
		const plugin = tunnelPlugin(ctx);

		onTestFinished(() => previewServer.close());

		// @ts-expect-error The tunnel plugin accepts a server instance directly without relying on `this`
		await plugin.configurePreviewServer(previewServer);

		expect(startTunnel).not.toHaveBeenCalled();

		await toggleTunnel(previewServer, ctx);

		expect(startTunnel).toHaveBeenCalled();
	});
});
