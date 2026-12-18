import assert from "node:assert";
import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as vm from "node:vm";
import defines from "__VITEST_POOL_WORKERS_DEFINES";
import {
	createWorkerEntrypointWrapper,
	maybeHandleRunRequest,
	registerHandlerAndGlobalWaitUntil,
	runInRunnerObject,
} from "cloudflare:test-internal";
import { DurableObject } from "cloudflare:workers";
import * as devalue from "devalue";
// Using relative path here to ensure `esbuild` bundles it
import {
	structuredSerializableReducers,
	structuredSerializableRevivers,
} from "../../../miniflare/src/workers/core/devalue";
import { markCreateRequireUrl } from "../shared/module-path";
import type { Session } from "node:inspector/promises";

type CreateRequire = (url: string) => (specifier: string) => unknown;

interface InlinedModule {
	id: string;
	file?: string;
}

type RunInlinedModule = (
	context: unknown,
	code: string,
	module: InlinedModule
) => unknown;

interface ModuleEvaluator {
	createRequire?: CreateRequire;
	runInlinedModule?: RunInlinedModule;
	options?: { moduleExecutionInfo?: Map<string, unknown> };
}

function structuredSerializableStringify(value: unknown): string {
	return devalue.stringify(value, structuredSerializableReducers);
}
function structuredSerializableParse(value: string): unknown {
	return devalue.parse(value, structuredSerializableRevivers);
}

// Mock Service Worker needs this — stub with no-op methods since workerd
// doesn't provide BroadcastChannel
globalThis.BroadcastChannel = class {
	constructor(public name: string) {}
	postMessage(_message: unknown) {}
	close() {}
	addEventListener(_type: string, _listener: unknown) {}
	removeEventListener(_type: string, _listener: unknown) {}
	onmessage: ((event: unknown) => void) | null = null;
	onmessageerror: ((event: unknown) => void) | null = null;
} as unknown as typeof BroadcastChannel;

// workerd intentionally throws from `AsyncLocalStorage#disable()`. Vitest 5.1+
// calls it after mock factories finish (to stop a Node.js 22 slowdown), so every
// `vi.mock()` with a factory would fail with "asyncLocalStorage.disable() is not
// implemented". Vitest only calls it once no factory is pending, when the store has
// nothing active to clear, so skipping the call is equivalent. Keep workerd's
// behaviour when a store is active, since ignoring `disable()` there would
// silently leave the store in place.
const originalDisable = AsyncLocalStorage.prototype.disable;
AsyncLocalStorage.prototype.disable = function disable(
	this: AsyncLocalStorage<unknown>
) {
	if (this.getStore() !== undefined) {
		originalDisable.call(this);
	}
};

let cwd: string | undefined;
process.cwd = () => {
	assert(cwd !== undefined, "Expected cwd to be set");
	return cwd;
};

globalThis.__console = console;

// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type -- V8 stack trace API requires Function type for Error.captureStackTrace
function getCallerFileName(of: Function): string | null {
	const originalStackTraceLimit = Error.stackTraceLimit;
	const originalPrepareStackTrace = Error.prepareStackTrace;
	try {
		let fileName: string | null = null;
		Error.stackTraceLimit = 1;
		Error.prepareStackTrace = (_error, callSites) => {
			fileName = callSites[0]?.getFileName();
			return "";
		};
		const error: { stack?: string } = {};
		Error.captureStackTrace(error, of);
		void error.stack; // Access to generate stack trace
		return fileName;
	} finally {
		Error.stackTraceLimit = originalStackTraceLimit;
		Error.prepareStackTrace = originalPrepareStackTrace;
	}
}

const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;

const timeoutPromiseResolves = new Map<unknown, () => void>();
const monkeypatchedSetTimeout = (...args: Parameters<typeof setTimeout>) => {
	const [callback, delay, ...restArgs] = args;
	const callbackName = args[0]?.name ?? "";
	const callerFileName = getCallerFileName(monkeypatchedSetTimeout);
	const fromVitest =
		/\/node_modules\/(\.pnpm\/|\.store\/)?vitest/.test(callerFileName ?? "") ||
		/\/packages\/vitest\/dist/.test(callerFileName ?? "") ||
		/\/node_modules\/(\.pnpm\/|\.store\/)?@voidzero-dev[+/]vite-plus-test/.test(
			callerFileName ?? ""
		);

	// If this `setTimeout()` isn't from Vitest, or has a non-zero delay,
	// just call the original function
	if (!fromVitest || delay) {
		return originalSetTimeout.apply(globalThis, args);
	}

	// HACK: `vitest/dist/vendor/vi.js` attempts to call `setTimeout` when setting
	// up global mocks. Unfortunately, the runner Durable Object's IO context
	// isn't preserved through `import()` so this fails. To get around this, look
	// for the `setTimeout()` call and return a recognisable timeout value that's
	// still `number` typed
	// (https://github.com/sinonjs/fake-timers/blob/c85ef142837afdbc732b0f73fdba30c3bd037965/src/fake-timers-src.js#L154)
	if (callbackName === "NOOP") {
		return -0.5;
	}

	// Make sure `setTimeout()`s from Vitest without delays are `waitUntil()`ed
	// if we're running within an `export default` handler. This ensures all
	// `console.log()`s are displayed, as Vitest uses `setTimeout()` for grouping.
	let promiseResolve: (() => void) | undefined;
	const promise = new Promise<void>((resolve) => {
		promiseResolve = resolve;
	});
	assert(promiseResolve !== undefined);
	registerHandlerAndGlobalWaitUntil(promise);
	const id = originalSetTimeout.call(globalThis, () => {
		promiseResolve?.();
		callback?.(...restArgs);
	});
	timeoutPromiseResolves.set(id, promiseResolve);
	return id;
};
// @ts-expect-error __promisify__ types only required for Node.js
globalThis.setTimeout = monkeypatchedSetTimeout;
// @ts-expect-error overload types not compatible
globalThis.clearTimeout = (...args: Parameters<typeof clearTimeout>) => {
	const id = args[0];
	if (id === -0.5) {
		return;
	}

	// Make sure we resolve any timeout promises we're clearing
	// (e.g. `console.log()`ing twice, the 2nd will clear the timeout set by the
	// first, but we'll still be `waitUntil()`ing on the original `Promise`)
	const maybePromiseResolve = timeoutPromiseResolves.get(id);
	timeoutPromiseResolves.delete(id);
	maybePromiseResolve?.();

	return originalClearTimeout.apply(globalThis, args);
};

function isDifferentIOContextError(e: unknown) {
	return (
		e instanceof Error &&
		e.message.startsWith("Cannot perform I/O on behalf of a different") // "request" or "Durable Object"
	);
}

function isUserConsoleLogResponse(response: unknown): boolean {
	return (
		typeof response === "object" &&
		response !== null &&
		"m" in response &&
		response.m === "onUserConsoleLog"
	);
}

// Module runners whose transport, `createRequire` and `createImportMeta` are
// patched already (see `onModuleRunner` below). Module scope, as a reused
// worker's runner outlives the pool connection of the file that patched it.
const patchedModuleRunners = new WeakSet<object>();

interface SharedWorkModuleRunner {
	cachedModule?: (...args: unknown[]) => Promise<unknown>;
	cachedRequest?: (
		url: string,
		mod: { evaluated?: boolean },
		...rest: unknown[]
	) => Promise<unknown>;
}

/**
 * Vite's module runner shares two pending promises between every caller:
 * `cachedModule()` keeps one lookup per URL, and `cachedRequest()` keeps one
 * evaluation per module (`mod.promise`). Each is created in the I/O context of
 * whoever called `import()`. When that caller is a Durable Object that is then
 * aborted (`ctx.abort()`, `reset()`, `abortAllDurableObjects()`), the promise
 * never settles, and every later import of that module waits on it forever.
 *
 * Running both inside the Runner Durable Object, which lives for the whole test
 * file, makes the shared promises belong to it. A caller then waits only on its
 * own call into the Runner object, so an aborted caller loses only that call.
 */
function patchModuleRunnerSharedWork(runner: SharedWorkModuleRunner) {
	const { cachedModule, cachedRequest } = runner;
	if (
		typeof cachedModule !== "function" ||
		typeof cachedRequest !== "function"
	) {
		__console.warn(
			"[vitest-plugin] Could not patch module runner imports. " +
				"A Durable Object stopped during an import() may make later imports hang."
		);
		return;
	}
	runner.cachedModule = (...args) =>
		runInRunnerObject(() => cachedModule.apply(runner, args));
	runner.cachedRequest = (url, mod, ...rest) =>
		// An evaluated module is returned from the cache without any I/O.
		mod.evaluated
			? cachedRequest.call(runner, url, mod, ...rest)
			: runInRunnerObject(() => cachedRequest.call(runner, url, mod, ...rest));
}

let patchedFunction = false;
function ensurePatchedFunction(unsafeEval: UnsafeEval) {
	if (patchedFunction) {
		return;
	}
	patchedFunction = true;
	// `new Function()` is used by `@vitest/snapshot`
	globalThis.Function = new Proxy(globalThis.Function, {
		construct(_target, args, _newTarget) {
			// `new Function()` and `UnsafeEval#newFunction()` have reversed args
			const script = args.pop();
			return unsafeEval.newFunction(script, "anonymous", ...args);
		},
	});
}

async function writeCoverageFile(
	loopback: Fetcher,
	coverage: unknown
): Promise<string> {
	const response = await loopback.fetch("http://placeholder/coverage", {
		method: "POST",
		body: JSON.stringify(coverage),
	});
	if (!response.ok) {
		throw new Error(`Failed to write coverage file: ${response.status}`);
	}
	return response.text();
}

function applyDefines() {
	// Based off `/@vite/env` implementation:
	// https://github.com/vitejs/vite/blob/v5.1.4/packages/vite/src/client/env.ts
	for (const [key, value] of Object.entries(defines)) {
		const segments = key.split(".");
		let target = globalThis as Record<string, unknown>;
		for (let i = 0; i < segments.length; i++) {
			const segment = segments[i];
			if (i === segments.length - 1) {
				target[segment] = value;
			} else {
				target = (target[segment] ??= {}) as Record<string, unknown>;
			}
		}
	}
}

// `__VITEST_POOL_WORKERS_RUNNER_DURABLE_OBJECT__` is a singleton
export class __VITEST_POOL_WORKERS_RUNNER_DURABLE_OBJECT__ extends DurableObject {
	private readonly vitestMajorVersion: number;
	private v8CoverageSession: Session | undefined;
	private v8ModuleExecutionInfo: Map<string, unknown> | undefined;
	private v8CoverageWindow: { location: { href: string } } | undefined;

	private async stopV8CoverageSession() {
		const session = this.v8CoverageSession;
		if (session === undefined) {
			return;
		}
		this.v8CoverageSession = undefined;
		try {
			await session.post("Profiler.stopPreciseCoverage");
			await session.post("Profiler.disable");
		} finally {
			session.disconnect();
		}
	}

	private removeV8CoverageWindow() {
		if (
			this.v8CoverageWindow !== undefined &&
			Reflect.get(globalThis, "window") === this.v8CoverageWindow
		) {
			Reflect.deleteProperty(globalThis, "window");
		}
		this.v8CoverageWindow = undefined;
	}

	constructor(_state: DurableObjectState, doEnv: Cloudflare.Env) {
		super(_state, doEnv);
		this.vitestMajorVersion = Number(
			doEnv.__VITEST_POOL_WORKERS_VITEST_MAJOR_VERSION
		);
		vm._setUnsafeEval(doEnv.__VITEST_POOL_WORKERS_UNSAFE_EVAL);
		ensurePatchedFunction(doEnv.__VITEST_POOL_WORKERS_UNSAFE_EVAL);
		if (this.vitestMajorVersion >= 5) {
			// Vitest 5's browser coverage providers send commands to the host.
			// Write results through the loopback instead of workerd's filesystem.
			globalThis.__vitest_browser_runner__ = {
				commands: {
					triggerCommand: async (command, args) => {
						if (command === "__vitest_startV8Coverage") {
							await this.stopV8CoverageSession();
							const { default: inspector } =
								await import("node:inspector/promises");
							const session = new inspector.Session();
							session.connect();
							try {
								await session.post("Profiler.enable");
								await session.post("Profiler.startPreciseCoverage", {
									callCount: true,
									detailed: true,
								});
								this.v8CoverageSession = session;
							} catch (error) {
								session.disconnect();
								throw error;
							}
							return "";
						}
						if (command === "__vitest_stopV8Coverage") {
							await this.stopV8CoverageSession();
							return "";
						}
						if (command === "__vitest_takeV8Coverage") {
							assert(this.v8CoverageSession);
							const { result } = await this.v8CoverageSession.post(
								"Profiler.takePreciseCoverage"
							);
							return writeCoverageFile(
								doEnv.__VITEST_POOL_WORKERS_LOOPBACK_SERVICE,
								{
									result: result
										.filter(
											(entry) =>
												entry.url.startsWith("file://") &&
												!entry.url.includes("/node_modules/")
										)
										.map((entry) => ({
											...entry,
											startOffset:
												(
													this.v8ModuleExecutionInfo?.get(
														fileURLToPath(entry.url)
													) as { startOffset?: number } | undefined
												)?.startOffset ?? 0,
										})),
								}
							);
						}
						if (command === "__vitest_writeCoverageFile") {
							assert.strictEqual(args.length, 1);
							return writeCoverageFile(
								doEnv.__VITEST_POOL_WORKERS_LOOPBACK_SERVICE,
								args[0]
							);
						}
						throw new Error(`Unsupported Vitest command: ${command}`);
					},
				},
			};
		}
		applyDefines();
	}

	async handleVitestRunRequest(request: Request): Promise<Response> {
		assert.strictEqual(request.headers.get("Upgrade"), "websocket");
		const { 0: poolSocket, 1: poolResponseSocket } = new WebSocketPair();

		const workerDataHeader = request.headers.get("MF-Vitest-Worker-Data");
		assert(workerDataHeader);

		// Undo the `encodeURIComponent()` applied on the pool side, since this
		// header can contain a non-ASCII cwd.
		// See https://github.com/cloudflare/workers-sdk/issues/14655
		const wd = structuredSerializableParse(
			decodeURIComponent(workerDataHeader)
		);
		assert(
			wd && typeof wd === "object" && "cwd" in wd && typeof wd.cwd === "string"
		);

		cwd = wd.cwd;

		const { init, runBaseTests, setupEnvironment } =
			await import("vitest/worker");
		let v8CoverageEnabled = false;
		const v8CoverageEvaluators = new WeakSet<ModuleEvaluator>();

		poolSocket.accept();
		// Sending over the runner's WebSocket from another I/O context (a handler
		// reached through `SELF`, a user Durable Object, a queue consumer, ...)
		// fails. Buffer console messages and flush them from the runner's context
		// instead: on the next successful post, and on a timer created here, in the
		// runner's own context, because Vitest awaits every RPC call it made
		// (`rpcDone()`) before it posts a file's result and a buffered log's call
		// only settles once the message is sent — a log with nothing from the
		// runner following it (a queue batch consumed as the file ends, a
		// `waitUntil()` callback) would otherwise leave the run waiting on itself.
		// The other context cannot resend from the runner reliably: an object
		// whose input gate broke never completes that request (#14180), and
		// neither does a handler that already answered.
		const pendingConsoleLogs: unknown[] = [];
		const sendPendingConsoleLogs = () => {
			while (pendingConsoleLogs.length > 0) {
				poolSocket.send(structuredSerializableStringify(pendingConsoleLogs[0]));
				pendingConsoleLogs.shift();
			}
		};
		const pendingConsoleLogsFlushInterval = setInterval(() => {
			if (pendingConsoleLogs.length === 0) {
				return;
			}
			try {
				sendPendingConsoleLogs();
			} catch (error) {
				clearInterval(pendingConsoleLogsFlushInterval);
				__console.error("Error flushing console logs from the runner:", error);
			}
		}, 50);
		poolSocket.addEventListener("close", () => {
			clearInterval(pendingConsoleLogsFlushInterval);
		});
		init({
			post: (response) => {
				try {
					sendPendingConsoleLogs();
					poolSocket.send(structuredSerializableStringify(response));
				} catch (error) {
					// If the user called `console.log()` or similar from inside an
					// `export default { fetch() {} }` handler (via `SELF`/`exports`) or
					// from inside their own Durable Object, Vitest will try to send an
					// RPC message from a non-`RunnerObject` I/O context. We'd still like
					// to send the message, so if we detect a cross-DO I/O error we
					// resend from the runner object.
					// (Dynamic `import()` cross-DO errors are handled separately by the
					// onModuleRunner transport patch below — see #12924.)
					if (isDifferentIOContextError(error)) {
						if (isUserConsoleLogResponse(response)) {
							pendingConsoleLogs.push(response);
							return;
						}
						const promise = runInRunnerObject(() => {
							poolSocket.send(structuredSerializableStringify(response));
						}).catch((e) => {
							__console.error(
								"Error sending to pool inside runner:",
								e,
								response
							);
						});
						registerHandlerAndGlobalWaitUntil(promise);
					} else {
						__console.error("Error sending to pool:", error, response);
					}
				}
			},
			on: (callback) => {
				poolSocket.addEventListener("message", (m) => {
					callback(structuredSerializableParse(m.data));
				});
			},
			runTests: (state, traces) => {
				v8CoverageEnabled =
					state.ctx.config.coverage.enabled &&
					state.ctx.config.coverage.provider === "v8";
				if (!v8CoverageEnabled) {
					this.removeV8CoverageWindow();
				}
				return runBaseTests("run", state, traces);
			},
			collectTests: (state, traces) => {
				v8CoverageEnabled =
					state.ctx.config.coverage.enabled &&
					state.ctx.config.coverage.provider === "v8";
				if (!v8CoverageEnabled) {
					this.removeV8CoverageWindow();
				}
				return runBaseTests("collect", state, traces);
			},
			setup: setupEnvironment,
			// Patch the module runner's transport so that `invoke()` calls always
			// execute inside the Runner DO's I/O context. Without this, a dynamic
			// `import()` inside an entrypoint handler (which runs in a *different*
			// DO context) fails with "Cannot perform I/O on behalf of a different
			// Durable Object". See: https://github.com/cloudflare/workers-sdk/issues/12924
			onModuleRunner: (moduleRunner: unknown) => {
				const runner = moduleRunner as {
					isBrowser?: boolean;
					evaluator?: ModuleEvaluator;
					options?: {
						createImportMeta?: (
							modulePath: string
						) =>
							| Promise<{ url: string; resolve: (id: string) => string }>
							| { url: string; resolve: (id: string) => string };
					};
					transport?: { invoke?: (...args: unknown[]) => unknown };
				};
				if (v8CoverageEnabled) {
					this.v8ModuleExecutionInfo =
						runner.evaluator?.options?.moduleExecutionInfo;
				}
				if (this.vitestMajorVersion >= 5) {
					runner.isBrowser = true;
					if (v8CoverageEnabled && !("window" in globalThis)) {
						const window = { location: { href: "http://localhost/" } };
						Object.assign(globalThis, { window });
						this.v8CoverageWindow = window;
					}
				}
				// Vitest passes a reused worker's module runner to `onModuleRunner` again
				// for every test file it runs there (`isolate: false`). Patching it again
				// would wrap `transport.invoke`, `createRequire` and `createImportMeta` in
				// one more layer per file, so each module import would cost more than the
				// one before.
				if (!patchedModuleRunners.has(runner)) {
					patchedModuleRunners.add(runner);
					if (runner.evaluator?.createRequire) {
						const originalCreateRequire = runner.evaluator.createRequire.bind(
							runner.evaluator
						);

						// workerd echoes percent-encoded module names back to the fallback
						// service, so the require base URL must carry the sentinel marker.
						function createRequire(url: string): ReturnType<CreateRequire> {
							return originalCreateRequire(markCreateRequireUrl(url));
						}

						runner.evaluator.createRequire = createRequire;
					} else {
						__console.warn(
							"[vitest-plugin] Could not patch module runner createRequire. " +
								"Relative require() may fail when the project path contains encoded characters."
						);
					}
					if (
						runner.options?.createImportMeta !== undefined &&
						import.meta.resolve !== undefined
					) {
						const originalCreateImportMeta = runner.options.createImportMeta;
						runner.options.createImportMeta = async (modulePath) => {
							const meta = await originalCreateImportMeta(modulePath);
							// Workerd's native resolver is bound to the Vitest module that
							// created it, so resolve inlined modules relative to their own URL.
							meta.resolve = (specifier) => new URL(specifier, meta.url).href;
							return meta;
						};
					}
					if (runner.transport?.invoke) {
						const originalInvoke = runner.transport.invoke.bind(
							runner.transport
						);
						runner.transport.invoke = (...args: unknown[]) => {
							return runInRunnerObject(() => originalInvoke(...args));
						};
					} else {
						__console.warn(
							"[vitest-plugin] Could not patch module runner transport. " +
								"Dynamic import() inside entrypoint/DO handlers may fail."
						);
					}
					patchModuleRunnerSharedWork(moduleRunner as SharedWorkModuleRunner);
				}

				const evaluator = runner.evaluator;
				if (
					v8CoverageEnabled &&
					evaluator?.runInlinedModule !== undefined &&
					!v8CoverageEvaluators.has(evaluator)
				) {
					v8CoverageEvaluators.add(evaluator);
					const originalRunInlinedModule =
						evaluator.runInlinedModule.bind(evaluator);
					evaluator.runInlinedModule = async (context, code, module) => {
						if (!v8CoverageEnabled) {
							return originalRunInlinedModule(context, code, module);
						}
						const id = module.id;
						const isWindowsDrivePath = /^[a-zA-Z]:[\\/]/.test(id);
						if (
							(!id.startsWith("/") && !isWindowsDrivePath) ||
							id.includes("\0")
						) {
							return originalRunInlinedModule(context, code, module);
						}

						// V8 reports the evaluator filename as its script URL, and Vitest's
						// V8 collector only retains file URLs.
						const fileUrl = pathToFileURL(
							isWindowsDrivePath ? `/${id.replaceAll("\\", "/")}` : id
						).href;
						try {
							return await originalRunInlinedModule(context, code, {
								...module,
								id: fileUrl,
							});
						} finally {
							// The collector looks up Vitest's wrapper offset by filesystem path.
							const info = evaluator.options?.moduleExecutionInfo;
							const filePath = fileURLToPath(fileUrl);
							if (info?.has(fileUrl) && !info.has(filePath)) {
								info.set(filePath, info.get(fileUrl));
							}
						}
					};
				}
			},
		});

		return new Response(null, { status: 101, webSocket: poolResponseSocket });
	}

	async fetch(request: Request): Promise<Response> {
		const response = await maybeHandleRunRequest(request, this);
		if (response !== undefined) {
			return response;
		}

		return this.handleVitestRunRequest(request);
	}
}

export default createWorkerEntrypointWrapper("default");

// Re-export user export wrappers
export * from "__VITEST_POOL_WORKERS_USER_OBJECT";
