import { describe, it, vi } from "vitest";
import {
	maybeStartOrUpdateRemoteProxySession,
	pickRemoteBindings,
} from "./maybe-start-or-update-session";
import type { RemoteBindingsLogger } from "./logger";
import type {
	RemoteBindingsContext,
	RemoteProxySessionData,
} from "./maybe-start-or-update-session";
import type { startRemoteProxySession } from "./start-remote-proxy-session";
import type { Binding } from "@cloudflare/workers-utils";
import type { RemoteProxyConnectionString } from "miniflare";

function createTestLogger(): RemoteBindingsLogger {
	return {
		loggerLevel: "none",
		debug: vi.fn(),
		log: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		console: vi.fn(),
	};
}

const testAuth = async () => ({
	accountId: "account",
	apiToken: { apiToken: "token" },
});

function createTestSession() {
	return {
		ready: Promise.resolve(),
		dispose: vi.fn(),
		updateBindings: vi.fn(),
		remoteProxyConnectionString: new URL(
			"http://localhost:8787"
		) as RemoteProxyConnectionString,
	};
}

describe("maybeStartOrUpdateRemoteProxySession", () => {
	it.for<Record<string, Binding>>([
		{ AI: { type: "ai" } },
		{ AI: { type: "ai", remote: true } },
		{
			VECTORS: { type: "vectorize", index_name: "search", remote: true },
		},
		{ KV: { type: "kv_namespace", id: "kv", remote: true } },
		{ DB: { type: "hyperdrive", id: "db", remote: true } },
		{
			ORDERS: { type: "k2", stream: "orders" },
			DB: { type: "hyperdrive", id: "db", remote: false },
		},
		{
			ORDERS: { type: "k2", stream: "orders" },
			KV: { type: "kv_namespace", id: "kv", remote: true },
		},
	])(
		"defers the connection for any remote bindings (%j)",
		async (bindings, { expect }) => {
			const startSession = vi
				.fn<typeof startRemoteProxySession>()
				.mockResolvedValue(createTestSession());
			await maybeStartOrUpdateRemoteProxySession(
				{ bindings },
				undefined,
				testAuth,
				{ cliDisplayName: "Wrangler", logger: createTestLogger() },
				startSession
			);
			expect(startSession).toHaveBeenCalledWith(
				pickRemoteBindings(bindings),
				expect.objectContaining({ lazy: true, auth: testAuth })
			);
		}
	);

	it("reuses the lazy session when remote Hyperdrive is added or removed", async ({
		expect,
	}) => {
		const startSession = vi.fn<typeof startRemoteProxySession>(async () =>
			createTestSession()
		);
		const context: RemoteBindingsContext = {
			cliDisplayName: "Wrangler",
			logger: createTestLogger(),
		};
		const bindings = {
			KV: { type: "kv_namespace", id: "kv", remote: true },
		} satisfies Record<string, Binding>;
		const withHyperdrive = {
			...bindings,
			DB: { type: "hyperdrive", id: "db", remote: true },
		} satisfies Record<string, Binding>;
		const first = await maybeStartOrUpdateRemoteProxySession(
			{ bindings },
			undefined,
			testAuth,
			context,
			startSession
		);
		const added = await maybeStartOrUpdateRemoteProxySession(
			{ bindings: withHyperdrive },
			first,
			testAuth,
			context,
			startSession
		);
		const removed = await maybeStartOrUpdateRemoteProxySession(
			{ bindings },
			added,
			testAuth,
			context,
			startSession
		);
		expect(added?.session).toBe(first?.session);
		expect(removed?.session).toBe(first?.session);
		expect(first?.session.dispose).not.toHaveBeenCalled();
		expect(startSession).toHaveBeenCalledOnce();
		expect(first?.session.updateBindings).toHaveBeenNthCalledWith(
			1,
			withHyperdrive
		);
		expect(first?.session.updateBindings).toHaveBeenNthCalledWith(2, bindings);
	});

	it("reuses a session when replacing a remote-only binding with a local-capable remote binding", async ({
		expect,
	}) => {
		const startSession = vi
			.fn<typeof startRemoteProxySession>()
			.mockImplementation(async () => createTestSession());
		const context: RemoteBindingsContext = {
			cliDisplayName: "Wrangler",
			logger: createTestLogger(),
		};
		const first = await maybeStartOrUpdateRemoteProxySession(
			{ bindings: { AI: { type: "ai" } } },
			undefined,
			testAuth,
			context,
			startSession
		);
		const bindings = {
			KV: { type: "kv_namespace" as const, id: "kv", remote: true },
		};
		const next = await maybeStartOrUpdateRemoteProxySession(
			{ bindings },
			first,
			testAuth,
			context,
			startSession
		);
		expect(first?.session.dispose).not.toHaveBeenCalled();
		expect(next?.session).toBe(first?.session);
		expect(first?.session.updateBindings).toHaveBeenCalledExactlyOnceWith(
			bindings
		);
		expect(startSession).toHaveBeenCalledOnce();
	});
	it.for([undefined, true])(
		"selects K2 bindings for remote development with remote=%s",
		(remote, { expect }) => {
			const binding = {
				type: "k2" as const,
				stream: "0123456789abcdef0123456789abcdef",
				...(remote === undefined ? {} : { remote }),
			};
			expect(pickRemoteBindings({ ORDERS: binding })).toEqual({
				ORDERS: binding,
			});
		}
	);

	it("selects Artifacts remotely only when opted in", ({ expect }) => {
		const defaultLocal = {
			type: "artifacts" as const,
			namespace: "default-local",
		};
		const local = {
			type: "artifacts" as const,
			namespace: "local",
			remote: false,
		};
		const remote = {
			type: "artifacts" as const,
			namespace: "remote",
			remote: true,
		};
		expect(
			pickRemoteBindings({
				DEFAULT: defaultLocal,
				LOCAL: local,
				REMOTE: remote,
			})
		).toEqual({ REMOTE: remote });
	});

	it.for([undefined, false, true])(
		"starts a session for native Artifacts only when remote=%s is true",
		async (remote, { expect }) => {
			const logger = createTestLogger();
			const startSession = vi.fn<typeof startRemoteProxySession>(async () =>
				createTestSession()
			);
			const result = await maybeStartOrUpdateRemoteProxySession(
				{
					target: "cf",
					env: {
						REPOS: {
							type: "artifacts",
							namespace: "examples",
							dev: { remote },
						},
					},
				},
				undefined,
				testAuth,
				{ cliDisplayName: "Wrangler", logger },
				startSession
			);
			if (remote === true) {
				expect(startSession).toHaveBeenCalledWith(
					{ REPOS: { type: "artifacts", namespace: "examples", remote } },
					expect.anything()
				);
			} else {
				expect(result).toBeNull();
				expect(startSession).not.toHaveBeenCalled();
			}
			// The dev tools warn about the local default; the session never does.
			expect(logger.warn).not.toHaveBeenCalled();
		}
	);

	it("updates an existing session when all remote bindings are removed", async ({
		expect,
	}) => {
		const dispose = vi.fn();
		const updateBindings = vi.fn();
		const startSession = vi.fn<typeof startRemoteProxySession>();
		const existingSession: RemoteProxySessionData = {
			session: {
				ready: Promise.resolve(),
				dispose,
				updateBindings,
				remoteProxyConnectionString: new URL(
					"http://localhost:8787"
				) as RemoteProxyConnectionString,
			},
			remoteBindings: {
				SERVICE: {
					type: "service",
					service: "worker",
					remote: true,
				},
			},
			auth: testAuth,
		};

		const result = await maybeStartOrUpdateRemoteProxySession(
			{ bindings: {} },
			existingSession,
			testAuth,
			{ cliDisplayName: "Wrangler", logger: createTestLogger() },
			startSession
		);

		expect(result?.session).toBe(existingSession.session);
		expect(updateBindings).toHaveBeenCalledWith({});
		expect(dispose).not.toHaveBeenCalled();
		expect(startSession).not.toHaveBeenCalled();
	});

	it("does not start a session without remote bindings", async ({ expect }) => {
		const startSession = vi.fn<typeof startRemoteProxySession>();

		const result = await maybeStartOrUpdateRemoteProxySession(
			{
				bindings: {
					LOCAL: { type: "kv_namespace", id: "local", remote: false },
					DEFAULT: { type: "kv_namespace", id: "default" },
				},
			},
			undefined,
			testAuth,
			{ cliDisplayName: "Wrangler", logger: createTestLogger() },
			startSession
		);

		expect(result).toBeNull();
		expect(startSession).not.toHaveBeenCalled();
	});

	it("accepts bindings declared in cloudflare.config.ts", async ({
		expect,
	}) => {
		const startSession = vi.fn<typeof startRemoteProxySession>(async () =>
			createTestSession()
		);

		await maybeStartOrUpdateRemoteProxySession(
			{
				target: "cf",
				env: {
					AI: { type: "ai", dev: { remote: true } },
					KV: { type: "kv", id: "local-only" },
				},
			},
			undefined,
			{
				hook: async () => ({
					accountId: "account",
					apiToken: { apiToken: "token" },
				}),
				key: "account",
			},
			{ cliDisplayName: "Wrangler", logger: createTestLogger() },
			startSession
		);

		expect(startSession).toHaveBeenCalledWith(
			{ AI: { type: "ai", remote: true } },
			expect.anything()
		);
	});

	it("starts a session for a cloudflare.config.ts OIDC token binding only when it opts in", async ({
		expect,
	}) => {
		const startSession = vi.fn<typeof startRemoteProxySession>(async () =>
			createTestSession()
		);
		const auth = { hook: testAuth, key: "account" };
		const context: RemoteBindingsContext = {
			cliDisplayName: "cf",
			logger: createTestLogger(),
		};

		// The binding is the only remote one, so it alone has to start the session
		// that signs its tokens.
		await maybeStartOrUpdateRemoteProxySession(
			{
				target: "cf",
				env: {
					AWS_TOKEN: {
						type: "oidc-token",
						audience: "sts.amazonaws.com",
						dev: { remote: true },
					},
				},
			},
			undefined,
			auth,
			context,
			startSession
		);

		expect(startSession).toHaveBeenCalledExactlyOnceWith(
			{
				AWS_TOKEN: {
					type: "oidc_token",
					audience: "sts.amazonaws.com",
					alg: undefined,
					remote: true,
				},
			},
			expect.anything()
		);

		const withoutOptIn = await maybeStartOrUpdateRemoteProxySession(
			{
				target: "cf",
				env: {
					AWS_TOKEN: { type: "oidc-token", audience: "sts.amazonaws.com" },
				},
			},
			undefined,
			auth,
			context,
			startSession
		);

		expect(withoutOptIn).toBeNull();
		expect(startSession).toHaveBeenCalledOnce();
	});

	it("starts a session for a cloudflare.config.ts federated credential binding only when it opts in", async ({
		expect,
	}) => {
		const startSession = vi.fn<typeof startRemoteProxySession>(async () =>
			createTestSession()
		);
		const auth = { hook: testAuth, key: "account" };
		const context: RemoteBindingsContext = {
			cliDisplayName: "cf",
			logger: createTestLogger(),
		};
		const credential = {
			type: "federated-credential",
			provider: "aws",
			roleArn: "arn:aws:iam::123456789012:role/orders-worker",
			region: "eu-west-1",
		} as const;

		await maybeStartOrUpdateRemoteProxySession(
			{
				target: "cf",
				env: { ORDERS_AWS: { ...credential, dev: { remote: true } } },
			},
			undefined,
			auth,
			context,
			startSession
		);

		expect(startSession).toHaveBeenCalledExactlyOnceWith(
			{
				ORDERS_AWS: {
					type: "federated_credential",
					provider: "aws",
					role_arn: "arn:aws:iam::123456789012:role/orders-worker",
					region: "eu-west-1",
					audience: undefined,
					remote: true,
				},
			},
			expect.anything()
		);

		const withoutOptIn = await maybeStartOrUpdateRemoteProxySession(
			{ target: "cf", env: { ORDERS_AWS: credential } },
			undefined,
			auth,
			context,
			startSession
		);

		expect(withoutOptIn).toBeNull();
		expect(startSession).toHaveBeenCalledOnce();
	});

	it.for<{
		name: string;
		variable: string | undefined;
		configured: "public" | "fedramp-high" | undefined;
		region: string;
	}>([
		{
			name: "public without a region",
			variable: undefined,
			configured: undefined,
			region: "public",
		},
		{
			name: "the configured region",
			variable: undefined,
			configured: "fedramp-high",
			region: "fedramp_high",
		},
		{
			name: "CLOUDFLARE_COMPLIANCE_REGION over the configured region",
			variable: "public",
			configured: "fedramp-high",
			region: "public",
		},
	])(
		"uses $name for a cloudflare.config.ts session and its credentials",
		async ({ variable, configured, region }, { expect, onTestFinished }) => {
			onTestFinished(() => {
				vi.unstubAllEnvs();
			});
			vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", variable);
			const startSession = vi.fn<typeof startRemoteProxySession>(async () =>
				createTestSession()
			);
			const hook = vi.fn(testAuth);

			const result = await maybeStartOrUpdateRemoteProxySession(
				{
					target: "cf",
					env: { AI: { type: "ai", dev: { remote: true } } },
					complianceRegion: configured,
				},
				undefined,
				{ hook, key: "account" },
				{ cliDisplayName: "cf", logger: createTestLogger() },
				startSession
			);

			expect(startSession).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ complianceRegion: region })
			);
			expect(result?.complianceRegion).toBe(region);
			// The session resolves its credentials through the hook it's given
			const sessionAuth = startSession.mock.calls[0]?.[1].auth;
			expect(typeof sessionAuth).toBe("function");
			await (sessionAuth as () => Promise<unknown>)();
			expect(hook).toHaveBeenCalledWith({ complianceRegion: region });
		}
	);

	it("passes the configured region of a Wrangler configuration as is", async ({
		expect,
		onTestFinished,
	}) => {
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		// Wrangler's helpers resolve it, reporting an error when they differ
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", "fedramp_high");
		const startSession = vi.fn<typeof startRemoteProxySession>(async () =>
			createTestSession()
		);

		await maybeStartOrUpdateRemoteProxySession(
			{ bindings: { AI: { type: "ai", remote: true } } },
			undefined,
			testAuth,
			{ cliDisplayName: "Wrangler", logger: createTestLogger() },
			startSession
		);

		expect(startSession).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ complianceRegion: undefined, auth: testAuth })
		);
	});

	it("doesn't read CLOUDFLARE_COMPLIANCE_REGION when no session is needed", async ({
		expect,
		onTestFinished,
	}) => {
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", "invalid");

		await expect(
			maybeStartOrUpdateRemoteProxySession(
				{ target: "cf", env: { KV: { type: "kv", id: "local-only" } } },
				undefined,
				{ hook: testAuth, key: "account" },
				{ cliDisplayName: "cf", logger: createTestLogger() },
				vi.fn<typeof startRemoteProxySession>()
			)
		).resolves.toBeNull();
	});

	it("restarts a session when its compliance region changes", async ({
		expect,
		onTestFinished,
	}) => {
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		const startSession = vi.fn<typeof startRemoteProxySession>(async () =>
			createTestSession()
		);
		const workerConfig = {
			target: "cf" as const,
			env: { AI: { type: "ai" as const, dev: { remote: true } } },
			complianceRegion: "fedramp-high" as const,
		};
		const auth = { hook: testAuth, key: "account" };
		const context: RemoteBindingsContext = {
			cliDisplayName: "cf",
			logger: createTestLogger(),
		};

		const first = await maybeStartOrUpdateRemoteProxySession(
			workerConfig,
			undefined,
			auth,
			context,
			startSession
		);
		// The same effective region keeps the session
		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", "fedramp_high");
		const second = await maybeStartOrUpdateRemoteProxySession(
			workerConfig,
			first,
			auth,
			context,
			startSession
		);
		expect(second?.session).toBe(first?.session);

		vi.stubEnv("CLOUDFLARE_COMPLIANCE_REGION", "public");
		const third = await maybeStartOrUpdateRemoteProxySession(
			workerConfig,
			second,
			auth,
			context,
			startSession
		);

		expect(first?.session.dispose).toHaveBeenCalled();
		expect(third?.session).not.toBe(first?.session);
		expect(startSession).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.objectContaining({ complianceRegion: "public" })
		);
	});

	it("restarts a session only when the auth key changes", async ({
		expect,
	}) => {
		const startSession = vi.fn<typeof startRemoteProxySession>(async () =>
			createTestSession()
		);
		const workerConfig = {
			target: "cf" as const,
			env: { AI: { type: "ai" as const, dev: { remote: true } } },
		};
		const context: RemoteBindingsContext = {
			cliDisplayName: "Wrangler",
			logger: createTestLogger(),
		};
		const newHook = () => async () => ({
			accountId: "account",
			apiToken: { apiToken: "token" },
		});

		const first = await maybeStartOrUpdateRemoteProxySession(
			workerConfig,
			undefined,
			{ hook: newHook(), key: "account-a" },
			context,
			startSession
		);
		// A new hook for the same credentials keeps the session
		const second = await maybeStartOrUpdateRemoteProxySession(
			workerConfig,
			first,
			{ hook: newHook(), key: "account-a" },
			context,
			startSession
		);
		expect(second?.session).toBe(first?.session);
		expect(startSession).toHaveBeenCalledTimes(1);

		const third = await maybeStartOrUpdateRemoteProxySession(
			workerConfig,
			second,
			{ hook: newHook(), key: "account-b" },
			context,
			startSession
		);
		expect(first?.session.dispose).toHaveBeenCalled();
		expect(third?.session).not.toBe(first?.session);
		expect(startSession).toHaveBeenCalledTimes(2);
	});

	it("restarts a session for a different hook passed alone", async ({
		expect,
	}) => {
		const startSession = vi.fn<typeof startRemoteProxySession>(async () =>
			createTestSession()
		);
		const workerConfig = {
			bindings: { AI: { type: "ai" as const, remote: true } },
		};
		const context: RemoteBindingsContext = {
			cliDisplayName: "Wrangler",
			logger: createTestLogger(),
		};
		const hook = async () => ({
			accountId: "account",
			apiToken: { apiToken: "token" },
		});

		const first = await maybeStartOrUpdateRemoteProxySession(
			workerConfig,
			undefined,
			hook,
			context,
			startSession
		);
		const second = await maybeStartOrUpdateRemoteProxySession(
			workerConfig,
			first,
			hook,
			context,
			startSession
		);
		expect(second?.session).toBe(first?.session);

		await maybeStartOrUpdateRemoteProxySession(
			workerConfig,
			second,
			async () => hook(),
			context,
			startSession
		);
		expect(first?.session.dispose).toHaveBeenCalled();
		expect(startSession).toHaveBeenCalledTimes(2);
	});

	it("keeps the session live when a key change fails, so a revert reuses it", async ({
		expect,
	}) => {
		const original = createTestSession();
		const startSession = vi
			.fn<typeof startRemoteProxySession>()
			.mockResolvedValueOnce(original)
			.mockRejectedValueOnce(
				new Error("Failed to start the remote proxy session.")
			);
		const workerConfig = {
			bindings: {
				KV: { type: "kv_namespace" as const, id: "kv", remote: true },
			},
		};
		const context: RemoteBindingsContext = {
			cliDisplayName: "Wrangler",
			logger: createTestLogger(),
		};

		const started = await maybeStartOrUpdateRemoteProxySession(
			workerConfig,
			undefined,
			{ hook: testAuth, key: "account-a" },
			context,
			startSession
		);
		expect(started?.session).toBe(original);

		// Callers keep their session data when the call throws
		await expect(
			maybeStartOrUpdateRemoteProxySession(
				workerConfig,
				started,
				{ hook: testAuth, key: "malformed-account" },
				context,
				startSession
			)
		).rejects.toThrow("Failed to start the remote proxy session.");
		expect(original.dispose).not.toHaveBeenCalled();

		const reverted = await maybeStartOrUpdateRemoteProxySession(
			workerConfig,
			started,
			{ hook: testAuth, key: "account-a" },
			context,
			startSession
		);
		expect(reverted?.session).toBe(original);
		expect(original.dispose).not.toHaveBeenCalled();
		expect(original.updateBindings).not.toHaveBeenCalled();
		expect(startSession).toHaveBeenCalledTimes(2);
	});

	it("disposes the replaced session once its replacement is ready", async ({
		expect,
	}) => {
		const steps: string[] = [];
		const previous = createTestSession();
		previous.dispose.mockImplementation(async () => {
			steps.push("dispose previous");
		});
		const startSession = vi.fn<typeof startRemoteProxySession>(async () => {
			steps.push("start replacement");
			return {
				...createTestSession(),
				ready: new Promise<void>((resolve) =>
					setTimeout(() => {
						steps.push("replacement ready");
						resolve();
					})
				),
			};
		});
		const remoteBindings = {
			KV: { type: "kv_namespace" as const, id: "kv", remote: true },
		};

		const result = await maybeStartOrUpdateRemoteProxySession(
			{ bindings: remoteBindings },
			{ session: previous, remoteBindings, authKey: "account-a" },
			{ hook: testAuth, key: "account-b" },
			{ cliDisplayName: "Wrangler", logger: createTestLogger() },
			startSession
		);

		expect(result?.session).not.toBe(previous);
		expect(steps).toEqual([
			"start replacement",
			"replacement ready",
			"dispose previous",
		]);
	});

	it("returns the replacement when the replaced session fails to dispose", async ({
		expect,
	}) => {
		const previous = createTestSession();
		const disposeError = new Error("teardown failed");
		previous.dispose.mockRejectedValue(disposeError);
		const replacement = createTestSession();
		const startSession = vi
			.fn<typeof startRemoteProxySession>()
			.mockResolvedValue(replacement);
		const logger = createTestLogger();
		const remoteBindings = {
			KV: { type: "kv_namespace" as const, id: "kv", remote: true },
		};

		const result = await maybeStartOrUpdateRemoteProxySession(
			{ bindings: remoteBindings },
			{ session: previous, remoteBindings, authKey: "account-a" },
			{ hook: testAuth, key: "account-b" },
			{ cliDisplayName: "Wrangler", logger },
			startSession
		);

		expect(result?.session).toBe(replacement);
		expect(result?.authKey).toBe("account-b");
		expect(logger.debug).toHaveBeenCalledWith(
			expect.stringContaining("Failed to dispose"),
			disposeError
		);
	});
});
