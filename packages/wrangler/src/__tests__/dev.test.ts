import * as fs from "node:fs";
import {
	COMPLIANCE_REGION_CONFIG_UNKNOWN,
	DEFAULT_COMPAT_DATE,
	FatalError,
} from "@cloudflare/workers-utils";
import {
	runInTempDir,
	writeWranglerConfig,
} from "@cloudflare/workers-utils/test-helpers";
import ci from "ci-info";
import getPort from "get-port";
import { http, HttpResponse } from "msw";
import dedent from "ts-dedent";
import { afterEach, assert, beforeEach, describe, it, vi } from "vitest";
import { ConfigController } from "../api/startDevWorker/ConfigController";
import { unwrapHook } from "../api/startDevWorker/utils";
import { getWorkerAccountAndContext } from "../dev/remote";
import { logger } from "../logger";
import { sniffUserAgent } from "../package-manager";
import { DEFAULT_WORKERS_TYPES_FILE_PATH } from "../type-generation/helpers";
import * as generateRuntime from "../type-generation/runtime";
import { detectAgent } from "../utils/detect-agent";
import { mockAccountId, mockApiToken } from "./helpers/mock-account-id";
import { mockConsoleMethods } from "./helpers/mock-console";
import { useMockIsTTY } from "./helpers/mock-istty";
import {
	msw,
	mswSuccessOauthHandlers,
	mswSuccessUserHandlers,
	mswZoneHandlers,
} from "./helpers/msw";
import { runWrangler } from "./helpers/run-wrangler";
import type {
	Binding,
	StartDevWorkerInput,
	StartDevWorkerOptions,
	Trigger,
} from "../api";
import type { StartDevOptions } from "../dev";
import type { RawConfig } from "@cloudflare/workers-utils/config";
import type { ExpectStatic } from "vitest";
import type { Mock, MockInstance } from "vitest";

const startDevMock = vi.hoisted(() => ({
	calls: [] as StartDevOptions[],
}));

vi.mock("../api/startDevWorker/ConfigController", (importOriginal) =>
	importOriginal()
);
vi.mock("node:child_process");
vi.mock("../dev/hotkeys");
vi.mock("../dev/start-dev", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../dev/start-dev")>();
	return {
		...actual,
		startDev: vi.fn((args: StartDevOptions) => {
			startDevMock.calls.push(args);
			return actual.startDev(args);
		}),
	};
});

// Don't memoize in tests. If we did, it would memoize across test runs, which causes problems
vi.mock("../utils/memoizeGetPort", () => {
	return {
		memoizeGetPort: (port: number, host: string) => async () => {
			return await getPort({ port: port, host: host });
		},
	};
});

async function expectedHostAndZone(
	expect: ExpectStatic,
	config: StartDevWorkerOptions & { input: StartDevWorkerInput },
	host: string,
	zone: string
): Promise<unknown> {
	expect(config).toMatchObject({
		dev: { origin: { hostname: host } },
	});

	const ctx = await getWorkerAccountAndContext({
		accountId: "",
		complianceConfig: COMPLIANCE_REGION_CONFIG_UNKNOWN,
		host: config.input.dev?.origin?.hostname,
		routes: config.triggers
			?.filter(
				(trigger): trigger is Extract<Trigger, { type: "route" }> =>
					trigger.type === "route"
			)
			.map((trigger) => {
				const { type: _, ...route } = trigger;
				if (
					"custom_domain" in route ||
					"zone_id" in route ||
					"zone_name" in route
				) {
					return route;
				} else {
					return route.pattern;
				}
			}),
		env: undefined,
		sendMetrics: undefined,
		configPath: config.config,
	});

	expect(ctx).toMatchObject({
		workerContext: {
			host,
			zone,
			routes: config.triggers
				?.filter(
					(trigger): trigger is Extract<Trigger, { type: "route" }> =>
						trigger.type === "route"
				)
				.map((trigger) => {
					const { type: _, ...route } = trigger;
					if (
						"custom_domain" in route ||
						"zone_id" in route ||
						"zone_name" in route
					) {
						return route;
					} else {
						return route.pattern;
					}
				}),
		},
	});

	return config;
}

describe("wrangler dev", { concurrent: false }, () => {
	let spy: MockInstance;
	let setSpy: MockInstance;
	const { setIsTTY } = useMockIsTTY();

	beforeEach(() => {
		setIsTTY(true);
		startDevMock.calls = [];
		setSpy = vi.spyOn(ConfigController.prototype, "set");
		spy = vi
			.spyOn(ConfigController.prototype, "emitConfigUpdateEvent")
			.mockImplementation(() => {
				// In unit tests of `wrangler dev` we only care about the first config parse event, so exit early
				throw new FatalError("Bailing early in tests", {
					telemetryMessage: false,
				});
			});
		msw.use(
			...mswZoneHandlers,
			...mswSuccessOauthHandlers,
			...mswSuccessUserHandlers
		);
	});

	runInTempDir();
	mockAccountId();
	mockApiToken();
	const std = mockConsoleMethods();
	afterEach(() => {
		msw.resetHandlers();
	});

	async function runWranglerUntilConfig(
		cmd?: string,
		env?: Record<string, string | undefined>
	): Promise<StartDevWorkerOptions & { input: StartDevWorkerInput }> {
		try {
			await runWrangler(cmd, env);
		} catch (e) {
			console.error(e);
		}
		if (spy.mock.calls.length === 0) {
			throw new Error(
				"Config was never reached:\n" + JSON.stringify(std, null, 2)
			);
		}
		return { ...spy.mock.calls[0][0], input: setSpy.mock.calls[0][0] };
	}

	function getLatestStartDevArgs(): StartDevOptions {
		const args = startDevMock.calls.at(-1);
		assert(args);
		return args;
	}

	describe("Local Explorer agent hint", () => {
		beforeEach(() => {
			vi.stubEnv("TURBO_HASH", "");
			vi.stubEnv("TURBO_IS_TUI", "");
			writeWranglerConfig({
				name: "test-worker",
				main: "index.js",
				compatibility_date: "2024-01-01",
			});
			fs.writeFileSync("index.js", `export default {};`);
			vi.mocked(detectAgent).mockReturnValue({ isAgent: false, id: null });
		});

		it("asks startDev to print the hint for headless agent sessions", async ({
			expect,
		}) => {
			setIsTTY(false);
			vi.mocked(detectAgent).mockReturnValue({
				isAgent: true,
				id: "test-agent",
			});

			await runWranglerUntilConfig("dev");

			expect(getLatestStartDevArgs().showLocalExplorerAgentHint).toBe(true);
		});

		it("does not ask startDev to print the hint for interactive agent sessions", async ({
			expect,
		}) => {
			setIsTTY(true);
			vi.mocked(detectAgent).mockReturnValue({
				isAgent: true,
				id: "test-agent",
			});

			await runWranglerUntilConfig("dev");

			expect(getLatestStartDevArgs().showLocalExplorerAgentHint).toBe(false);
		});

		it("does not ask startDev to print the hint for non-agent sessions", async ({
			expect,
		}) => {
			setIsTTY(false);

			await runWranglerUntilConfig("dev");

			expect(getLatestStartDevArgs().showLocalExplorerAgentHint).toBe(false);
		});
	});

	describe("open", () => {
		beforeEach(() => {
			writeWranglerConfig({
				name: "test-worker",
				main: "index.js",
				compatibility_date: "2024-01-01",
			});
			fs.writeFileSync("index.js", `export default {};`);
		});

		it("defaults open to false", async ({ expect }) => {
			await runWranglerUntilConfig("dev");

			expect(getLatestStartDevArgs().open).toBe(false);
		});

		it("sets open to true when --open is passed", async ({ expect }) => {
			await runWranglerUntilConfig("dev --open");

			expect(getLatestStartDevArgs().open).toBe(true);
		});

		it.for(["dev --no-open", "dev --open=false"])(
			"sets open to false when %s is passed",
			async (cmd, { expect }) => {
				await runWranglerUntilConfig(cmd);

				expect(getLatestStartDevArgs().open).toBe(false);
			}
		);
	});

	describe("config file support", () => {
		it("should support wrangler.toml", async ({ expect }) => {
			writeWranglerConfig({
				name: "test-worker-toml",
				main: "index.js",
				compatibility_date: "2024-01-01",
			});
			fs.writeFileSync("index.js", `export default {};`);

			const options = await runWranglerUntilConfig("dev");
			expect(options.name).toMatchInlineSnapshot(`"test-worker-toml"`);
		});

		it("should support wrangler.json", async ({ expect }) => {
			writeWranglerConfig(
				{
					name: "test-worker-json",
					main: "index.js",
					compatibility_date: "2024-01-01",
				},
				"wrangler.json"
			);
			fs.writeFileSync("index.js", `export default {};`);

			const options = await runWranglerUntilConfig("dev");
			expect(options.name).toMatchInlineSnapshot(`"test-worker-json"`);
		});

		it("should support wrangler.jsonc", async ({ expect }) => {
			writeWranglerConfig(
				{
					name: "test-worker-jsonc",
					main: "index.js",
					compatibility_date: "2024-01-01",
				},
				"wrangler.jsonc"
			);
			fs.writeFileSync("index.js", `export default {};`);

			const options = await runWranglerUntilConfig("dev");
			expect(options.name).toMatchInlineSnapshot(`"test-worker-jsonc"`);
		});
	});

	describe("authorization without env var", () => {
		mockApiToken({ apiToken: null });
		beforeEach(() => {
			vi.mocked(ci).isCI = true;
		});

		it("should kick you to the login flow when running wrangler dev in remote mode without authorization", async ({
			expect,
		}) => {
			fs.writeFileSync("index.js", `export default {};`);
			await expect(
				runWrangler("dev --remote index.js")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`
				[Error: Could not start remote dev session. No credentials found, and the environment is non-interactive so browser login cannot be started.
				Either:
				 - Set a CLOUDFLARE_API_TOKEN environment variable
				 - Run \`wrangler login\` in an interactive terminal first
				 - Or use \`wrangler dev --local\` to develop locally (remote resources like KV, D1, etc. will use local simulators instead).

				You can run \`wrangler whoami\` to check your current authentication status.]
			`
			);
		});
	});
	describe("authorization with env var", () => {
		it("should use config.account_id over env var", async ({ expect }) => {
			writeWranglerConfig({
				name: "test-worker-toml",
				main: "index.js",
				compatibility_date: "2024-01-01",
				account_id: "12345",
			});
			fs.writeFileSync("index.js", `export default {};`);

			const options = await runWranglerUntilConfig("dev");

			await expect(unwrapHook(options.dev.auth)).resolves.toMatchObject({
				accountId: "12345",
			});
		});

		it("should use env var when config.account_id is not set", async ({
			expect,
		}) => {
			writeWranglerConfig({
				name: "test-worker-toml",
				main: "index.js",
				compatibility_date: "2024-01-01",
			});
			fs.writeFileSync("index.js", `export default {};`);

			const options = await runWranglerUntilConfig("dev");

			await expect(unwrapHook(options.dev.auth)).resolves.toMatchObject({
				accountId: "some-account-id",
			});
		});
	});

	describe("compatibility-date", () => {
		it("should not warn if there is no wrangler.toml and no compatibility-date specified", async ({
			expect,
		}) => {
			fs.writeFileSync("index.js", `export default {};`);
			await runWranglerUntilConfig("dev index.js");
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should warn if there is a wrangler.toml but no compatibility-date", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				compatibility_date: undefined,
			});
			fs.writeFileSync("index.js", `export default {};`);
			await runWranglerUntilConfig("dev");

			expect(std.warn.replaceAll(DEFAULT_COMPAT_DATE, "<default-date>"))
				.toMatchInlineSnapshot(`
					"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mNo compatibility_date was specified. Using the default compatibility date: <default-date>.[0m

					  ❯❯ Add one to your wrangler.toml file: compatibility_date = "<default-date>", or
					  ❯❯ Pass it in your terminal: wrangler dev [<SCRIPT>] --compatibility-date=<default-date>

					  See [4mhttps://developers.cloudflare.com/workers/platform/compatibility-dates/[0m for more information.

					"
				`);
		});

		it("should not warn if there is a wrangler.toml but compatibility-date is specified at the command line", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				compatibility_date: undefined,
			});
			fs.writeFileSync("index.js", `export default {};`);
			await runWranglerUntilConfig("dev --compatibility-date=2020-01-01");
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});
	});

	describe("entry-points", () => {
		it("should error if there is no entry-point specified", async ({
			expect,
		}) => {
			vi.mocked(sniffUserAgent).mockReturnValue("npm");
			writeWranglerConfig();

			await expect(
				runWrangler("dev")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`
				[Error: Missing entry-point to Worker script or to assets directory

				If there is code to deploy, you can either:
				- Specify an entry-point to your Worker script via the command line (ex: \`npx wrangler dev src/index.ts\`)
				- Or add the following to your "wrangler.toml" file:

				\`\`\`
				main = "src/index.ts"

				\`\`\`


				If are uploading a directory of assets, you can either:
				- Specify the path to the directory of assets via the command line: (ex: \`npx wrangler dev --assets=./dist\`)
				- Or add the following to your "wrangler.toml" file:

				\`\`\`
				[assets]
				directory = "./dist"

				\`\`\`
				]
			`
			);

			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				"
			`);
			expect(std.err).toMatchInlineSnapshot(`
				"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mMissing entry-point to Worker script or to assets directory[0m


				  If there is code to deploy, you can either:
				  - Specify an entry-point to your Worker script via the command line (ex: \`npx wrangler dev
				  src/index.ts\`)
				  - Or add the following to your "wrangler.toml" file:

				  \`\`\`
				  main = "src/index.ts"

				  \`\`\`


				  If are uploading a directory of assets, you can either:
				  - Specify the path to the directory of assets via the command line: (ex: \`npx wrangler dev
				  --assets=./dist\`)
				  - Or add the following to your "wrangler.toml" file:

				  \`\`\`
				  [assets]
				  directory = "./dist"

				  \`\`\`


				"
			`);
		});

		it("should use `main` from the top-level environment", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.entrypoint).toMatch(/index\.js$/);
		});

		it("should use `main` from a named environment", async ({ expect }) => {
			writeWranglerConfig({
				env: {
					ENV1: {
						main: "index.js",
					},
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --env=ENV1");
			expect(config.entrypoint).toMatch(/index\.js$/);
		});

		it("should use `main` from a named environment, rather than the top-level", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "other.js",
				env: {
					ENV1: {
						main: "index.js",
					},
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --env=ENV1");
			expect(config.entrypoint).toMatch(/index\.js$/);
		});
	});

	describe("routes", () => {
		it("should pass routes to emitConfigUpdate", async ({ expect }) => {
			fs.writeFileSync("index.js", `export default {};`);

			// config.routes
			mockGetZones(expect, "5.some-host.com", [{ id: "some-zone-id-5" }]);
			writeWranglerConfig({
				main: "index.js",
				routes: ["http://5.some-host.com/some/path/*"],
			});
			const config = await runWranglerUntilConfig("dev --remote");

			const devConfig = await expectedHostAndZone(
				expect,
				config,
				"5.some-host.com",
				"some-zone-id-5"
			);

			expect(devConfig).toMatchObject({
				triggers: [
					{
						pattern: "http://5.some-host.com/some/path/*",
					},
				],
			});
		});

		it("should error if custom domains with paths are passed in but allow paths on normal routes", async ({
			expect,
		}) => {
			fs.writeFileSync("index.js", `export default {};`);
			writeWranglerConfig({
				main: "index.js",
				routes: [
					"simple.co.uk/path",
					"simple.co.uk/*",
					"simple.co.uk",
					{ pattern: "route.co.uk/path", zone_id: "asdfadsf" },
					{ pattern: "route.co.uk/*", zone_id: "asdfadsf" },
					{ pattern: "route.co.uk", zone_id: "asdfadsf" },
					{ pattern: "custom.co.uk/path", custom_domain: true },
					{ pattern: "custom.co.uk/*", custom_domain: true },
					{ pattern: "custom.co.uk", custom_domain: true },
				],
			});
			await expect(runWrangler(`dev`)).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: Invalid Routes:
				custom.co.uk/path:
				Paths are not allowed in Custom Domains

				custom.co.uk/*:
				Wildcard operators (*) are not allowed in Custom Domains
				Paths are not allowed in Custom Domains]
			`);
		});

		it("should warn on mounted paths in dev", async ({ expect }) => {
			writeWranglerConfig({
				routes: [
					"simple.co.uk/path/*",
					"simple.co.uk/*",
					"*/*",
					"*/blog/*",
					{ pattern: "example.com/blog/*", zone_id: "asdfadsf" },
					{ pattern: "example.com/*", zone_id: "asdfadsf" },
					{ pattern: "example.com/abc/def/*", zone_id: "asdfadsf" },
				],
			});

			fs.mkdirSync("assets");

			await runWranglerUntilConfig("dev --assets assets");

			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mWarning: The following routes will attempt to serve Assets on a configured path:[0m

				    • simple.co.uk/path/* (Will match assets: assets/path/*)
				    • */blog/* (Will match assets: assets/blog/*)
				    • example.com/blog/* (Will match assets: assets/blog/*)
				    • example.com/abc/def/* (Will match assets: assets/abc/def/*)

				"
			`);
		});
	});

	describe("host", () => {
		it("should resolve a host to its zone", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			mockGetZones(expect, "some-host.com", [{ id: "some-zone-id" }]);
			const config = await runWranglerUntilConfig(
				"dev --remote --host some-host.com"
			);

			await expectedHostAndZone(
				expect,
				config,
				"some-host.com",
				"some-zone-id"
			);
		});

		it("should read wrangler.toml's dev.host", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					host: "some-host.com",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			mockGetZones(expect, "some-host.com", [{ id: "some-zone-id" }]);
			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.origin?.hostname).toEqual("some-host.com");
		});

		it("should read --route", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			mockGetZones(expect, "some-host.com", [{ id: "some-zone-id" }]);
			const config = await runWranglerUntilConfig(
				"dev --route http://some-host.com/some/path/*"
			);
			await expectedHostAndZone(
				expect,
				config,
				"some-host.com",
				"some-zone-id"
			);
		});

		it("should read wrangler.toml's routes", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				routes: [
					"http://some-host.com/some/path/*",
					"http://some-other-host.com/path/*",
				],
			});
			fs.writeFileSync("index.js", `export default {};`);
			mockGetZones(expect, "some-host.com", [{ id: "some-zone-id" }]);
			const config = await runWranglerUntilConfig("dev");
			await expectedHostAndZone(
				expect,
				config,
				"some-host.com",
				"some-zone-id"
			);
		});

		it("should read wrangler.toml's environment specific routes", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				routes: [
					"http://a-host.com/some/path/*",
					"http://another-host.com/path/*",
				],
				env: {
					staging: {
						routes: [
							"http://some-host.com/some/path/*",
							"http://some-other-host.com/path/*",
						],
					},
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			mockGetZones(expect, "some-host.com", [{ id: "some-zone-id" }]);
			const config = await runWranglerUntilConfig("dev --env staging");
			await expectedHostAndZone(
				expect,
				config,
				"some-host.com",
				"some-zone-id"
			);
		});

		it("should strip leading `*` from given host when deducing a zone id", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				route: "*some-host.com/some/path/*",
			});
			fs.writeFileSync("index.js", `export default {};`);
			mockGetZones(expect, "some-host.com", [{ id: "some-zone-id" }]);
			const config = await runWranglerUntilConfig("dev");
			await expectedHostAndZone(
				expect,
				config,
				"some-host.com",
				"some-zone-id"
			);
		});

		it("should strip leading `*.` from given host when deducing a zone id", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				route: "*.some-host.com/some/path/*",
			});
			fs.writeFileSync("index.js", `export default {};`);
			mockGetZones(expect, "some-host.com", [{ id: "some-zone-id" }]);
			const config = await runWranglerUntilConfig("dev");
			await expectedHostAndZone(
				expect,
				config,
				"some-host.com",
				"some-zone-id"
			);
		});

		it("should, when provided, use a configured zone_id", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				routes: [
					{ pattern: "https://some-domain.com/*", zone_id: "some-zone-id" },
				],
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --remote");

			await expectedHostAndZone(
				expect,
				config,
				"some-domain.com",
				"some-zone-id"
			);
		});

		it("should, when provided, use a zone_name to get a zone_id", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				routes: [
					{
						pattern: "https://some-zone.com/*",
						zone_name: "some-zone.com",
					},
				],
			});
			fs.writeFileSync("index.js", `export default {};`);
			mockGetZones(expect, "some-zone.com", [{ id: "a-zone-id" }]);
			const config = await runWranglerUntilConfig("dev --remote");

			await expectedHostAndZone(expect, config, "some-zone.com", "a-zone-id");
		});

		it("should find the host from the given pattern, not zone_name", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				routes: [
					{
						pattern: "https://subdomain.exists.com/*",
						zone_name: "does-not-exist.com",
					},
				],
			});
			await fs.promises.writeFile("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");

			expect(config.dev.origin?.hostname).toBe("subdomain.exists.com");
		});

		it("should fail for non-existing zones, when falling back from */*", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				routes: [
					{
						pattern: "*/*",
						zone_name: "does-not-exist.com",
					},
				],
			});
			await fs.promises.writeFile("index.js", `export default {};`);
			await expect(runWrangler("dev --remote")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: Could not find zone for \`does-not-exist.com\`. Make sure the domain is set up to be proxied by Cloudflare.
				For more details, refer to https://developers.cloudflare.com/workers/configuration/routing/routes/#set-up-a-route]
			`);
		});

		it("should fallback to zone_name when given the pattern */*", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				routes: [
					{
						pattern: "*/*",
						zone_name: "exists.com",
					},
				],
			});
			await fs.promises.writeFile("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");

			expect(config.triggers).toMatchObject([
				{
					zone_name: "exists.com",
				},
			]);
		});
		it("fails when given the pattern */* and no zone_name", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				routes: [
					{
						pattern: "*/*",
						zone_id: "exists-com",
					},
				],
			});
			await fs.promises.writeFile("index.js", `export default {};`);

			await expect(runWrangler("dev")).rejects.toMatchInlineSnapshot(`
				[Error: Cannot infer host from first route: {"pattern":"*/*","zone_id":"exists-com"}.
				You can explicitly set the \`dev.host\` configuration in your wrangler.toml file, for example:

					\`\`\`
					[dev]
				host = "example.com"

					\`\`\`
				]
			`);
		});

		it("given a long host, it should use the longest subdomain that resolves to a zone", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);

			msw.use(
				http.get("*/zones", ({ request }) => {
					const url = new URL(request.url);
					let zone: [] | [{ id: "some-zone-id" }] = [];
					if (url.searchParams.get("name") === "111.222.333.some-host.com") {
						zone = [];
					} else if (url.searchParams.get("name") === "222.333.some-host.com") {
						zone = [];
					} else if (url.searchParams.get("name") === "333.some-host.com") {
						zone = [{ id: "some-zone-id" }];
					}

					return HttpResponse.json(
						{
							success: true,
							errors: [],
							messages: [],
							result: zone,
						},
						{ status: 200 }
					);
				})
			);

			const config = await runWranglerUntilConfig(
				"dev --remote --host 111.222.333.some-host.com"
			);

			await expectedHostAndZone(
				expect,
				config,
				"111.222.333.some-host.com",
				"some-zone-id"
			);
		});

		describe("should, in order, use args.host/config.dev.host/args.routes/(config.route|config.routes)", () => {
			it("config.routes", async ({ expect }) => {
				fs.writeFileSync("index.js", `export default {};`);

				mockGetZones(expect, "5.some-host.com", [{ id: "some-zone-id-5" }]);
				writeWranglerConfig({
					main: "index.js",
					routes: ["http://5.some-host.com/some/path/*"],
				});
				const config = await runWranglerUntilConfig("dev --remote");

				await expectedHostAndZone(
					expect,
					config,
					"5.some-host.com",
					"some-zone-id-5"
				);
			});
			it("config.route", async ({ expect }) => {
				fs.writeFileSync("index.js", `export default {};`);

				mockGetZones(expect, "4.some-host.com", [{ id: "some-zone-id-4" }]);
				writeWranglerConfig({
					main: "index.js",
					route: "https://4.some-host.com/some/path/*",
				});
				const config2 = await runWranglerUntilConfig("dev --remote");

				await expectedHostAndZone(
					expect,
					config2,
					"4.some-host.com",
					"some-zone-id-4"
				);
			});
			it("--routes", async ({ expect }) => {
				fs.writeFileSync("index.js", `export default {};`);

				mockGetZones(expect, "3.some-host.com", [{ id: "some-zone-id-3" }]);
				writeWranglerConfig({
					main: "index.js",
					route: "https://4.some-host.com/some/path/*",
				});
				const config3 = await runWranglerUntilConfig(
					"dev --remote --routes http://3.some-host.com/some/path/*"
				);

				await expectedHostAndZone(
					expect,
					config3,
					"3.some-host.com",
					"some-zone-id-3"
				);
			});
			it("config.dev.host", async ({ expect }) => {
				fs.writeFileSync("index.js", `export default {};`);

				mockGetZones(expect, "2.some-host.com", [{ id: "some-zone-id-2" }]);
				writeWranglerConfig({
					main: "index.js",
					dev: {
						host: `2.some-host.com`,
					},
					route: "4.some-host.com/some/path/*",
				});
				const config4 = await runWranglerUntilConfig(
					"dev --remote --routes http://3.some-host.com/some/path/*"
				);
				expect(config4.dev.origin?.hostname).toBe("2.some-host.com");
			});
			it("host", async ({ expect }) => {
				fs.writeFileSync("index.js", `export default {};`);

				mockGetZones(expect, "1.some-host.com", [{ id: "some-zone-id-1" }]);
				writeWranglerConfig({
					main: "index.js",
					dev: {
						host: `2.some-host.com`,
					},
					route: "4.some-host.com/some/path/*",
				});
				const config5 = await runWranglerUntilConfig(
					"dev --remote --routes http://3.some-host.com/some/path/* --host 1.some-host.com"
				);
				await expectedHostAndZone(
					expect,
					config5,
					"1.some-host.com",
					"some-zone-id-1"
				);
			});
		});
		it("should error if a host can't resolve to a zone", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			mockGetZones(expect, "some-host.com", []);
			await expect(runWrangler("dev --remote --host some-host.com")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: Could not find zone for \`some-host.com\`. Make sure the domain is set up to be proxied by Cloudflare.
				For more details, refer to https://developers.cloudflare.com/workers/configuration/routing/routes/#set-up-a-route]
			`);
		});

		it("should not try to resolve a zone when starting in local mode", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --host some-host.com");
			// This is testing the _lack_ of the error in the test above: https://github.com/cloudflare/workers-sdk/tree/main/packages/wrangler/src/__tests__/dev.test.tsx#L725-L726
			expect(config.dev.origin?.hostname).toBe("some-host.com");
		});
	});

	describe("local upstream", () => {
		it("should use dev.host from toml by default", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					host: `2.some-host.com`,
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.origin?.hostname).toEqual("2.some-host.com");
		});

		it("should use route from toml by default", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				route: "https://4.some-host.com/some/path/*",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.origin?.hostname).toEqual("4.some-host.com");
		});

		it("should respect the option when provided", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				route: `2.some-host.com`,
			});
			fs.writeFileSync("index.js", `export default {};`);

			const config = await runWranglerUntilConfig(
				"dev --local-upstream some-host.com"
			);
			expect(config.dev.origin?.hostname).toEqual("some-host.com");
		});

		it("should not infer the origin from routes with --infer-origin-from-routes=false", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				route: "https://4.some-host.com/some/path/*",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig(
				"dev --infer-origin-from-routes=false"
			);
			expect(config.dev.origin?.hostname).toBeUndefined();
		});

		it("should still respect an explicit host with --infer-origin-from-routes=false", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				route: "https://4.some-host.com/some/path/*",
				dev: {
					host: "2.some-host.com",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig(
				"dev --infer-origin-from-routes=false"
			);
			expect(config.dev.origin?.hostname).toEqual("2.some-host.com");
		});

		it("should ignore --infer-origin-from-routes=false in remote mode", async ({
			expect,
		}) => {
			mockGetZones(expect, "4.some-host.com", [{ id: "some-zone-id-4" }]);
			writeWranglerConfig({
				main: "index.js",
				route: "https://4.some-host.com/some/path/*",
			});
			fs.writeFileSync("index.js", `export default {};`);
			// The origin hostname doubles as the remote preview session's
			// host, so the local-mode opt-out must not remove it.
			const config = await runWranglerUntilConfig(
				"dev --remote --infer-origin-from-routes=false"
			);
			expect(config.dev.origin?.hostname).toEqual("4.some-host.com");
		});
	});

	describe("custom builds", () => {
		it("should run a custom build before starting `dev`", async ({
			expect,
		}) => {
			writeWranglerConfig({
				build: {
					command: `node -e "4+4; require('fs').writeFileSync('index.js', 'export default { fetch(){ return new Response(123) } }')"`,
				},
			});

			const config = await runWranglerUntilConfig("dev index.js");

			expect(fs.readFileSync("index.js", "utf-8")).toMatchInlineSnapshot(
				`"export default { fetch(){ return new Response(123) } }"`
			);

			// and the command would pass through
			expect(config.build.custom).toEqual({
				command:
					"node -e \"4+4; require('fs').writeFileSync('index.js', 'export default { fetch(){ return new Response(123) } }')\"",
				workingDirectory: undefined,
				watch: "src",
			});
			expect(std.out).toMatchInlineSnapshot(
				`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				[custom build] Running: node -e "4+4; require('fs').writeFileSync('index.js', 'export default { fetch(){ return new Response(123) } }')"
				"
			`
			);
		});

		it.skipIf(process.platform === "win32")(
			"should run a custom build of multiple steps combined by && before starting `dev`",
			async ({ expect }) => {
				writeWranglerConfig({
					build: {
						command: `echo "export default { fetch(){ return new Response(123) } }" > index.js`,
					},
				});

				await runWranglerUntilConfig("dev index.js");

				expect(fs.readFileSync("index.js", "utf-8")).toMatchInlineSnapshot(`
			          "export default { fetch(){ return new Response(123) } }
			          "
		        `);

				expect(std.out).toMatchInlineSnapshot(
					`
					"
					 ⛅️ wrangler x.x.x
					──────────────────
					[custom build] Running: echo "export default { fetch(){ return new Response(123) } }" > index.js
					"
				`
				);
			}
		);

		it("should throw an error if the entry doesn't exist after the build finishes", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				build: {
					command: `node -e "4+4;"`,
				},
			});

			await expect(runWrangler("dev")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: The expected output file at "index.js" was not found after running custom build: node -e "4+4;".
				The \`main\` property in your wrangler.toml file should point to the file generated by the custom build.]
			`);
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				[custom build] Running: node -e "4+4;"
				"
			`);
			expect(std.err).toMatchInlineSnapshot(`
				"[31mX [41;31m[[41;97mERROR[41;31m][0m [1mThe expected output file at "index.js" was not found after running custom build: node -e "4+4;".[0m

				  The \`main\` property in your wrangler.toml file should point to the file generated by the custom
				  build.

				"
			`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		describe(".env", () => {
			const processEnv = process.env;
			beforeEach(() => (process.env = { ...processEnv }));
			afterEach(() => (process.env = processEnv));

			beforeEach(() => {
				fs.writeFileSync(
					".env",
					dedent`
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_1=default-1
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_2=default-2
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_3=default-3
					`
				);
				fs.writeFileSync(
					".env.local",
					dedent`
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_1=default-local-1
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_LOCAL=default-local
					`
				);
				fs.writeFileSync(
					".env.custom",
					dedent`
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_2=custom-2
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_3=custom-3
					`
				);
				fs.writeFileSync(
					".env.custom.local",
					dedent`
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_1=custom-local-1
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_3=custom-local-3
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_LOCAL=custom-local
					`
				);
				fs.writeFileSync(
					"build.js",
					dedent`
						const customFields = Object.entries(process.env).filter(([key]) => key.startsWith('__DOT_ENV_TEST_CUSTOM_BUILD_VAR'));
						console.log(customFields.map(([key, value]) => key + "=" + value).join('\\n'));
					`
				);
				fs.writeFileSync("index.js", `export default {};`);
				writeWranglerConfig({
					main: "index.js",
					env: { custom: {}, noEnv: {} },
					build: { command: `node ./build.js` },
				});
			});

			function extractCustomBuildLogs(stdout: string) {
				return stdout
					.split("\n")
					.filter((line) => line.startsWith("[custom build]"))
					.map((line) => line.replace(/\[custom build\]( |$)/, ""))
					.sort()
					.join("\n");
			}

			it("should pass environment variables from `.env` to custom builds", async ({
				expect,
			}) => {
				await runWranglerUntilConfig("dev");
				expect(extractCustomBuildLogs(std.out)).toMatchInlineSnapshot(`
					"
					Running: node ./build.js
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_1=default-local-1
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_2=default-2
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_3=default-3
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_LOCAL=default-local"
				`);
			});

			it("should prefer to load environment variables from `.env.<environment>` if `--env <environment>` is set", async ({
				expect,
			}) => {
				await runWranglerUntilConfig("dev --env custom");
				expect(extractCustomBuildLogs(std.out)).toMatchInlineSnapshot(`
					"
					Running: node ./build.js
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_1=custom-local-1
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_2=custom-2
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_3=custom-local-3
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_LOCAL=custom-local"
				`);
			});

			it("should use default `.env` if `.env.<environment>` does not exist", async ({
				expect,
			}) => {
				await runWranglerUntilConfig("dev --env=noEnv");
				expect(extractCustomBuildLogs(std.out)).toMatchInlineSnapshot(`
					"
					Running: node ./build.js
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_1=default-local-1
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_2=default-2
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_3=default-3
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_LOCAL=default-local"
				`);
			});

			it("should not override environment variables already on process.env", async ({
				expect,
			}) => {
				vi.stubEnv("__DOT_ENV_TEST_CUSTOM_BUILD_VAR_1", "process-env");
				await runWranglerUntilConfig("dev");
				expect(extractCustomBuildLogs(std.out)).toMatchInlineSnapshot(`
					"
					Running: node ./build.js
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_1=process-env
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_2=default-2
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_3=default-3
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_LOCAL=default-local"
				`);
			});

			it("should prefer to load environment variables from a custom path `.env` if `--env-file` is set", async ({
				expect,
			}) => {
				fs.mkdirSync("other", { recursive: true });
				fs.writeFileSync(
					"other/.env",
					dedent`
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_2=other-2
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_3=other-3
					`
				);

				// This file will not be loaded because `--env-file` is set for it.
				fs.writeFileSync(
					"other/.env.local",
					dedent`
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_1=other-local-1
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_3=other-local-3
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_LOCAL=other-local
					`
				);

				await runWranglerUntilConfig("dev --env-file other/.env");
				expect(extractCustomBuildLogs(std.out)).toMatchInlineSnapshot(`
					"
					Running: node ./build.js
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_2=other-2
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_3=other-3"
				`);
			});

			it("should prefer to load environment variables from a custom path `.env` if multiple `--env-file` is set", async ({
				expect,
			}) => {
				fs.mkdirSync("other", { recursive: true });
				fs.writeFileSync(
					"other/.env",
					dedent`
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_2=other-2
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_3=other-3
					`
				);
				fs.writeFileSync(
					"other/.env.local",
					dedent`
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_1=other-local-1
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_3=other-local-3
						__DOT_ENV_TEST_CUSTOM_BUILD_VAR_LOCAL=other-local
					`
				);

				await runWranglerUntilConfig(
					"dev --env-file other/.env --env-file other/.env.local"
				);
				expect(extractCustomBuildLogs(std.out)).toMatchInlineSnapshot(`
					"
					Running: node ./build.js
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_1=other-local-1
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_2=other-2
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_3=other-local-3
					__DOT_ENV_TEST_CUSTOM_BUILD_VAR_LOCAL=other-local"
				`);
			});

			it("should show reasonable debug output if `.env` does not exist", async ({
				expect,
			}) => {
				fs.rmSync(".env");
				writeWranglerConfig({
					main: "index.js",
				});
				await runWranglerUntilConfig("dev --log-level debug");
				expect(std.debug).toContain(
					'.env file not found at "<cwd>/.env". Continuing... For more details, refer to https://developers.cloudflare.com/workers/wrangler/system-environment-variables/'
				);
			});
		});
	});

	describe("upstream-protocol", () => {
		it("should default upstream-protocol to `https` if remote mode", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --remote");
			expect(config.dev.origin?.secure).toEqual(true);
		});

		it("should warn if `--upstream-protocol=http` is used in remote mode", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig(
				"dev --upstream-protocol=http --remote"
			);
			expect(config.dev.origin?.secure).toEqual(false);
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mSetting upstream-protocol to http is not currently supported for remote mode.[0m

				  If this is required in your project, please add your use case to the following issue:
				  [4mhttps://github.com/cloudflare/workers-sdk/issues/583[0m

				"
			`);
		});

		it("should default upstream-protocol to local-protocol if local mode", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --local-protocol=https");
			expect(config.dev.origin?.secure).toEqual(true);
		});

		it("should default upstream-protocol to http if no local-protocol in local mode", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.origin?.secure).toEqual(false);
		});
	});

	describe("local-protocol", () => {
		it("should default local-protocol to `http`", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.server?.secure).toEqual(false);
		});

		it("should use `local_protocol` from `wrangler.toml`, if available", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					local_protocol: "https",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.server?.secure).toEqual(true);
		});

		it("should use --local-protocol command line arg, if provided", async ({
			expect,
		}) => {
			// Here we show that the command line overrides the wrangler.toml by
			// setting the config to https, and then setting it back to http on the command line.
			writeWranglerConfig({
				main: "index.js",
				dev: {
					local_protocol: "https",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --local-protocol=http");
			expect(config.dev.server?.secure).toEqual(false);
		});
	});

	describe("ip", () => {
		it("should default ip to localhost", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.server?.hostname).toEqual(
				process.platform === "win32" ? "127.0.0.1" : "localhost"
			);
		});

		it("should use to `ip` from `wrangler.toml`, if available", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					ip: "::1",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.server?.hostname).toEqual("::1");
		});

		it("should use --ip command line arg, if provided", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					ip: "::1",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --ip=127.0.0.1");
			expect(config.dev.server?.hostname).toEqual("127.0.0.1");
		});
	});

	describe("inspector port", () => {
		it("should use 9229 as the default port", async ({ expect }) => {
			(getPort as Mock).mockImplementation((options) => options.port);
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			assert(typeof config.dev.inspector === "object");
			expect(config.dev.inspector?.port).toEqual(9229);
		});

		it("should read --inspector-port", async ({ expect }) => {
			(getPort as Mock).mockImplementation((options) => options.port);
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --inspector-port=9999");
			assert(typeof config.dev.inspector === "object");
			expect(config.dev.inspector?.port).toEqual(9999);
		});

		it("should read dev.inspector_port from wrangler.toml", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					inspector_port: 9999,
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			assert(typeof config.dev.inspector === "object");
			expect(config.dev.inspector?.port).toEqual(9999);
		});

		it("should error if a bad dev.inspector_port config is provided", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					// @ts-expect-error intentionally bad port
					inspector_port: "some string",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			await expect(runWrangler("dev")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: Processing wrangler.toml configuration:
				  - Expected "dev.inspector_port" to be of type number but got "some string".]
			`);
		});
	});

	describe("inspector ip", () => {
		it("should default inspector ip to 127.0.0.1", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			assert(typeof config.dev.inspector === "object");
			expect(config.dev.inspector?.hostname).toEqual("127.0.0.1");
		});

		it("should read --inspector-ip", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --inspector-ip=0.0.0.0");
			assert(typeof config.dev.inspector === "object");
			expect(config.dev.inspector?.hostname).toEqual("0.0.0.0");
		});

		it("should read dev.inspector_ip from wrangler config", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					inspector_ip: "0.0.0.0",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			assert(typeof config.dev.inspector === "object");
			expect(config.dev.inspector?.hostname).toEqual("0.0.0.0");
		});

		it("should use --inspector-ip over dev.inspector_ip from wrangler config", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					inspector_ip: "0.0.0.0",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig(
				"dev --inspector-ip=192.168.1.1"
			);
			assert(typeof config.dev.inspector === "object");
			expect(config.dev.inspector?.hostname).toEqual("192.168.1.1");
		});

		it("should error if a bad dev.inspector_ip config is provided", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					// @ts-expect-error intentionally bad ip
					inspector_ip: 12345,
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			await expect(runWrangler("dev")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: Processing wrangler.toml configuration:
				  - Expected "dev.inspector_ip" to be of type string but got 12345.]
			`);
		});
	});

	describe("port", () => {
		it("should default port to 8787 if it is not in use", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.server?.port).toEqual(8787);
		});

		it("should use `port` from `wrangler.toml`, if available", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					port: 8888,
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			// Mock `getPort()` to resolve to a completely different port.
			(getPort as Mock).mockResolvedValueOnce(98765);

			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.server?.port).toEqual(8888);
		});

		it("should error if a bad dev.port config is provided", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					// @ts-expect-error intentionally bad port
					port: "some string",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			await expect(runWrangler("dev")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: Processing wrangler.toml configuration:
				  - Expected "dev.port" to be of type number but got "some string".]
			`);
		});

		it("should use --port command line arg, if provided", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					port: 8888,
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			// Mock `getPort()` to resolve to a completely different port.
			(getPort as Mock).mockResolvedValueOnce(98766);

			const config = await runWranglerUntilConfig("dev --port=9999");
			expect(config.dev.server?.port).toEqual(9999);
		});

		it("should use a different port to the default if it is in use", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			// Mock `getPort()` to resolve to a completely different port.
			(getPort as Mock).mockResolvedValueOnce(98767);

			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.server?.port).toEqual(98767);
		});
	});

	describe("container engine", () => {
		const minimalContainerConfig: RawConfig = {
			durable_objects: {
				bindings: [
					{
						name: "EXAMPLE_DO_BINDING",
						class_name: "ExampleDurableObject",
					},
				],
			},
			migrations: [{ tag: "v1", new_sqlite_classes: ["ExampleDurableObject"] }],
			containers: [
				{
					name: "my-container",
					max_instances: 10,
					class_name: "ExampleDurableObject",
					image: "registry.cloudflare.com/hello:world",
				},
			],
		};
		let mockExecFileSync: ReturnType<typeof vi.fn>;
		const mockedDockerContextLsOutput = `{"Current":true,"Description":"Current DOCKER_HOST based configuration","DockerEndpoint":"unix:///current/run/docker.sock","Error":"","Name":"default"}
{"Current":false,"Description":"Docker Desktop","DockerEndpoint":"unix:///other/run/docker.sock","Error":"","Name":"desktop-linux"}`;

		beforeEach(async () => {
			const childProcess = await import("node:child_process");
			mockExecFileSync = vi.mocked(childProcess.execFileSync);

			mockExecFileSync.mockReturnValue(mockedDockerContextLsOutput);
		});
		it("should default to socket of current docker context", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				...minimalContainerConfig,
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.containerEngine).toEqual(
				"unix:///current/run/docker.sock"
			);
		});

		it("should be able to be set by config", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					port: 8888,
					container_engine: "test.sock",
				},
				...minimalContainerConfig,
			});
			fs.writeFileSync("index.js", `export default {};`);

			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.containerEngine).toEqual("test.sock");
		});
		it("should be able to be set by env var", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					port: 8888,
				},
				...minimalContainerConfig,
			});

			fs.writeFileSync("index.js", `export default {};`);
			vi.stubEnv("WRANGLER_DOCKER_HOST", "blah.sock");

			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.containerEngine).toEqual("blah.sock");
		});
	});

	describe("durable_objects", () => {
		it("should warn if there are remote Durable Objects, or a missing lifecycle for local Durable Objects", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				durable_objects: {
					bindings: [
						{ name: "NAME_1", class_name: "CLASS_1" },
						{
							name: "NAME_2",
							class_name: "CLASS_2",
							script_name: "SCRIPT_A",
						},
						{ name: "NAME_3", class_name: "CLASS_3" },
						{
							name: "NAME_4",
							class_name: "CLASS_4",
							script_name: "SCRIPT_B",
						},
					],
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.server?.hostname).toEqual(
				process.platform === "win32" ? "127.0.0.1" : "localhost"
			);
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Your Worker has access to the following bindings:
				Binding                                        Resource            Mode
				env.NAME_1 (CLASS_1)                           Durable Object      local
				env.NAME_2 (CLASS_2, defined in SCRIPT_A)      Durable Object      local [not connected]
				env.NAME_3 (CLASS_3)                           Durable Object      local
				env.NAME_4 (CLASS_4, defined in SCRIPT_B)      Durable Object      local [not connected]


				Service bindings, Durable Object bindings, and Tail consumers connect to other Wrangler or Vite dev processes running locally, with their connection status indicated by [connected] or [not connected]. For more details, refer to https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/#local-development

				"
			`);
			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mProcessing wrangler.toml configuration:[0m

				    - In your wrangler.toml file, you have configured \`durable_objects\` exported by this Worker
				  (CLASS_1, CLASS_3), but no live \`exports\` entry for them. This may not work as expected until you
				  add a live \`durable-object\` entry to \`exports\` for each. Add the following configuration:

				      \`\`\`
				      [exports.CLASS_1]
				      type = "durable-object"
				      storage = "sqlite"

				      [exports.CLASS_3]
				      type = "durable-object"
				      storage = "sqlite"

				      \`\`\`

				"
			`);
		});

		describe("declarative `exports`", () => {
			it("starts dev when `exports` is set", async ({ expect }) => {
				writeWranglerConfig({
					name: "test-do-exports-dev",
					main: "index.js",
					durable_objects: {
						bindings: [{ name: "DO", class_name: "MyDO" }],
					},
					exports: {
						MyDO: { type: "durable-object", storage: "sqlite" },
					},
				});
				fs.writeFileSync("index.js", `export default {};`);

				const config = await runWranglerUntilConfig("dev");
				expect(config.name).toBe("test-do-exports-dev");
			});

			it("resolves a container referenced from a durable object export", async ({
				expect,
			}) => {
				writeWranglerConfig({
					name: "test-container-exports-dev",
					main: "index.js",
					containers: [
						{
							name: "my-container",
							max_instances: 1,
							image: "registry.cloudflare.com/hello:world",
						},
					],
					exports: {
						MyContainerDO: {
							type: "durable-object",
							storage: "sqlite",
							container: "my-container",
						},
					},
				});
				fs.writeFileSync("index.js", `export default {};`);

				const config = await runWranglerUntilConfig("dev");
				expect(config.containers).toEqual([
					expect.objectContaining({
						name: "my-container",
						class_name: "MyContainerDO",
					}),
				]);
				expect(config.containerDevPlan?.containerOptions).toEqual([
					{
						image_uri: "registry.cloudflare.com/some-account-id/hello:world",
						class_name: "MyContainerDO",
						image_tag: expect.stringMatching(/^cloudflare-dev\/mycontainerdo:/),
					},
				]);
			});
		});
	});

	describe("variable display", () => {
		it("should render config vars literally, --var as hidden, and .dev.vars as hidden", async ({
			expect,
		}) => {
			fs.writeFileSync("index.js", `export default {};`);
			fs.writeFileSync(".dev.vars", `SECRET_VAR=from_dotenv`);
			writeWranglerConfig({
				main: "index.js",
				vars: {
					CONFIG_VAR: "visible value",
				},
			});
			await runWranglerUntilConfig("dev --var CLI_VAR:from_cli");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Using secrets defined in .dev.vars
				Your Worker has access to the following bindings:
				Binding                               Resource                  Mode
				env.CONFIG_VAR ("visible value")      Environment Variable      local
				env.SECRET_VAR ("(hidden)")           Secret                    local
				env.CLI_VAR ("(hidden)")              Environment Variable      local

				"
			`);
		});
	});

	describe(".dev.vars", () => {
		it("should override `vars` bindings from `wrangler.toml` with values in `.dev.vars`", async ({
			expect,
		}) => {
			fs.writeFileSync("index.js", `export default {};`);

			const localVarsEnvContent = dedent`
      # Preceding comment
      VAR_1="var #1 value" # End of line comment
      VAR_3="var #3 value"
      VAR_MULTI_LINE_1="A: line 1
      line 2"
      VAR_MULTI_LINE_2="B: line 1\\nline 2"
      EMPTY=
      UNQUOTED= unquoted value
      `;
			fs.writeFileSync(".dev.vars", localVarsEnvContent, "utf8");

			writeWranglerConfig({
				main: "index.js",
				vars: {
					VAR_1: "original value 1",
					VAR_2: "original value 2", // should not get overridden
					VAR_3: "original value 3",
					VAR_MULTI_LINE_1: "original multi-line 1",
					VAR_MULTI_LINE_2: "original multi-line 2",
					EMPTY: "original empty",
					UNQUOTED: "original unquoted",
				},
			});
			const config = await runWranglerUntilConfig("dev");
			const varBindings: Record<string, unknown> = Object.fromEntries(
				Object.entries(config.bindings ?? {})
					.filter(
						(
							binding
						): binding is [
							string,
							Extract<Binding, { type: "plain_text" | "secret_text" }>,
						] =>
							binding[1].type === "plain_text" ||
							binding[1].type === "secret_text"
					)
					.map(([b, v]) => [b, v.value])
			);

			expect(varBindings).toEqual({
				VAR_1: "var #1 value",
				VAR_2: "original value 2",
				VAR_3: "var #3 value",
				VAR_MULTI_LINE_1: "A: line 1\nline 2",
				VAR_MULTI_LINE_2: "B: line 1\nline 2",
				EMPTY: "",
				UNQUOTED: "unquoted value", // Note that whitespace is trimmed
			});
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Using secrets defined in .dev.vars
				Your Worker has access to the following bindings:
				Binding                                        Resource                  Mode
				env.VAR_1 ("(hidden)")                         Secret                    local
				env.VAR_2 ("original value 2")                 Environment Variable      local
				env.VAR_3 ("(hidden)")                         Secret                    local
				env.VAR_MULTI_LINE_1 ("(hidden)")              Secret                    local
				env.VAR_MULTI_LINE_2 ("(hidden)")              Secret                    local
				env.EMPTY ("(hidden)")                         Secret                    local
				env.UNQUOTED ("(hidden)")                      Secret                    local

				"
			`);
		});

		it("should prefer `.dev.vars.<environment>` if `--env <environment> set`", async ({
			expect,
		}) => {
			fs.writeFileSync("index.js", `export default {};`);
			fs.writeFileSync(".dev.vars", "DEFAULT_VAR=default");
			fs.writeFileSync(".dev.vars.custom", "CUSTOM_VAR=custom");

			writeWranglerConfig({ main: "index.js", env: { custom: {} } });
			const config = await runWranglerUntilConfig("dev --env custom");
			const varBindings: Record<string, unknown> = Object.fromEntries(
				Object.entries(config.bindings ?? {})
					.filter(
						(
							binding
						): binding is [
							string,
							Extract<Binding, { type: "plain_text" | "secret_text" }>,
						] =>
							binding[1].type === "plain_text" ||
							binding[1].type === "secret_text"
					)
					.map(([b, v]) => [b, v.value])
			);

			expect(varBindings).toEqual({ CUSTOM_VAR: "custom" });
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Using secrets defined in .dev.vars.custom
				Your Worker has access to the following bindings:
				Binding                          Resource      Mode
				env.CUSTOM_VAR ("(hidden)")      Secret        local

				"
			`);
		});

		it("should still load a UTF-8 `.dev.vars` file that starts with a BOM", async ({
			expect,
		}) => {
			fs.writeFileSync("index.js", `export default {};`);
			fs.writeFileSync(
				".dev.vars",
				Buffer.concat([
					Buffer.from([0xef, 0xbb, 0xbf]),
					Buffer.from("API_KEY=abc\r\nOTHER=xyz\r\n"),
				])
			);
			writeWranglerConfig({ main: "index.js" });

			const config = await runWranglerUntilConfig("dev");

			expect(config.bindings).toMatchObject({
				API_KEY: { type: "secret_text", value: "abc" },
				OTHER: { type: "secret_text", value: "xyz" },
			});
		});

		it.for([
			[
				"UTF-16LE with a BOM",
				Buffer.concat([
					Buffer.from([0xff, 0xfe]),
					Buffer.from("API_KEY=abc\r\n", "utf16le"),
				]),
			],
			["UTF-16LE without a BOM", Buffer.from("API_KEY=abc\r\n", "utf16le")],
		])(
			"should error rather than load no variables when `.dev.vars` is %s",
			async ([, contents], { expect }) => {
				fs.writeFileSync("index.js", `export default {};`);
				// This is what `"API_KEY=abc" > .dev.vars` writes in Windows PowerShell 5.1.
				fs.writeFileSync(".dev.vars", contents);
				writeWranglerConfig({ main: "index.js" });

				await expect(runWranglerUntilConfig("dev")).rejects.toThrow();
				expect(std.err).toContain(
					'The file ".dev.vars" is not UTF-8 encoded, so its variables cannot be read.'
				);
				expect(std.out).not.toContain("Using secrets defined in .dev.vars");
			}
		);
	});

	describe("secrets config", () => {
		const processEnv = process.env;
		beforeEach(() => (process.env = { ...processEnv }));
		afterEach(() => (process.env = processEnv));

		// --- Resolution: sources in priority order ---

		it("should load declared secrets from .dev.vars", async ({ expect }) => {
			fs.writeFileSync("index.js", `export default {};`);
			fs.writeFileSync(".dev.vars", `API_KEY=from-dev-dot-vars`);
			writeWranglerConfig({
				main: "index.js",
				secrets: { required: ["API_KEY"] },
			});
			const config = await runWranglerUntilConfig("dev");
			const bindings = config.bindings ?? {};
			expect(bindings["API_KEY"]).toEqual({
				type: "secret_text",
				value: "from-dev-dot-vars",
			});
		});

		it("should load declared secrets from .env when no .dev.vars exists", async ({
			expect,
		}) => {
			fs.writeFileSync("index.js", `export default {};`);
			fs.writeFileSync(".env", `API_KEY=from-dot-env`);
			writeWranglerConfig({
				main: "index.js",
				secrets: { required: ["API_KEY"] },
			});
			const config = await runWranglerUntilConfig("dev");
			const bindings = config.bindings ?? {};
			expect(bindings["API_KEY"]).toEqual({
				type: "secret_text",
				value: "from-dot-env",
			});
		});

		it("should load declared secrets from process.env when not in .dev.vars or .env", async ({
			expect,
		}) => {
			fs.writeFileSync("index.js", `export default {};`);
			// eslint-disable-next-line turbo/no-undeclared-env-vars -- Test sets env var to simulate secret loaded from process.env
			process.env.API_KEY = "from-process-env";
			writeWranglerConfig({
				main: "index.js",
				secrets: { required: ["API_KEY"] },
			});
			const config = await runWranglerUntilConfig("dev");
			const bindings = config.bindings ?? {};
			expect(bindings["API_KEY"]).toEqual({
				type: "secret_text",
				value: "from-process-env",
			});
		});

		it("should prefer .dev.vars over .env for declared secrets", async ({
			expect,
		}) => {
			fs.writeFileSync("index.js", `export default {};`);
			fs.writeFileSync(".dev.vars", `API_KEY=from-dev-dot-vars`);
			fs.writeFileSync(".env", `API_KEY=from-dot-env`);
			writeWranglerConfig({
				main: "index.js",
				secrets: { required: ["API_KEY"] },
			});
			const config = await runWranglerUntilConfig("dev");
			const bindings = config.bindings ?? {};
			expect(bindings["API_KEY"]).toEqual({
				type: "secret_text",
				value: "from-dev-dot-vars",
			});
		});

		// --- Validation ---

		it("should warn when a required secret is missing", async ({ expect }) => {
			fs.writeFileSync("index.js", `export default {};`);
			writeWranglerConfig({
				main: "index.js",
				secrets: { required: ["MISSING_KEY"] },
			});
			await runWranglerUntilConfig("dev");
			expect(std.warn).toContain(
				"Missing required secrets: MISSING_KEY. Add them to .dev.vars, .env, or set as environment variables."
			);
		});

		// --- Filtering ---

		it("should only include declared secrets from .dev.vars", async ({
			expect,
		}) => {
			fs.writeFileSync("index.js", `export default {};`);
			fs.writeFileSync(
				".dev.vars",
				dedent`
					DECLARED=from-dev-dot-vars
					EXTRA=should-not-appear
				`
			);
			writeWranglerConfig({
				main: "index.js",
				secrets: { required: ["DECLARED"] },
			});
			const config = await runWranglerUntilConfig("dev");
			const bindings = config.bindings ?? {};
			expect(bindings["DECLARED"]).toEqual({
				type: "secret_text",
				value: "from-dev-dot-vars",
			});
			expect(bindings["EXTRA"]).toBeUndefined();
		});

		it("should not treat --var values as secrets", async ({ expect }) => {
			fs.writeFileSync("index.js", `export default {};`);
			writeWranglerConfig({
				main: "index.js",
				secrets: { required: ["MY_SECRET"] },
			});
			const config = await runWranglerUntilConfig(
				"dev --var MY_SECRET:from-cli"
			);
			const bindings = config.bindings ?? {};
			// --var creates a plain_text binding that overrides via inputBindings
			expect(bindings["MY_SECRET"]).toMatchObject({
				type: "plain_text",
			});
			// The warning still fires because --var doesn't count as a resolved secret
			expect(std.warn).toContain("Missing required secrets: MY_SECRET");
		});

		// --- Edge cases and backward compat ---

		it("should exclude .dev.vars keys when `secrets` is defined", async ({
			expect,
		}) => {
			fs.writeFileSync("index.js", `export default {};`);
			fs.writeFileSync(".dev.vars", `SOME_KEY=from-dev-dot-vars`);
			writeWranglerConfig({
				main: "index.js",
				secrets: {},
			});
			const config = await runWranglerUntilConfig("dev");
			const bindings = config.bindings ?? {};
			expect(bindings["SOME_KEY"]).toBeUndefined();
			// No missing secrets warning since no required secrets declared
			expect(std.warn).not.toContain("Missing required secrets");
		});

		it("should still read .dev.vars when secrets is not defined (backward compat)", async ({
			expect,
		}) => {
			fs.writeFileSync("index.js", `export default {};`);
			fs.writeFileSync(".dev.vars", `LEGACY_SECRET=from-dev-dot-vars`);
			writeWranglerConfig({
				main: "index.js",
			});
			const config = await runWranglerUntilConfig("dev");
			const bindings = config.bindings ?? {};
			expect(bindings["LEGACY_SECRET"]).toEqual({
				type: "secret_text",
				value: "from-dev-dot-vars",
			});
			expect(std.out).toContain("Using secrets defined in .dev.vars");
		});
	});

	describe(".env in local dev", () => {
		const processEnv = process.env;
		beforeEach(() => (process.env = { ...processEnv }));
		afterEach(() => (process.env = processEnv));

		beforeEach(() => {
			fs.writeFileSync(
				".env",
				dedent`
						__DOT_ENV_LOCAL_DEV_VAR_1=default-1
						__DOT_ENV_LOCAL_DEV_VAR_2=default-2
						__DOT_ENV_LOCAL_DEV_VAR_3=default-3
					`
			);
			fs.writeFileSync(
				".env.local",
				dedent`
						__DOT_ENV_LOCAL_DEV_VAR_1=default-local-1
						__DOT_ENV_LOCAL_DEV_VAR_LOCAL=default-local
					`
			);
			fs.writeFileSync(
				".env.custom",
				dedent`
						__DOT_ENV_LOCAL_DEV_VAR_2=custom-2
						__DOT_ENV_LOCAL_DEV_VAR_3=custom-3
					`
			);
			fs.writeFileSync(
				".env.custom.local",
				dedent`
						__DOT_ENV_LOCAL_DEV_VAR_1=custom-local-1
						__DOT_ENV_LOCAL_DEV_VAR_3=custom-local-3
						__DOT_ENV_LOCAL_DEV_VAR_LOCAL=custom-local
					`
			);
			fs.writeFileSync("index.js", `export default {};`);
			writeWranglerConfig({
				main: "index.js",
			});
		});

		function extractUsingVars(stdout: string) {
			return stdout
				.split("\n")
				.filter((line) => line.startsWith("Using secrets"))
				.sort()
				.join("\n");
		}

		function extractBindings(stdout: string) {
			return stdout
				.split("\n")
				.filter((line) => line.startsWith("env."))
				.sort()
				.join("\n");
		}

		it("should get local dev `vars` from `.env`", async ({ expect }) => {
			await runWranglerUntilConfig("dev");
			const out = std.out;
			expect(extractUsingVars(out)).toMatchInlineSnapshot(`
				"Using secrets defined in .env
				Using secrets defined in .env.local"
			`);
			expect(extractBindings(out)).toMatchInlineSnapshot(`
				"env.__DOT_ENV_LOCAL_DEV_VAR_1 ("(hidden)")          Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_2 ("(hidden)")          Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_3 ("(hidden)")          Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_LOCAL ("(hidden)")      Secret        local"
			`);
		});

		it("should warn and skip a `.env` file that is not UTF-8 encoded", async ({
			expect,
		}) => {
			fs.writeFileSync(
				".env",
				Buffer.concat([
					Buffer.from([0xff, 0xfe]),
					Buffer.from("__DOT_ENV_LOCAL_DEV_VAR_1=utf16\r\n", "utf16le"),
				])
			);
			await runWranglerUntilConfig("dev");
			expect(extractUsingVars(std.out)).toMatchInlineSnapshot(
				`"Using secrets defined in .env.local"`
			);
			expect(extractBindings(std.out)).toMatchInlineSnapshot(`
				"env.__DOT_ENV_LOCAL_DEV_VAR_1 ("(hidden)")          Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_LOCAL ("(hidden)")      Secret        local"
			`);
			expect(std.warn).toContain(
				'The file ".env" is not UTF-8 encoded, so its variables cannot be read.'
			);
			expect(std.warn.match(/is not UTF-8 encoded/g)).toHaveLength(1);
		});

		it("should not load local dev `vars` from `.env` if there is a `.dev.vars` file", async ({
			expect,
		}) => {
			fs.writeFileSync(
				".dev.vars",
				dedent`
						__DOT_DEV_DOT_VARS_LOCAL_DEV_VAR_1=dot-dev-var-1
						__DOT_DEV_DOT_VARS_LOCAL_DEV_VAR_2=dot-dev-var-2
					`
			);
			await runWranglerUntilConfig("dev");
			const out = std.out;
			expect(extractUsingVars(out)).toMatchInlineSnapshot(`
				"Using secrets defined in .dev.vars"
			`);
			expect(extractBindings(out)).toMatchInlineSnapshot(`
				"env.__DOT_DEV_DOT_VARS_LOCAL_DEV_VAR_1 ("(hidden)")      Secret        local
				env.__DOT_DEV_DOT_VARS_LOCAL_DEV_VAR_2 ("(hidden)")      Secret        local"
			`);
		});

		it("should not load local dev `vars` from `.env` if CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV is set to false", async ({
			expect,
		}) => {
			await runWranglerUntilConfig("dev", {
				CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
			});
			const out = std.out;
			expect(extractUsingVars(out)).toMatchInlineSnapshot(`""`);
			expect(extractBindings(out)).toMatchInlineSnapshot(`""`);
		});

		it("should get local dev `vars` from appropriate `.env.<environment>` files when --env=<environment> is set", async ({
			expect,
		}) => {
			await runWranglerUntilConfig("dev --env custom");
			const out = std.out;
			expect(extractUsingVars(out)).toMatchInlineSnapshot(`
				"Using secrets defined in .env
				Using secrets defined in .env.custom
				Using secrets defined in .env.custom.local
				Using secrets defined in .env.local"
			`);
			expect(extractBindings(out)).toMatchInlineSnapshot(`
				"env.__DOT_ENV_LOCAL_DEV_VAR_1 ("(hidden)")          Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_2 ("(hidden)")          Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_3 ("(hidden)")          Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_LOCAL ("(hidden)")      Secret        local"
			`);
		});

		it("should get local dev vars from appropriate `.env` files when --env=<environment> is set but no .env.<environment> file exists", async ({
			expect,
		}) => {
			await runWranglerUntilConfig("dev --env noEnv");
			const out = std.out;
			expect(extractUsingVars(out)).toMatchInlineSnapshot(`
				"Using secrets defined in .env
				Using secrets defined in .env.local"
			`);
			expect(extractBindings(out)).toMatchInlineSnapshot(`
				"env.__DOT_ENV_LOCAL_DEV_VAR_1 ("(hidden)")          Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_2 ("(hidden)")          Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_3 ("(hidden)")          Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_LOCAL ("(hidden)")      Secret        local"
			`);
		});

		it("should get local dev `vars` from `process.env` when `CLOUDFLARE_INCLUDE_PROCESS_ENV` is true", async ({
			expect,
		}) => {
			await runWranglerUntilConfig("dev --env custom", {
				CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
			});
			const out = std.out;
			expect(extractUsingVars(out)).toMatchInlineSnapshot(`
				"Using secrets defined in .env
				Using secrets defined in .env.custom
				Using secrets defined in .env.custom.local
				Using secrets defined in .env.local
				Using secrets defined in process.env"
			`);
			// We could dump out all the bindings but that would be a lot of noise, and also may change between OSes and runs.
			// Instead, we know that the `CLOUDFLARE_INCLUDE_PROCESS_ENV` variable should be present, so we just check for that.
			expect(extractBindings(out)).contains(
				'env.CLOUDFLARE_INCLUDE_PROCESS_ENV ("(hidden)")'
			);
		});

		it("should get local dev `vars` from appropriate `.env.<environment>` files when --env-file is set", async ({
			expect,
		}) => {
			fs.mkdirSync("other", { recursive: true });
			fs.writeFileSync(
				"other/.env",
				dedent`
						__DOT_ENV_LOCAL_DEV_VAR_2=custom-2
						__DOT_ENV_LOCAL_DEV_VAR_3=custom-3
					`
			);
			fs.writeFileSync(
				"other/.env.local",
				dedent`
						__DOT_ENV_LOCAL_DEV_VAR_1=custom-local-1
						__DOT_ENV_LOCAL_DEV_VAR_3=custom-local-3
						__DOT_ENV_LOCAL_DEV_VAR_LOCAL=custom-local
					`
			);

			await runWranglerUntilConfig("dev --env-file=other/.env");
			const out = std.out;
			expect(extractUsingVars(out)).toMatchInlineSnapshot(
				`"Using secrets defined in other/.env"`
			);
			expect(extractBindings(out)).toMatchInlineSnapshot(`
				"env.__DOT_ENV_LOCAL_DEV_VAR_2 ("(hidden)")      Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_3 ("(hidden)")      Secret        local"
			`);
		});

		it("should get local dev `vars` from appropriate `.env.<environment>` files when multiple --env-file options are set", async ({
			expect,
		}) => {
			fs.mkdirSync("other", { recursive: true });
			fs.writeFileSync(
				"other/.env",
				dedent`
						__DOT_ENV_LOCAL_DEV_VAR_2=custom-2
						__DOT_ENV_LOCAL_DEV_VAR_3=custom-3
					`
			);
			fs.writeFileSync(
				"other/.env.local",
				dedent`
						__DOT_ENV_LOCAL_DEV_VAR_1=custom-local-1
						__DOT_ENV_LOCAL_DEV_VAR_3=custom-local-3
						__DOT_ENV_LOCAL_DEV_VAR_LOCAL=custom-local
					`
			);

			await runWranglerUntilConfig(
				"dev --env-file=other/.env --env-file=other/.env.local"
			);
			const out = std.out;
			expect(extractUsingVars(out)).toMatchInlineSnapshot(`
				"Using secrets defined in other/.env
				Using secrets defined in other/.env.local"
			`);
			expect(extractBindings(out)).toMatchInlineSnapshot(`
				"env.__DOT_ENV_LOCAL_DEV_VAR_1 ("(hidden)")          Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_2 ("(hidden)")          Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_3 ("(hidden)")          Secret        local
				env.__DOT_ENV_LOCAL_DEV_VAR_LOCAL ("(hidden)")      Secret        local"
			`);
		});
	});

	describe("serve static assets", () => {
		it("should error if --site is used with no value", async ({ expect }) => {
			await expect(
				runWrangler("dev --site")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Not enough arguments following: site]`
			);
		});

		describe("should indicate whether Sites is being used", () => {
			it("no use", async ({ expect }) => {
				writeWranglerConfig({
					main: "index.js",
				});
				fs.writeFileSync("index.js", `export default {};`);

				const config = await runWranglerUntilConfig("dev");
				expect(config.legacy.site).toBeFalsy();
			});
			it("--site arg", async ({ expect }) => {
				writeWranglerConfig({
					main: "index.js",
				});
				fs.writeFileSync("index.js", `export default {};`);

				const config = await runWranglerUntilConfig("dev --site abc");
				expect(config.legacy.site).toBeTruthy();
			});
		});
	});

	describe("--assets", () => {
		it("should not require entry point if using --assets", async () => {
			fs.mkdirSync("assets");
			writeWranglerConfig({
				assets: { directory: "assets" },
			});

			await runWranglerUntilConfig("dev");
		});

		it("should error if config.site and config.assets are used together", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "./index.js",
				assets: { directory: "assets" },
				site: {
					bucket: "xyz",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			fs.mkdirSync("assets");
			fs.mkdirSync("xyz");

			await expect(
				runWrangler("dev")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`
				[Error: Cannot use assets and Workers Sites in the same Worker.
				Please remove either the \`site\` or \`assets\` field from your configuration file.]
			`
			);
		});

		it("should error if config.site and --assets are used together", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "./index.js",
				site: {
					bucket: "xyz",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			fs.mkdirSync("assets");
			fs.mkdirSync("xyz");

			await expect(
				runWrangler("dev --assets assets")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`
				[Error: Cannot use assets and Workers Sites in the same Worker.
				Please remove either the \`site\` or \`assets\` field from your configuration file.]
			`
			);
		});

		it("should error if an ASSET binding is provided without a user Worker", async ({
			expect,
		}) => {
			writeWranglerConfig({
				assets: { directory: "assets", binding: "ASSETS" },
			});
			fs.mkdirSync("assets");
			await expect(
				runWrangler("dev")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`
				[Error: Cannot use assets with a binding in an assets-only Worker.
				Please remove the asset binding from your configuration file, or provide a Worker script in your configuration file (\`main\`).]
			`
			);
		});

		it("should warn if run_worker_first=true but no binding is provided", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				assets: {
					directory: "assets",
					run_worker_first: true,
				},
			});
			fs.mkdirSync("assets");
			fs.writeFileSync("index.js", `export default {};`);

			await runWranglerUntilConfig("dev");

			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mrun_worker_first=true set without an assets binding[0m

				  Setting run_worker_first to true will always invoke your Worker script.
				  To fetch your assets from your Worker, please set the [assets.binding] key in your configuration
				  file.

				  Read more: [4mhttps://developers.cloudflare.com/workers/static-assets/binding/#binding[0m

				"
			`);
		});

		it("should error if run_worker_first is true and no user Worker is provided", async ({
			expect,
		}) => {
			writeWranglerConfig({
				assets: { directory: "assets", run_worker_first: true },
			});
			fs.mkdirSync("assets");
			await expect(
				runWrangler("dev")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`
				[Error: Cannot set run_worker_first without a Worker script.
				Please remove run_worker_first from your configuration file, or provide a Worker script in your configuration file (\`main\`).]
			`
			);
		});

		it("should error if directory specified by '--assets' command line argument does not exist", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "./index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			await expect(runWrangler("dev --assets abc")).rejects.toThrow(
				new RegExp(
					'^The directory specified by the "--assets" command line argument does not exist:[Ss]*'
				)
			);
		});

		it("should error if directory specified by '[assets]' configuration key does not exist", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "./index.js",
				assets: {
					directory: "abc",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			await expect(runWrangler("dev")).rejects.toThrow(
				new RegExp(
					'^The directory specified by the "assets.directory" field in your configuration file does not exist:[Ss]*'
				)
			);
		});

		it("should error with a clear error message if the path specified by '--assets' command line argument is a file, not a directory", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "./index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			fs.writeFileSync("abc", "");
			await expect(runWrangler("dev --assets abc")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: The path specified by the "--assets" command line argument doesn't point to a directory:
				<cwd>/abc]
			`);
		});

		it("should error with a clear error message if the path specified by '[assets]' configuration key is a file, not a directory", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "./index.js",
				assets: {
					directory: "abc",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			fs.writeFileSync("abc", "");
			await expect(runWrangler("dev")).rejects
				.toThrowErrorMatchingInlineSnapshot(`
				[Error: The path specified by the "assets.directory" field in your configuration file doesn't point to a directory:
				<cwd>/abc]
			`);
		});
	});

	describe("service bindings", () => {
		it("should warn when using service bindings", async ({ expect }) => {
			writeWranglerConfig({
				services: [
					{ binding: "WorkerA", service: "A" },
					{ binding: "WorkerB", service: "B", environment: "staging" },
				],
			});
			fs.writeFileSync("index.js", `export default {};`);
			await runWranglerUntilConfig("dev index.js");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Your Worker has access to the following bindings:
				Binding              Resource      Mode
				env.WorkerA (A)      Worker        local [not connected]
				env.WorkerB (B)      Worker        local [not connected]

				"
			`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should show self-bindings as connected", async ({ expect }) => {
			writeWranglerConfig({
				name: "my-worker",
				services: [
					{ binding: "SELF", service: "my-worker" },
					{
						binding: "NAMED",
						service: "my-worker",
						entrypoint: "MyEntrypoint",
					},
				],
			});
			fs.writeFileSync("index.js", `export default {};`);
			await runWranglerUntilConfig("dev index.js");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Your Worker has access to the following bindings:
				Binding                                 Resource      Mode
				env.SELF (my-worker)                    Worker        local [connected]
				env.NAMED (my-worker#MyEntrypoint)      Worker        local [connected]

				"
			`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});
	});

	describe("hyperdrive bindings", () => {
		it("should report a `remote: true` Hyperdrive binding as remote", async ({
			expect,
		}) => {
			writeWranglerConfig({
				hyperdrive: [
					{
						binding: "HYPERDRIVE_REMOTE",
						id: "remote-id",
						remote: true,
					},
					{
						binding: "HYPERDRIVE_LOCAL",
						id: "local-id",
						localConnectionString:
							"postgres://user:pass@localhost:5432/database",
					},
				],
			});
			fs.writeFileSync("index.js", `export default {};`);
			await runWranglerUntilConfig("dev index.js");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Your Worker has access to the following bindings:
				Binding                                Resource               Mode
				env.HYPERDRIVE_REMOTE (remote-id)      Hyperdrive Config      remote
				env.HYPERDRIVE_LOCAL (local-id)        Hyperdrive Config      local

				"
			`);
		});
	});

	describe("print bindings", () => {
		it("should print bindings", async ({ expect }) => {
			writeWranglerConfig({
				services: [
					{ binding: "WorkerA", service: "A" },
					{ binding: "WorkerB", service: "B", environment: "staging" },
				],
			});
			fs.writeFileSync("index.js", `export default {};`);
			await runWranglerUntilConfig("dev index.js");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Your Worker has access to the following bindings:
				Binding              Resource      Mode
				env.WorkerA (A)      Worker        local [not connected]
				env.WorkerB (B)      Worker        local [not connected]

				"
			`);
			expect(std.warn).toMatchInlineSnapshot(`""`);
		});

		it("should mask vars that were overriden in .dev.vars", async ({
			expect,
		}) => {
			writeWranglerConfig({
				vars: {
					variable: 123,
					overriden: "original values",
				},
			});
			fs.writeFileSync(
				".dev.vars",
				`
        SECRET = "A secret"
        overriden = "overriden value"
      `
			);
			fs.writeFileSync("index.js", `export default {};`);
			await runWranglerUntilConfig("dev index.js");
			expect(std.out).toMatchInlineSnapshot(`
				"
				 ⛅️ wrangler x.x.x
				──────────────────
				Using secrets defined in .dev.vars
				Your Worker has access to the following bindings:
				Binding                         Resource                  Mode
				env.variable (123)              Environment Variable      local
				env.overriden ("(hidden)")      Secret                    local
				env.SECRET ("(hidden)")         Secret                    local

				"
			`);
		});
	});

	describe("`browser run binding", () => {
		it("should not show error when running locally", async ({ expect }) => {
			writeWranglerConfig({
				browser: {
					binding: "MYBROWSER",
				},
			});
			fs.writeFileSync("index.js", `export default {};`);

			await expect(
				runWrangler("dev index.js")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Bailing early in tests]`
			);
		});
	});

	it("should error helpfully if pages_build_output_dir is set", async ({
		expect,
	}) => {
		writeWranglerConfig({ pages_build_output_dir: "dist", name: "test" });
		await expect(runWrangler("dev")).rejects.toThrowErrorMatchingInlineSnapshot(
			`
			[Error: It looks like you've run a Workers-specific command in a Pages project.
			For Pages, please run \`wrangler pages dev\` instead.]
		`
		);
	});

	describe("containers", () => {
		beforeEach(() => {
			// Clear logger.once history between tests to ensure test isolation.
			// Without this, warnings logged via logger.once.warn() in one test
			// would be suppressed in subsequent tests since they track logged
			// messages globally across the test process.
			logger.clearHistory();
		});

		const containerConfig = {
			main: "index.js",
			compatibility_date: "2024-01-01",
			containers: [
				{
					class_name: "ContainerClass",
					image: "./Dockerfile",
				},
			],
			durable_objects: {
				bindings: [
					{
						name: "ContainerClass",
						class_name: "ContainerClass",
					},
				],
			},
			migrations: [
				{
					tag: "v1",
					new_sqlite_classes: ["ContainerClass"],
				},
			],
		};
		it("should warn when run in remote mode with (enabled) containers", async ({
			expect,
		}) => {
			writeWranglerConfig(containerConfig);
			fs.writeFileSync("Dockerfile", `FROM ubuntu`);

			fs.writeFileSync("index.js", `export default {};`);

			await expect(
				runWrangler("dev --remote")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Bailing early in tests]`
			);

			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mContainers are only supported in local mode, to suppress this warning set \`dev.enable_containers\` to \`false\` or pass \`--enable-containers=false\` to the \`wrangler dev\` command[0m


				[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mSQLite in Durable Objects is only supported in local mode.[0m

				"
			`);
		});

		it("should warn in remote mode with named-image containers", async ({
			expect,
		}) => {
			writeWranglerConfig({
				...containerConfig,
				containers: [
					{
						name: "managed-container",
						class_name: "ContainerClass",
						scheduling_policy: "durable_object",
						images: { app: { dockerfile: "./Dockerfile" } },
					},
				],
			});
			fs.writeFileSync("Dockerfile", `FROM ubuntu`);
			fs.writeFileSync("index.js", `export default {};`);

			await expect(
				runWrangler("dev --remote")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Bailing early in tests]`
			);

			expect(std.warn).toContain("Containers are only supported in local mode");
		});

		it("should not warn when run in remote mode with disabled containers", async ({
			expect,
		}) => {
			fs.writeFileSync("Dockerfile", `FROM ubuntu`);

			writeWranglerConfig({
				...containerConfig,
				dev: {
					enable_containers: false,
				},
			});
			fs.writeFileSync("index.js", `export default {};`);

			await expect(
				runWrangler("dev --remote")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: Bailing early in tests]`
			);

			expect(std.warn).toMatchInlineSnapshot(`
				"[33m▲ [43;33m[[43;30mWARNING[43;33m][0m [1mSQLite in Durable Objects is only supported in local mode.[0m

				"
			`);
		});
	});

	describe("generate types", () => {
		it("should default `generate_types` to `false`", async ({ expect }) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.generateTypes).toBe(false);
		});

		it("should set `generate_types` to `true` when `--types` flag is passed", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --types");
			expect(config.input.dev?.generateTypes).toBe(true);
		});

		it("should set `generate_types` to `true` when `--types=true` is passed", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --types=true");
			expect(config.input.dev?.generateTypes).toBe(true);
		});

		it("should set `generate_types` to `false` when `--types=false` is passed", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --types=false");
			expect(config.input.dev?.generateTypes).toBe(false);
		});

		it("should read `dev.generate_types` from wrangler config file", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					generate_types: true,
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.dev.generateTypes).toBe(true);
		});

		it("should allow `--types` flag to override `dev.generate_types` from config", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					generate_types: false,
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --types");
			expect(config.input.dev?.generateTypes).toBe(true);
		});

		it("should allow `--types=false` to override `dev.generate_types` from config", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				dev: {
					generate_types: true,
				},
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --types=false");
			expect(config.input.dev?.generateTypes).toBe(false);
		});

		describe("type file regeneration", () => {
			let generateRuntimeTypesSpy: MockInstance;

			beforeEach(() => {
				generateRuntimeTypesSpy = vi
					.spyOn(generateRuntime, "generateRuntimeTypes")
					.mockResolvedValue({
						runtimeHeader: "// Runtime types generated with workerd@mocked",
						runtimeTypes: "<mocked runtime types>",
					});
			});

			afterEach(() => {
				generateRuntimeTypesSpy.mockRestore();
			});

			function writeOutdatedTypesFile(): void {
				fs.writeFileSync(
					DEFAULT_WORKERS_TYPES_FILE_PATH,
					dedent`
						/* eslint-disable */
						// Generated by Wrangler by running \`wrangler types\` (hash: old-hash-value)
						// Runtime types generated with workerd@0.0.0 2024-01-01
						interface __BaseEnv_Env {
							OLD_VAR: "old value";
						}
						declare namespace Cloudflare {
							interface Env extends __BaseEnv_Env {}
						}
						interface Env extends __BaseEnv_Env {}
					`
				);
			}

			it("should warn about out of date types when `--types` is not set", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.ts",
					vars: { NEW_VAR: "new value" },
				});
				fs.writeFileSync("index.ts", `export default {};`);
				writeOutdatedTypesFile();

				await runWranglerUntilConfig("dev");

				expect(generateRuntimeTypesSpy).not.toHaveBeenCalled();
				expect(std.out).toContain(
					"Your types might be out of date. Re-run `wrangler types` to ensure your types are correct."
				);

				const typesContent = fs.readFileSync(
					DEFAULT_WORKERS_TYPES_FILE_PATH,
					"utf-8"
				);
				expect(typesContent).toContain("old-hash-value");
				expect(typesContent).toContain("OLD_VAR");
			});

			it("should warn about out of date types when `dev.generate_types` is `false` in config", async ({
				expect,
			}) => {
				writeWranglerConfig({
					dev: {
						generate_types: false,
					},
					main: "index.ts",
					vars: { NEW_VAR: "new value" },
				});
				fs.writeFileSync("index.ts", `export default {};`);
				writeOutdatedTypesFile();

				await runWranglerUntilConfig("dev");

				expect(generateRuntimeTypesSpy).not.toHaveBeenCalled();
				expect(std.out).toContain(
					"Your types might be out of date. Re-run `wrangler types` to ensure your types are correct."
				);

				const typesContent = fs.readFileSync(
					"./worker-configuration.d.ts",
					"utf-8"
				);
				expect(typesContent).toContain("old-hash-value");
			});

			it("should regenerate types when `--types` flag is set and types are out of date", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.ts",
					vars: { NEW_VAR: "new value" },
				});
				fs.writeFileSync("index.ts", `export default {};`);
				writeOutdatedTypesFile();

				await runWranglerUntilConfig("dev --types");

				expect(generateRuntimeTypesSpy).toHaveBeenCalled();
				expect(std.out).toContain(
					"Your types looked out of date. We've re-run `wrangler types` for you and updated ./worker-configuration.d.ts"
				);

				const typesContent = fs.readFileSync(
					DEFAULT_WORKERS_TYPES_FILE_PATH,
					"utf-8"
				);
				expect(typesContent).not.toContain("old-hash-value");
				expect(typesContent).toContain("NEW_VAR");
				expect(typesContent).toContain("<mocked runtime types>");
			});

			it("should regenerate types when `dev.generate_types` is `true` in config and types are out of date", async ({
				expect,
			}) => {
				writeWranglerConfig({
					dev: {
						generate_types: true,
					},
					main: "index.ts",
					vars: { NEW_VAR: "new value" },
				});
				fs.writeFileSync("index.ts", `export default {};`);
				writeOutdatedTypesFile();

				await runWranglerUntilConfig("dev");

				expect(generateRuntimeTypesSpy).toHaveBeenCalled();
				expect(std.out).toContain(
					"Your types looked out of date. We've re-run `wrangler types` for you and updated ./worker-configuration.d.ts"
				);

				const typesContent = fs.readFileSync(
					DEFAULT_WORKERS_TYPES_FILE_PATH,
					"utf-8"
				);
				expect(typesContent).not.toContain("old-hash-value");
				expect(typesContent).toContain("NEW_VAR");
				expect(typesContent).toContain("// Begin runtime types");
				expect(typesContent).toContain("/* eslint-disable */");
			});

			it("should not warn about types if the types file does not exist", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.ts",
					vars: { NEW_VAR: "new value" },
				});
				fs.writeFileSync("index.ts", `export default {};`);

				// No types file exists

				await runWranglerUntilConfig("dev");

				expect(generateRuntimeTypesSpy).not.toHaveBeenCalled();
				expect(std.out).not.toContain("types might be out of date");
				expect(std.out).not.toContain("types looked out of date");
			});

			it("should not regenerate types when types file is up to date", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.ts",
					vars: { EXISTING_VAR: "existing value" },
				});
				fs.writeFileSync("index.ts", `export default {};`);

				generateRuntimeTypesSpy.mockRestore();

				await runWrangler("types");

				expect(fs.existsSync(DEFAULT_WORKERS_TYPES_FILE_PATH)).toBe(true);

				await runWranglerUntilConfig("dev --types");

				expect(generateRuntimeTypesSpy).not.toHaveBeenCalled();
				expect(std.out).not.toContain("types might be out of date");
				expect(std.out).not.toContain("types looked out of date");
			});

			it("should not warn about up to date types with CRLF line endings", async ({
				expect,
			}) => {
				writeWranglerConfig({
					main: "index.ts",
					vars: { EXISTING_VAR: "existing value" },
				});
				fs.writeFileSync("index.ts", `export default {};`);

				generateRuntimeTypesSpy.mockRestore();

				await runWrangler("types");

				// Simulate a checkout with `core.autocrlf=true` (the Git for Windows default)
				const typesContent = fs.readFileSync(
					DEFAULT_WORKERS_TYPES_FILE_PATH,
					"utf-8"
				);
				fs.writeFileSync(
					DEFAULT_WORKERS_TYPES_FILE_PATH,
					typesContent.replace(/\n/g, "\r\n")
				);

				await runWranglerUntilConfig("dev");

				expect(std.out).not.toContain("types might be out of date");
			});
		});
	});

	describe("tunnel", () => {
		it("should pass --tunnel flag through to dev config", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				compatibility_date: "2024-01-01",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev --tunnel");
			expect(config.input.dev?.tunnel).toEqual({
				enabled: true,
				name: undefined,
				allowedMail: undefined,
			});
		});

		it("should pass --tunnel-name with --tunnel through to dev config", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				compatibility_date: "2024-01-01",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig(
				"dev --tunnel --tunnel-name=my-tunnel"
			);
			expect(config.input.dev?.tunnel).toEqual({
				enabled: true,
				name: "my-tunnel",
				allowedMail: undefined,
			});
		});

		it("should reject --tunnel-allowed-mail with --tunnel-name", async ({
			expect,
		}) => {
			await expect(
				runWrangler(
					"dev --tunnel --tunnel-name=my-tunnel --tunnel-allowed-mail=alice@example.com"
				)
			).rejects.toThrow(
				"--tunnel-allowed-mail is only supported for Quick Tunnels"
			);
		});

		it("should allow --tunnel-allowed-mail without enabling tunnel", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				compatibility_date: "2024-01-01",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig(
				"dev --tunnel-allowed-mail=alice@example.com"
			);
			expect(config.input.dev?.tunnel).toEqual({
				enabled: false,
				name: undefined,
				allowedMail: ["alice@example.com"],
			});
		});

		it("should allow --tunnel-name without enabling tunnel", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				compatibility_date: "2024-01-01",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig(
				"dev --tunnel-name=my-tunnel"
			);
			expect(config.input.dev?.tunnel).toEqual({
				enabled: false,
				name: "my-tunnel",
				allowedMail: undefined,
			});
		});

		it("should default tunnel to undefined when not specified", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				compatibility_date: "2024-01-01",
			});
			fs.writeFileSync("index.js", `export default {};`);
			const config = await runWranglerUntilConfig("dev");
			expect(config.input.dev?.tunnel).toEqual({
				enabled: false,
				name: undefined,
				allowedMail: undefined,
			});
		});

		it("should error when --tunnel and --remote are both specified", async ({
			expect,
		}) => {
			writeWranglerConfig({
				main: "index.js",
				compatibility_date: "2024-01-01",
			});
			fs.writeFileSync("index.js", `export default {};`);
			await expect(
				runWrangler("dev --tunnel --remote")
			).rejects.toThrowErrorMatchingInlineSnapshot(
				`[Error: --tunnel cannot be used with --remote. Tunnels expose your local dev server to the internet, which is only applicable in local mode. Remove --remote to use --tunnel, or remove --tunnel to use --remote.]`
			);
		});
	});

	describe("multi-worker mode", () => {
		it("should pass --env to auxiliary workers", async ({ expect }) => {
			writeWranglerConfig(
				{
					name: "primary",
					main: "primary.js",
					compatibility_date: "2024-01-01",
					env: {
						dev: {
							name: "primary-dev",
						},
					},
				},
				"wrangler.primary.jsonc"
			);
			writeWranglerConfig(
				{
					name: "auxiliary",
					main: "auxiliary.js",
					compatibility_date: "2024-01-01",
					env: {
						dev: {
							name: "auxiliary-dev",
						},
					},
				},
				"wrangler.auxiliary.jsonc"
			);
			fs.writeFileSync("primary.js", `export default {};`);
			fs.writeFileSync("auxiliary.js", `export default {};`);

			let setCallCount = 0;
			setSpy.mockImplementation(async () => {
				setCallCount++;
				if (setCallCount >= 2) {
					throw new FatalError("Bailing early in tests", {
						telemetryMessage: false,
					});
				}
				return undefined;
			});
			spy.mockImplementation(() => {});

			try {
				await runWrangler(
					"dev -c wrangler.primary.jsonc -c wrangler.auxiliary.jsonc --env=dev"
				);
			} catch {
				// Expected to throw after second set call
			}

			expect(setSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
			const primaryInput = setSpy.mock.calls[0][0] as StartDevWorkerInput;
			const auxiliaryInput = setSpy.mock.calls[1][0] as StartDevWorkerInput;

			expect(primaryInput.env).toBe("dev");
			expect(auxiliaryInput.env).toBe("dev");
		});
	});
});

function mockGetZones(
	expect: ExpectStatic,
	domain: string,
	zones: { id: string }[] = []
) {
	msw.use(
		http.get("*/zones", ({ request }) => {
			const url = new URL(request.url);

			expect(url.searchParams.get("name")).toEqual(domain);

			return HttpResponse.json(
				{
					success: true,
					errors: [],
					messages: [],
					result: zones,
				},
				{ status: 200 }
			);
		})
	);
}
