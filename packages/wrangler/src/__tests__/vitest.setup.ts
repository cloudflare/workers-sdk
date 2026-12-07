import { PassThrough } from "node:stream";
import { initDeployHelpersContext } from "@cloudflare/deploy-helpers/context";
import { clearOutputFilePath } from "@cloudflare/workers-utils";
import chalk from "chalk";
import { passthrough } from "msw";
import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";
import {
	fetchKVGetValue,
	fetchResult,
	fetchListResult,
	fetchPagedListResult,
} from "../cfetch";
import { confirm, prompt, select } from "../dialogs";
import { logger } from "../logger";
import { msw } from "./helpers/msw";

//turn off chalk for tests due to inconsistencies between operating systems
chalk.level = 0;

initDeployHelpersContext({
	logger,
	fetchResult,
	fetchListResult,
	fetchPagedListResult,
	fetchKVGetValue,
	confirm,
	prompt,
	select,
});

// In general we don't want the ConfigController to watch the config files
// as this tends to make the tests flaky.
// eslint-disable-next-line turbo/no-undeclared-env-vars -- Test-only env var to prevent flaky config file watching
process.env.WRANGLER_CI_DISABLE_CONFIG_WATCHING = "true";

/**
 * The relative path between the bundled code and the Wrangler package.
 * This is used as a reliable way to compute paths relative to the Wrangler package
 * in the source files, rather than relying upon `__dirname` which can change depending
 * on whether the source files have been bundled and the location of the outdir.
 *
 * This is exposed in the source via the `getBasePath()` function, which should be used
 * in place of `__dirname` and similar Node.js constants.
 */
(
	global as unknown as { __RELATIVE_PACKAGE_PATH__: string }
).__RELATIVE_PACKAGE_PATH__ = "..";

// Test files in the "shared" project (see `vitest.config.mts`) run with
// `isolate: false`, so one worker runs many files and keeps their modules
// cached. Vitest still re-imports this setup file for each of those files, which
// re-registers every `vi.mock()` below. The helpers here keep that equivalent
// to running each file in a fresh worker.
type MockFactory = Extract<
	NonNullable<Parameters<typeof vi.mock>[1]>,
	(...args: never[]) => unknown
>;
const {
	getMockCliStreams,
	reapplyRestoredSpies,
	resetMockCliStreams,
	reuseMockAcrossFiles,
	stubWithSpies,
} = vi.hoisted(() => {
	// Module state here would be lost when this file is re-imported, so state
	// that must outlive a single test file is kept on `globalThis`.
	const workerState = globalThis as {
		__wranglerTestCliStreams?: { stderr: PassThrough; stdout: PassThrough };
		__wranglerTestMocks?: Map<string, ReturnType<MockFactory>>;
		__wranglerTestSpyStubs?: Set<() => void>;
	};
	const mocks = (workerState.__wranglerTestMocks ??= new Map());
	const spyStubs = (workerState.__wranglerTestSpyStubs ??= new Set());
	return {
		/**
		 * Return the streams behind the mocked
		 * `@cloudflare/cli-shared-helpers/streams` for the current test file.
		 */
		getMockCliStreams() {
			return (workerState.__wranglerTestCliStreams ??= {
				stderr: new PassThrough(),
				stdout: new PassThrough(),
			});
		},
		/** Re-apply every spy registered with `stubWithSpies()`. */
		reapplyRestoredSpies() {
			for (const apply of spyStubs) {
				apply();
			}
		},
		/**
		 * Discard the mocked CLI streams, so that output buffered by an earlier
		 * test file is not read by the next one.
		 */
		resetMockCliStreams() {
			workerState.__wranglerTestCliStreams = undefined;
		},
		/**
		 * Wrap a `vi.mock()` factory so that it runs once per worker.
		 *
		 * A re-registered factory would hand modules imported by a later file a
		 * new mock, while modules cached from earlier files keep the old one
		 * (e.g. `dialogs.ts` and `helpers/mock-dialogs.ts` would see different
		 * `prompts` mocks).
		 *
		 * @param id A key unique to the mocked module.
		 * @param factory The `vi.mock()` factory.
		 * @returns A factory that returns the first result for every call.
		 */
		reuseMockAcrossFiles(id: string, factory: MockFactory): MockFactory {
			return (importOriginal) => {
				let mocked = mocks.get(id);
				if (mocked === undefined) {
					mocked = factory(importOriginal);
					mocks.set(id, mocked);
				}
				return mocked;
			};
		},
		/**
		 * Apply spies now and again at the start of every later test file,
		 * because Vitest restores `vi.spyOn()` spies after each file.
		 *
		 * @param apply Creates the spies.
		 */
		stubWithSpies(apply: () => void) {
			apply();
			spyStubs.add(apply);
		},
	};
});

vi.mock(
	"ansi-escapes",
	reuseMockAcrossFiles("ansi-escapes", () => {
		return {
			__esModule: true,
			default: vi.fn(async (options) => options.port),
		};
	})
);

// Mock out getPort since we don't actually care about what ports are open in unit tests.
vi.mock(
	"get-port",
	reuseMockAcrossFiles("get-port", async (importOriginal) => {
		const getPort = await importOriginal<typeof import("get-port")>();
		return {
			__esModule: true,
			default: vi.fn(getPort.default),
			portNumbers: getPort.portNumbers,
		};
	})
);

vi.mock(
	"child_process",
	reuseMockAcrossFiles("child_process", async (importOriginal) => {
		const cp = await importOriginal<typeof import("child_process")>();
		return {
			...cp,
			default: cp,
			spawnSync: vi.fn((binary, ...args) => {
				if (binary === "cloudflared") {
					return { error: true };
				}
				return cp.spawnSync(binary, ...args);
			}),
		};
	})
);

vi.mock(
	"os",
	reuseMockAcrossFiles("os", async (importOriginal) => {
		const os = await importOriginal<typeof import("os")>();
		function homedir() {
			// Let's just grab the HOME env var and then we can override that in tests
			return (process.env as Record<string, string>).HOME;
		}
		return {
			...os,
			default: { ...os, homedir },
			homedir,
		};
	})
);

vi.mock(
	"log-update",
	reuseMockAcrossFiles("log-update", () => {
		const fn = function (..._: string[]) {};
		fn["clear"] = () => {};
		fn["done"] = () => {};
		fn["createLogUpdate"] = () => fn;
		return fn;
	})
);

vi.mock(
	"undici",
	reuseMockAcrossFiles("undici", async (importOriginal) => {
		return {
			...(await importOriginal<typeof import("undici")>()),
			/**
			 * Why do we have this hacky mock?
			 *
			 * MSW intercepts requests made via globalThis.fetch but not undici.fetch.
			 * Since Wrangler imports fetch, FormData, Headers, Request, and Response from undici,
			 * we need to replace them with their global equivalents so MSW can intercept and
			 * properly handle requests (including parsing FormData bodies).
			 *
			 * We use getters so that we always get the up-to-date mocked versions that MSW provides.
			 */
			get fetch() {
				return globalThis.fetch;
			},
			get FormData() {
				return globalThis.FormData;
			},
			get Headers() {
				return globalThis.Headers;
			},
			get Request() {
				return globalThis.Request;
			},
			get Response() {
				return globalThis.Response;
			},
		};
	})
);

vi.mock(
	"../package-manager",
	reuseMockAcrossFiles("../package-manager", async (importOriginal) => {
		const original =
			await importOriginal<typeof import("../package-manager")>();
		const mocked = Object.fromEntries(
			Object.entries(original).map(([key, value]) => {
				if (typeof value === "function") {
					// We want to mock all the functions in the module
					return [key, vi.fn()];
				}
				// Non-function values (such as the constants for the package managers) should not be mocked
				return [key, value];
			})
		);
		return mocked;
	})
);

vi.mock(
	"../update-check",
	reuseMockAcrossFiles("../update-check", async (importOriginal) => {
		const mod = await importOriginal<typeof import("../update-check")>();
		return {
			...mod,
			updateCheck: vi.fn(async () => ({ status: "up-to-date" })),
		};
	})
);

// Start every test file from the same process-wide state, as if it ran in a
// fresh worker: earlier files in a shared (`isolate: false`) worker may have
// overridden mock implementations, logger settings or memoised configuration.
// Mocks defined above use `vi.fn(impl)` so that resetting them restores their
// default behaviour. Under isolation this is effectively a no-op.
vi.useRealTimers();
vi.resetAllMocks();
reapplyRestoredSpies();
resetMockCliStreams();
logger.resetLoggerLevel();
logger.clearHistory();
logger.columns = process.stdout.columns;
clearOutputFilePath();
const testFileWorkerState = globalThis as { __wranglerTestFileCount?: number };
testFileWorkerState.__wranglerTestFileCount =
	(testFileWorkerState.__wranglerTestFileCount ?? 0) + 1;
if (testFileWorkerState.__wranglerTestFileCount > 1) {
	// `fillOpenAPIConfiguration()` memoises the account-specific API base URL
	// for the process lifetime. Only reset it when an earlier file in this
	// worker could have set it, so isolated files don't pay for the import.
	const { OpenAPI } = await import("@cloudflare/containers-shared");
	OpenAPI.BASE = "";
	OpenAPI.CREDENTIALS = "include";
	OpenAPI.HEADERS = undefined;
	OpenAPI.LOGGER = undefined;
}

// `afterEach` below only removes variables added during a test. Also undo
// changes made outside tests (e.g. in `beforeAll`) so they can't leak into
// later files that share this worker.
const envAtFileStart = { ...process.env };
afterAll(() => {
	// `unstubEnvs` and `unstubGlobals` undo stubs before each test, not after,
	// so the last test's stubs would otherwise be undone in the next file. That
	// restores whatever value the variable had when it was stubbed, such as the
	// `some-account-id` that `mockAccountId()` assigns directly.
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	for (const key of Object.keys(process.env)) {
		if (!(key in envAtFileStart)) {
			delete process.env[key];
		}
	}
	Object.assign(process.env, envAtFileStart);
});

beforeAll(() => {
	msw.listen({
		onUnhandledRequest: (request) => {
			const { hostname, href } = new URL(request.url);
			const localHostnames = ["localhost", "127.0.0.1"]; // TODO: add other local hostnames if you need them
			if (localHostnames.includes(hostname)) {
				return passthrough();
			}

			throw new Error(
				`No mock found for ${request.method} ${href}
				`
			);
		},
	});
});
afterEach(() => {
	msw.restoreHandlers();
	msw.resetHandlers();
});
afterAll(() => msw.close());

// Partial-mock `@cloudflare/workers-utils`, leaving every other export intact.
//
// 1. `openInBrowser` → a spy, so tests never actually open a browser. Used both
//    by wrangler's own consumers (docs, pipelines, browser-rendering, hotkeys)
//    and by the OAuth flow in `@cloudflare/workers-auth`; the OAuth harness
//    (`mock-oauth-flow.ts`) and the browser tests drive it via `mockImplementation`.
//
// 2. `isNonInteractiveOrCI` / `isCI` → their CI flag is read from the mockable
//    `ci-info` below. These live in workers-utils and read `ci-info`, but
//    workers-utils (and the bundled `@cloudflare/workers-auth` /
//    `@cloudflare/deploy-helpers`, which import these directly from it) is
//    consumed here as a *bundled* distributable, so its inlined `ci-info`
//    copy is a separate, unmockable instance that reads the real environment —
//    in CI that defaults `isNonInteractiveOrCI()` to `true`, silently flipping
//    every prompt to non-interactive. Overriding these two exports (reusing the
//    real `isInteractive` for the TTY half) lets the existing
//    `vi.mocked(ci).isCI = ...` convention keep controlling CI-gated behaviour
//    for every consumer — wrangler source *and* the bundled workers-auth /
//    deploy-helpers (since `@cloudflare/*` is external in their bundles).
vi.mock(
	"@cloudflare/workers-utils",
	reuseMockAcrossFiles("@cloudflare/workers-utils", async (importOriginal) => {
		const actual =
			await importOriginal<typeof import("@cloudflare/workers-utils")>();
		// The mocked `ci-info` default export is a stable object that tests mutate
		// in place (`vi.mocked(ci).isCI = true`), so reading `isCI` at call time
		// reflects each test's override.
		const ci = (await import("ci-info")).default;
		return {
			...actual,
			openInBrowser: vi.fn(),
			isNonInteractiveOrCI: () => !actual.isInteractive() || ci.isCI,
			isCI: () => ci.isCI,
		};
	})
);

// The OAuth authorize URL contains a random `state` and PKCE `code_challenge`
// on every run. Rather than mocking the URL builder, we let the real
// `generateAuthUrl` run and scrub those two values in `normalizeString()` so
// snapshots stay deterministic.

// Mock `ci-info` globally so tests run with CI detection disabled by default.
//
// IMPORTANT: only the default import (`import ci from "ci-info"`) can be controlled
// by vi.mocked(ci).isCI = true. Named imports (`import { isCI } from "ci-info"`)
// bind to the factory return value and cannot be reassigned — an ESLint rule in
// eslint.config.mjs enforces this.
vi.mock(
	"ci-info",
	reuseMockAcrossFiles("ci-info", () => ({
		default: {
			isCI: false,
			CLOUDFLARE_PAGES: false,
			CLOUDFLARE_WORKERS: false,
		},
		isCI: false,
		CLOUDFLARE_PAGES: false,
		CLOUDFLARE_WORKERS: false,
	}))
);

// Reset `ci-info` mock after every test so individual overrides
// (e.g. `vi.mocked(ci).isCI = true`) don't leak between tests.
const _ci = await import("ci-info");
afterEach(() => {
	vi.mocked(_ci.default).isCI = false;
	vi.mocked(_ci.default).CLOUDFLARE_PAGES = false;
	vi.mocked(_ci.default).CLOUDFLARE_WORKERS = false;
});

// Mock `detectAgent` globally so AI-agent detection is disabled by default,
// regardless of the environment the tests run in (e.g. inside an AI agent shell
// such as Claude Code or Cursor, where the relevant env vars would otherwise be
// present). This keeps agent-gated behaviour (e.g. the Pages-to-Workers delegation)
// deterministically off. Tests that need to exercise agent behaviour mock
// `../utils/detect-agent` themselves, which takes precedence.
vi.mock(
	"../utils/detect-agent",
	reuseMockAcrossFiles("../utils/detect-agent", () => ({
		detectAgent: vi.fn(() => ({
			isAgent: false,
			id: null,
		})),
	}))
);

vi.mock(
	"../metrics/metrics-config",
	reuseMockAcrossFiles("../metrics/metrics-config", async (importOriginal) => {
		const realModule =
			await importOriginal<typeof import("../metrics/metrics-config")>();
		stubWithSpies(() => {
			vi.spyOn(realModule, "getMetricsConfig").mockImplementation(() => ({
				enabled: false,
				deviceId: "mock-device",
				userId: undefined,
			}));
		});
		return realModule;
	})
);

vi.mock(
	"../agents-skills-install",
	reuseMockAcrossFiles("../agents-skills-install", async (importOriginal) => {
		const realModule =
			await importOriginal<typeof import("../agents-skills-install")>();
		// Spy on the real module in place rather than returning a copy: this
		// module and `metrics-dispatcher.ts` import each other, so the dispatcher
		// binds to the real module while `importOriginal()` is still evaluating.
		stubWithSpies(() => {
			vi.spyOn(realModule, "runSkillsInstallFlow").mockResolvedValue(false);
			vi.spyOn(realModule, "runSkillsUpdateFlow").mockResolvedValue(undefined);
			vi.spyOn(
				realModule,
				"telemetryCurrentAgentSkillsInstalled"
			).mockReturnValue(Promise.resolve(null));
		});
		return realModule;
	})
);

vi.mock(
	"prompts",
	reuseMockAcrossFiles("prompts", () => {
		return {
			__esModule: true,
			default: vi.fn((...args) => {
				throw new Error(
					`Unexpected call to \`prompts("${JSON.stringify(
						args
					)}")\`.\nYou should use \`mockConfirm()/mockSelect()/mockPrompt()\` to mock calls to \`confirm()\` with expectations.`
				);
			}),
		};
	})
);

vi.mock(
	"tinyexec",
	reuseMockAcrossFiles("tinyexec", async (importOriginal) => {
		const realModule = await importOriginal<typeof import("tinyexec")>();
		// `x()` returns an `ExecProcess`: a thenable that also exposes the spawned
		// process. Mimic enough of that shape that callers which reach for `.process`
		// or `.pid` behave the same way they would for a real (already exited)
		// command.
		const mockResult = () =>
			Object.assign(Promise.resolve({ stdout: "", stderr: "", exitCode: 0 }), {
				process: undefined,
				pid: undefined,
				exitCode: 0,
				killed: false,
				aborted: false,
				kill: () => false,
			});
		return {
			...realModule,
			x: vi.fn((...args: Parameters<typeof realModule.x>) => {
				return args[0] === "mockpm" ? mockResult() : realModule.x(...args);
			}),
		};
	})
);

// Vitest 4's vi.unstubAllEnvs() does not reliably clean up process.env
// Track env keys before each test and remove additions afterward.
let envKeysBefore: Set<string>;
beforeEach(() => {
	envKeysBefore = new Set(Object.keys(process.env));
});
afterEach(() => {
	for (const key of Object.keys(process.env)) {
		if (!envKeysBefore.has(key)) {
			delete process.env[key];
		}
	}
	vi.clearAllMocks();
});

vi.mock(
	"@cloudflare/cli-shared-helpers/streams",
	reuseMockAcrossFiles("@cloudflare/cli-shared-helpers/streams", () => {
		// Getters so that every importer sees the streams for the current test
		// file, which are replaced per file below.
		return {
			__esModule: true,
			get stdout() {
				return getMockCliStreams().stdout;
			},
			get stderr() {
				return getMockCliStreams().stderr;
			},
		};
	})
);

vi.mock(
	"../../package.json",
	reuseMockAcrossFiles("../../package.json", () => {
		return {
			version: "x.x.x",
		};
	})
);

// Disable subdomain mixed state check for tests (specific test will enable it).
beforeEach(() => {
	vi.stubEnv("WRANGLER_DISABLE_SUBDOMAIN_MIXED_STATE_CHECK", "true");
});
