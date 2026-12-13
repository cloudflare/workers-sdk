import assert from "node:assert";
import { EventEmitter } from "node:events";
import { initDeployHelpersContext } from "@cloudflare/deploy-helpers/context";
import { ParseError, UserError } from "@cloudflare/workers-utils";
import { MiniflareCoreError } from "miniflare";
import {
	fetchKVGetValue,
	fetchListResult,
	fetchPagedListResult,
	fetchResult,
} from "../../cfetch";
import {
	isBuildFailure,
	isBuildFailureFromCause,
} from "../../deployment-bundle/build-failures";
import { confirm, prompt, select } from "../../dialogs";
import { logBuildFailure, logger, runWithLogLevel } from "../../logger";
import { BundlerController } from "./BundlerController";
import { ConfigController } from "./ConfigController";
import { LocalRuntimeController } from "./LocalRuntimeController";
import { ProxyController } from "./ProxyController";
import { RemoteRuntimeController } from "./RemoteRuntimeController";
import { PROXY_WORKER_FETCH_AUTH_SCHEME } from "./utils";
import type {
	Controller,
	ControllerBus,
	ControllerEvent,
	RuntimeController,
} from "./BaseController";
import type { ErrorEvent } from "./events";
import type { Worker, WranglerStartDevWorkerInput } from "./types";

type ControllerFactory<C extends Controller> = (devEnv: DevEnv) => C;

export class DevEnv extends EventEmitter implements ControllerBus {
	config: ConfigController;
	bundler: BundlerController;
	runtimes: RuntimeController[];
	proxy: ProxyController;

	async startWorker(options: WranglerStartDevWorkerInput): Promise<Worker> {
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

		const worker = createWorkerObject(this);

		try {
			await this.config.set(options, true);
		} catch (e) {
			const error = new Error("An error occurred when starting the server", {
				cause: e,
			});
			this.proxy.ready.reject(error);
			await worker.dispose();
			throw e;
		}

		return worker;
	}

	constructor({
		configFactory = (devEnv) => new ConfigController(devEnv),
		bundlerFactory = (devEnv) => new BundlerController(devEnv),
		runtimeFactories = [
			(devEnv) => new LocalRuntimeController(devEnv),
			(devEnv) => new RemoteRuntimeController(devEnv),
		],
		proxyFactory = (devEnv) => new ProxyController(devEnv),
	}: {
		configFactory?: ControllerFactory<ConfigController>;
		bundlerFactory?: ControllerFactory<BundlerController>;
		runtimeFactories?: ControllerFactory<RuntimeController>[];
		proxyFactory?: ControllerFactory<ProxyController>;
	} = {}) {
		super();

		this.config = configFactory(this);
		this.bundler = bundlerFactory(this);
		this.runtimes = runtimeFactories.map((factory) => factory(this));
		this.proxy = proxyFactory(this);

		this.on("error", (event: ErrorEvent) => {
			logger.debug(`Error in ${event.source}: ${event.reason}\n`, event.cause);
			logger.debug("=> Error contextual data:", event.data);
		});
	}

	/**
	 * Central message bus dispatch method.
	 * All events from controllers flow through here, making the event routing explicit and traceable.
	 *
	 * Event flow:
	 * - ConfigController emits configUpdate → BundlerController, ProxyController
	 * - BundlerController emits bundleStart → ProxyController, RuntimeControllers
	 * - BundlerController emits bundleComplete → RuntimeControllers
	 * - RuntimeController emits reloadStart → ProxyController
	 * - RuntimeController emits reloadComplete → ProxyController
	 * - RuntimeController emits devRegistryUpdate → ConfigController
	 * - ProxyController emits previewTokenExpired → RuntimeControllers
	 * - Any controller emits error → DevEnv error handler
	 *
	 * `reloadComplete` is also re-emitted as an external EventEmitter event
	 * (`devEnv.on("reloadComplete", ...)`) so callers like
	 * `RemoteProxySession.updateBindings` can wait for the reload to finish.
	 */
	dispatch(event: ControllerEvent): void {
		switch (event.type) {
			case "error":
				this.handleErrorEvent(event);
				break;

			case "configUpdate":
				this.bundler.onConfigUpdate(event);
				this.proxy.onConfigUpdate(event);
				break;

			case "bundleStart":
				this.proxy.onBundleStart(event);
				this.runtimes.forEach((runtime) => {
					runtime.onBundleStart(event);
				});
				break;

			case "bundleComplete":
				this.runtimes.forEach((runtime) => {
					runtime.onBundleComplete(event);
				});
				break;

			case "reloadStart":
				this.proxy.onReloadStart(event);
				break;

			case "reloadComplete":
				this.proxy.onReloadComplete(event);
				this.emit("reloadComplete", event);
				break;

			case "runtimeError":
				// Re-emitted as an external EventEmitter event (like
				// `reloadComplete`) so callers can observe runtime errors.
				this.emit("runtimeError", event);
				break;

			case "devRegistryUpdate":
				this.config.onDevRegistryUpdate(event);
				break;

			case "previewTokenExpired":
				this.runtimes.forEach((runtime) => {
					runtime.onPreviewTokenExpired(event);
				});
				break;

			default: {
				const _exhaustive: never = event;
				logger.warn(
					`Unknown event type: ${(_exhaustive as ControllerEvent).type}`
				);
			}
		}
	}

	private handleErrorEvent(event: ErrorEvent): void {
		if (
			event.cause instanceof MiniflareCoreError &&
			event.cause.isUserError()
		) {
			this.emit(
				"error",
				new UserError(event.cause.message, {
					telemetryMessage: "api dev miniflare user error",
				})
			);
		} else if (
			event.source === "ProxyController" &&
			(event.reason.startsWith("Failed to send message to") ||
				event.reason.startsWith("Could not connect to InspectorProxyWorker"))
		) {
			logger.debug(`Error in ${event.source}: ${event.reason}\n`, event.cause);
			logger.debug("=> Error contextual data:", event.data);
		}
		// A proxied request to the UserWorker failed while the UserWorker was NOT
		// being reloaded — e.g. the UserWorker's HTTP server closed a reused
		// keep-alive connection at the same moment the ProxyWorker wrote a
		// request into it. The affected request has already failed (and the
		// ProxyWorker retries GET/HEAD before reporting), but the dev session
		// itself is healthy: tearing it down would turn one failed request into
		// a dead dev server (see https://github.com/cloudflare/workers-sdk/issues/14926). Log it and keep serving.
		else if (
			event.source === "ProxyController" &&
			event.reason.startsWith("Error inside ProxyWorker")
		) {
			logger.error(
				`${event.reason} (the affected request failed; the dev server continues): ${event.cause.message || "unknown error"}`
			);
			// The stack and cause chain explain why the connection failed, but are
			// too noisy for every failed request, so keep them at debug level.
			logger.debug(`Error in ${event.source}: ${event.reason}\n`, event.cause);
			logger.debug("=> Error contextual data:", event.data);
		}
		// Parse errors are recoverable by changing your Wrangler configuration file and saving
		// All other errors from the ConfigController are non-recoverable
		else if (
			event.source === "ConfigController" &&
			event.cause instanceof ParseError
		) {
			logger.error(event.cause);
			this.emit("buildFailed", event);
		}
		// Build errors are recoverable by fixing the code and saving
		else if (event.source === "BundlerController") {
			if (isBuildFailure(event.cause)) {
				logBuildFailure(event.cause.errors, event.cause.warnings);
			} else if (isBuildFailureFromCause(event.cause)) {
				logBuildFailure(event.cause.cause.errors, event.cause.cause.warnings);
			} else {
				logger.error(event.cause.message);
			}
			this.emit("buildFailed", event);
		}
		// if other knowable + recoverable errors occur, handle them here
		else {
			// otherwise, re-emit the unknowable errors to the top-level
			this.emit("error", event);
		}
	}

	async teardown() {
		await runWithLogLevel(this.config.latestInput?.dev?.logLevel, async () => {
			logger.debug("DevEnv teardown beginning...");

			await Promise.all([
				this.config.teardown(),
				this.bundler.teardown(),
				...this.runtimes.map((runtime) => runtime.teardown()),
				this.proxy.teardown(),
			]);

			this.emit("teardown");

			logger.debug("DevEnv teardown complete");
		});
	}
}

function createWorkerObject(devEnv: DevEnv): Worker {
	return {
		get ready() {
			return devEnv.proxy.ready.promise.then(() => undefined);
		},
		get url() {
			return devEnv.proxy.ready.promise.then((ev) => ev.url);
		},
		get inspectorUrl() {
			return devEnv.proxy.ready.promise.then((ev) => ev.inspectorUrl);
		},
		get config() {
			assert(devEnv.config.latestConfig);
			return devEnv.config.latestConfig;
		},
		async setConfig(config, throwErrors) {
			return devEnv.config.set(config, throwErrors);
		},
		patchConfig(config) {
			return devEnv.config.patch(config);
		},
		async fetch(input, init) {
			const { proxyWorker } = await devEnv.proxy.ready.promise;
			await devEnv.proxy.runtimeMessageMutex.drained();

			// In-process callers can simulate arbitrary origins. Authenticate this
			// path so browser requests through the listener still undergo validation.
			return proxyWorker.dispatchFetch(input, init, {
				unsafeRuntimeRequestAuthorization(authorization) {
					// Authenticate each runtime hop without changing the redirectable
					// request's application credentials or its cf override behavior.
					// WebSocket clients also strip Authorization on external redirects.
					return `${PROXY_WORKER_FETCH_AUTH_SCHEME} ${devEnv.proxy.secret} ${JSON.stringify(authorization)}`;
				},
			});
		},
		async queue(...args) {
			assert(
				this.config.name,
				"Worker name must be defined to use `Worker.queue()`"
			);
			const { proxyWorker } = await devEnv.proxy.ready.promise;
			const w = await proxyWorker.getWorker(this.config.name);
			return w.queue(...args);
		},
		async scheduled(...args) {
			assert(
				this.config.name,
				"Worker name must be defined to use `Worker.scheduled()`"
			);
			const { proxyWorker } = await devEnv.proxy.ready.promise;
			const w = await proxyWorker.getWorker(this.config.name);
			return w.scheduled(...args);
		},
		async dispose() {
			await devEnv.proxy.ready.promise.finally(() => devEnv.teardown());
		},
		raw: devEnv,
	};
}
