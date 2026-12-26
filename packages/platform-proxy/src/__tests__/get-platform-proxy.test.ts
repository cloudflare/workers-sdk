import { existsSync } from "node:fs";
import path from "node:path";
import { loadAndParseConfig } from "@cloudflare/config";
import { maybeStartOrUpdateRemoteProxySession } from "@cloudflare/remote-bindings";
import {
	mockConsoleMethods,
	runInTempDir,
	seed,
} from "@cloudflare/workers-utils/test-helpers";
import { afterEach, describe, it, vi } from "vitest";
import { getPlatformProxy } from "../index";
import type {
	LoadAndParseConfigResult,
	ParsedCloudflareConfig,
	ParsedWorkerConfig,
} from "@cloudflare/config";

// Vitest intercepts the module hooks `loadConfig` relies on, so the loader is mocked here
vi.mock("@cloudflare/config", () => ({ loadAndParseConfig: vi.fn() }));
// Starting a real session needs Cloudflare credentials
vi.mock("@cloudflare/remote-bindings", () => ({
	maybeStartOrUpdateRemoteProxySession: vi.fn(),
}));

/**
 * Writes a `cloudflare.config.ts` and makes the mocked loader return a Worker with the given
 * bindings.
 *
 * @param env The Worker's bindings
 * @param settings The account settings
 * @returns The Worker configuration
 */
async function seedConfig(
	env: ParsedWorkerConfig["env"],
	settings: Omit<ParsedCloudflareConfig, "worker"> = {}
): Promise<ParsedWorkerConfig> {
	const worker = {
		name: "my-worker",
		compatibilityDate: "2026-10-01",
		env,
	} as ParsedWorkerConfig;
	await seed({ "cloudflare.config.ts": "export default {};" });
	vi.mocked(loadAndParseConfig).mockResolvedValue({
		config: { ...settings, worker },
		dependencies: new Set(),
	} as LoadAndParseConfigResult);
	return worker;
}

type Env = {
	GREETING: string;
	KV: KVNamespace;
};

describe("getPlatformProxy()", () => {
	runInTempDir();
	const std = mockConsoleMethods();
	afterEach(() => {
		vi.mocked(loadAndParseConfig).mockReset();
		vi.mocked(maybeStartOrUpdateRemoteProxySession).mockReset();
	});

	it("emulates the bindings of cloudflare.config.ts in the current directory, in development mode", async ({
		expect,
	}) => {
		await seedConfig({
			GREETING: { type: "text", value: "hello" },
			KV: { type: "kv" },
		});

		const { env, dispose } = await getPlatformProxy<Env>();

		try {
			expect(loadAndParseConfig).toHaveBeenCalledWith(
				path.resolve("cloudflare.config.ts"),
				{ isPreview: false, mode: "development" }
			);
			expect(env.GREETING).toBe("hello");
			await env.KV.put("key", "value");
			expect(await env.KV.get("key")).toBe("value");
		} finally {
			await dispose();
		}
	});

	it("persists binding data to .cloudflare/state/v3, like the Cloudflare Vite plugin", async ({
		expect,
	}) => {
		await seedConfig({ KV: { type: "kv" } });

		const first = await getPlatformProxy<Env>();
		await first.env.KV.put("key", "value");
		await first.dispose();
		const second = await getPlatformProxy<Env>();
		try {
			expect(await second.env.KV.get("key")).toBe("value");
			expect(existsSync(".cloudflare/state/v3")).toBe(true);
		} finally {
			await second.dispose();
		}
	});

	it("doesn't persist binding data when persistState is false", async ({
		expect,
	}) => {
		await seedConfig({ KV: { type: "kv" } });

		const first = await getPlatformProxy<Env>({ persistState: false });
		await first.env.KV.put("key", "value");
		await first.dispose();
		const second = await getPlatformProxy<Env>({ persistState: false });
		try {
			expect(await second.env.KV.get("key")).toBeNull();
			expect(existsSync(".cloudflare")).toBe(false);
		} finally {
			await second.dispose();
		}
	});

	it("leaves out bindings to the Worker's own code, with a warning", async ({
		expect,
	}) => {
		await seedConfig({
			GREETING: { type: "text", value: "hello" },
			COUNTER: {
				type: "durable-object",
				worker: "my-worker",
				exportName: "Counter",
			},
			API: { type: "worker", worker: "my-worker", exportName: "Api" },
		});

		const { env, dispose } = await getPlatformProxy();

		try {
			expect(Object.keys(env)).toEqual(["GREETING"]);
			expect(std.warn).toMatchInlineSnapshot(`
				"The platform proxy leaves out the \`COUNTER\` binding: it refers to this Worker's own code, which the platform proxy doesn't run.
				The platform proxy leaves out the \`API\` binding: it refers to this Worker's own code, which the platform proxy doesn't run."
			`);
		} finally {
			await dispose();
		}
	});

	it("answers every request to the assets binding with a 404", async ({
		expect,
	}) => {
		await seedConfig({ ASSETS: { type: "assets" } });

		const { env, dispose } = await getPlatformProxy<{ ASSETS: Fetcher }>();

		try {
			const response = await env.ASSETS.fetch("https://example.com/");
			expect(response.status).toBe(404);
		} finally {
			await dispose();
		}
	});

	it("reads secrets from .dev.vars, like the Cloudflare Vite plugin", async ({
		expect,
	}) => {
		await seedConfig({
			SECRET: { type: "secret" },
			MISSING: { type: "secret" },
		});
		await seed({ ".dev.vars": "SECRET=from-dev-vars" });

		const { env, dispose } = await getPlatformProxy<{ SECRET: string }>();

		try {
			expect(env).toEqual({ SECRET: "from-dev-vars" });
			expect(std.warn).toMatchInlineSnapshot(
				`"Missing required secrets for Worker "my-worker": MISSING. Add them to one of \`.dev.vars.development\`, \`.dev.vars\`, \`.env.development.local\`, \`.env.development\`, \`.env.local\`, or \`.env\`. Alternatively, set them as environment variables."`
			);
		} finally {
			await dispose();
		}
	});

	it("connects remote bindings through a remote session, unless remoteBindings is false", async ({
		expect,
	}) => {
		const session = { dispose: vi.fn() };
		vi.mocked(maybeStartOrUpdateRemoteProxySession).mockResolvedValue({
			session,
		} as unknown as Awaited<
			ReturnType<typeof maybeStartOrUpdateRemoteProxySession>
		>);
		const worker = await seedConfig(
			{ REMOTE_KV: { type: "kv", id: "abc", dev: { remote: true } } },
			{ complianceRegion: "fedramp-high" }
		);

		const remote = await getPlatformProxy();
		expect(maybeStartOrUpdateRemoteProxySession).toHaveBeenCalledWith(
			{
				name: "my-worker",
				target: "cf",
				env: worker.env,
				complianceRegion: "fedramp-high",
			},
			null,
			expect.objectContaining({ hook: expect.any(Function) }),
			expect.objectContaining({ cliDisplayName: "cf" })
		);
		await remote.dispose();
		expect(session.dispose).toHaveBeenCalled();

		vi.mocked(maybeStartOrUpdateRemoteProxySession).mockClear();
		const local = await getPlatformProxy({ remoteBindings: false });
		await local.dispose();
		expect(maybeStartOrUpdateRemoteProxySession).not.toHaveBeenCalled();
	});

	it("provides stand-ins for cf, ctx and caches", async ({ expect }) => {
		await seedConfig({});

		const { cf, ctx, caches, dispose } = await getPlatformProxy();

		try {
			expect(Object.isFrozen(cf)).toBe(true);
			expect(() => ctx.waitUntil(Promise.resolve())).not.toThrow();
			expect(await caches.default.match("https://example.com")).toBe(undefined);
		} finally {
			await dispose();
		}
	});

	it("requires cloudflare.config.ts to define a Worker", async ({ expect }) => {
		await seed({ "cloudflare.config.ts": "export default {};" });
		vi.mocked(loadAndParseConfig).mockResolvedValue({
			config: {},
			dependencies: new Set(),
		} as LoadAndParseConfigResult);

		await expect(getPlatformProxy()).rejects.toThrow(
			"`cloudflare.config.ts` must define a Worker using the `worker` property."
		);
	});

	it("throws when there is no cloudflare.config.ts", async ({ expect }) => {
		await expect(getPlatformProxy()).rejects.toThrow(
			"Could not find `cloudflare.config.ts`"
		);
		expect(loadAndParseConfig).not.toHaveBeenCalled();
	});
});
