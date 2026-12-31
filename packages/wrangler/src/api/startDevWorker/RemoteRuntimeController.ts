import assert from "node:assert";
import {
	getEdgePreviewOriginFromEnv,
	MissingConfigError,
	retryOnAPIFailure,
} from "@cloudflare/workers-utils";
import chalk from "chalk";
import { Mutex, type Miniflare } from "miniflare";
import { WebSocket } from "ws";
import { version as packageVersion } from "../../../package.json";
import {
	createPreviewSession,
	createWorkerPreview,
} from "../../dev/create-worker-preview";
import {
	createRemoteWorkerInit,
	getWorkerAccountAndContext,
	handlePreviewSessionCreationError,
	handlePreviewSessionUploadError,
} from "../../dev/remote";
import { logger } from "../../logger";
import { TRACE_VERSION } from "../../tail/createTail";
import { realishPrintLogs } from "../../tail/printing";
import { getAccessHeaders } from "../../user/access";
import { RuntimeController } from "./BaseController";
import { castErrorCause } from "./events";
import {
	PREVIEW_TOKEN_REFRESH_INTERVAL,
	PREVIEW_TOKEN_REFRESH_RETRY_INTERVAL,
	unwrapHook,
} from "./utils";
import type {
	CfAccount,
	CfPreviewSession,
	CfPreviewToken,
} from "../../dev/create-worker-preview";
import type {
	BundleCompleteEvent,
	BundleStartEvent,
	PreviewTokenExpiredEvent,
	ProxyData,
	ReloadCompleteEvent,
	ReloadStartEvent,
} from "./events";
import type { Bundle, StartDevWorkerOptions, Trigger } from "./types";
import type { Route } from "@cloudflare/workers-utils/config";

type CreateRemoteWorkerInitProps = Parameters<typeof createRemoteWorkerInit>[0];

export class RemoteRuntimeController extends RuntimeController {
	#abortController = new AbortController();

	#currentBundleId = 0;
	#mutex = new Mutex();

	#session?: CfPreviewSession;

	#activeTail?: WebSocket;

	#latestConfig?: StartDevWorkerOptions;
	#latestBundle?: Bundle;
	#latestRoutes?: Route[];
	#latestProxyData?: ProxyData;

	// Timer for proactive token refresh before the 1-hour expiry
	#refreshTimer?: ReturnType<typeof setTimeout>;
	#sessionCreatedAt?: number;
	// Set from `bundleStart` until the next `bundleComplete`. A failed build
	// never reaches this controller — `DevEnv` routes bundler errors to its own
	// handler — so this also stays set after a failed build, until the user's
	// next save produces a bundle. Both cases call for the same thing: the
	// proxy is paused, and the only bundle on hand is the one being replaced.
	#bundlePending = false;

	async #previewSession(
		props: Parameters<typeof getWorkerAccountAndContext>[0] & {
			name: string;
		}
	): Promise<CfPreviewSession | undefined> {
		try {
			const { workerAccount, workerContext } =
				await getWorkerAccountAndContext(props);

			const session = await retryOnAPIFailure(
				() =>
					createPreviewSession(
						props.complianceConfig,
						workerAccount,
						workerContext,
						this.#abortController.signal,
						props.name
					),
				logger,
				undefined,
				undefined,
				this.#abortController.signal
			);
			if (session) {
				this.#sessionCreatedAt = Date.now();
			}
			return session;
		} catch (err: unknown) {
			if (err instanceof Error && err.name == "AbortError") {
				return; // ignore
			}

			handlePreviewSessionCreationError(err, props.accountId);

			throw err;
		}
	}

	async #previewToken(
		props: CreateRemoteWorkerInitProps &
			Parameters<typeof getWorkerAccountAndContext>[0] & {
				bundleId: number;
				minimal_mode?: boolean;
			}
	): Promise<CfPreviewToken | undefined> {
		if (!this.#session) {
			return;
		}
		// Capture session in a local variable so TypeScript can narrow
		// the type inside the retryOnAPIFailure closure below.
		const session = this.#session;

		try {
			/*
			 * Since `getWorkerAccountAndContext`, `createRemoteWorkerInit` and
			 * `createWorkerPreview` are all async functions, it is technically
			 * possible that new `bundleComplete` events are trigerred while those
			 * functions are still executing. In such cases we want to drop the
			 * current bundle and exit early, to avoid unnecessarily executing any
			 * further expensive API calls.
			 *
			 * For this purpose, we want perform a check before each of these
			 * functions, to ensure no new `bundleComplete` was triggered.
			 */
			// If we received a new `bundleComplete` event before we were able to
			// dispatch a `reloadComplete` for this bundle, ignore this bundle.
			if (props.bundleId !== this.#currentBundleId) {
				return;
			}
			// Suppress errors from terminating a WebSocket that hasn't connected yet
			this.#activeTail?.removeAllListeners("error");
			this.#activeTail?.on("error", () => {});
			this.#activeTail?.terminate();
			const { workerAccount, workerContext } = await getWorkerAccountAndContext(
				{
					complianceConfig: props.complianceConfig,
					accountId: props.accountId,
					env: props.env,
					host: props.host,
					routes: props.routes,
					sendMetrics: props.sendMetrics,
					configPath: props.configPath,
				}
			);

			// If we received a new `bundleComplete` event before we were able to
			// dispatch a `reloadComplete` for this bundle, ignore this bundle.
			if (props.bundleId !== this.#currentBundleId) {
				return;
			}
			const init = await createRemoteWorkerInit({
				complianceConfig: props.complianceConfig,
				bundle: props.bundle,
				modules: props.modules,
				accountId: props.accountId,
				name: props.name,
				env: props.env,
				isWorkersSite: props.isWorkersSite,
				assets: props.assets,
				legacyAssetPaths: props.legacyAssetPaths,
				format: props.format,
				bindings: props.bindings,
				compatibilityDate: props.compatibilityDate,
				compatibilityFlags: props.compatibilityFlags,
			});

			// If we received a new `bundleComplete` event before we were able to
			// dispatch a `reloadComplete` for this bundle, ignore this bundle.
			if (props.bundleId !== this.#currentBundleId) {
				return;
			}
			const workerPreviewToken = await retryOnAPIFailure(
				() =>
					createWorkerPreview(
						props.complianceConfig,
						init,
						workerAccount,
						workerContext,
						session,
						this.#abortController.signal,
						props.minimal_mode
					),
				logger,
				undefined,
				undefined,
				this.#abortController.signal
			);

			if (workerPreviewToken.tailUrl) {
				this.#activeTail = new WebSocket(
					workerPreviewToken.tailUrl,
					TRACE_VERSION,
					{
						headers: {
							"Sec-WebSocket-Protocol": TRACE_VERSION, // needs to be `trace-v1` to be accepted
							"User-Agent": `wrangler/${packageVersion}`,
						},
						signal: this.#abortController.signal,
					}
				);

				this.#activeTail.on("message", realishPrintLogs);
				// Best-effort log streaming: ignore errors instead of letting them
				// propagate as unhandled exceptions. The signal we pass to the `ws`
				// constructor is shared with `onBundleStart`'s abort, which destroys
				// the underlying upgrade request with `AbortError` every time a new
				// bundle starts. The existing `terminate` paths in `#previewToken`
				// and `teardown()` re-install no-op listeners before shutting the
				// tail down — this listener covers the window between WebSocket
				// construction and the next terminate, plus any transient network
				// errors during normal operation.
				this.#activeTail.on("error", (err) => {
					logger.debug("Active tail WebSocket error (ignored):", err);
				});
			}
			return workerPreviewToken;
		} catch (err: unknown) {
			if (err instanceof Error && err.name == "AbortError") {
				return; // ignore
			}

			const shouldRestartSession = handlePreviewSessionUploadError(
				err,
				props.accountId
			);
			if (shouldRestartSession) {
				this.#session = await this.#previewSession(props);
				return this.#previewToken(props);
			}

			this.emitErrorEvent({
				type: "error",
				reason: "Failed to obtain a preview token",
				cause: castErrorCause(err),
				source: "RemoteRuntimeController",
				data: undefined,
			});
		}
	}

	#getPreviewSession(
		config: StartDevWorkerOptions,
		auth: CfAccount,
		routes: Route[] | undefined
	) {
		return this.#previewSession({
			complianceConfig: { compliance_region: config.complianceRegion },
			accountId: auth.accountId,
			apiToken: auth.apiToken,
			env: config.env,
			host: config.dev.origin?.hostname,
			routes,
			sendMetrics: config.sendMetrics,
			configPath: config.config,
			name: config.name,
		});
	}

	#extractRoutes(config: StartDevWorkerOptions): Route[] | undefined {
		return config.triggers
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
			});
	}

	async #updatePreviewToken(
		config: StartDevWorkerOptions,
		bundle: Bundle,
		auth: CfAccount,
		routes: Route[] | undefined,
		bundleId: number
	): Promise<boolean> {
		// If we received a new `bundleComplete` event before we were able to
		// dispatch a `reloadComplete` for this bundle, ignore this bundle.
		if (bundleId !== this.#currentBundleId) {
			return false;
		}

		const token = await this.#previewToken({
			bundle,
			modules: bundle.modules,
			accountId: auth.accountId,
			complianceConfig: { compliance_region: config.complianceRegion },
			name: config.name,
			env: config.env,
			isWorkersSite: config.legacy?.site !== undefined,
			assets: config.assets,
			legacyAssetPaths: config.legacy?.site?.bucket
				? {
						baseDirectory: config.legacy?.site?.bucket,
						assetDirectory: "",
						excludePatterns: config.legacy?.site?.exclude ?? [],
						includePatterns: config.legacy?.site?.include ?? [],
					}
				: undefined,
			format: bundle.entry.format,
			bindings: config.bindings,
			compatibilityDate: config.compatibilityDate,
			compatibilityFlags: config.compatibilityFlags,
			routes,
			host: config.dev.origin?.hostname,
			sendMetrics: config.sendMetrics,
			configPath: config.config,
			bundleId,
			minimal_mode: config.dev.remote === "minimal",
		});
		// If we received a new `bundleComplete` event before we were able to
		// dispatch a `reloadComplete` for this bundle, ignore this bundle.
		// If `token` is undefined, we've surfaced a relevant error to the user above, so ignore this bundle
		if (bundleId !== this.#currentBundleId || !token) {
			return false;
		}

		const edgePreviewOrigin = getEdgePreviewOriginFromEnv();
		// A local server standing in for Cloudflare's network has no Access
		// policy, and probing the real preview host would make tests that use
		// one depend on the network.
		const accessHeaders = edgePreviewOrigin
			? {}
			: await getAccessHeaders(
					token.host,
					this.#abortController.signal,
					token.value
				);

		const proxyData: ProxyData = {
			userWorkerUrl: edgePreviewOrigin ?? {
				protocol: "https:",
				hostname: token.host,
				port: "443",
			},
			headers: {
				"cf-workers-preview-token": token.value,
				...accessHeaders,
				"cf-connecting-ip": "",
			},
			liveReload: config.dev.liveReload,
			proxyLogsToController: true,
		};

		this.#latestProxyData = proxyData;

		this.emitReloadCompleteEvent({
			type: "reloadComplete",
			bundle,
			config,
			proxyData,
		});

		this.#scheduleRefresh(PREVIEW_TOKEN_REFRESH_INTERVAL);
		return true;
	}

	#scheduleRefresh(interval: number) {
		clearTimeout(this.#refreshTimer);
		const delay =
			interval === PREVIEW_TOKEN_REFRESH_INTERVAL &&
			this.#sessionCreatedAt !== undefined
				? Math.max(
						0,
						PREVIEW_TOKEN_REFRESH_INTERVAL -
							(Date.now() - this.#sessionCreatedAt)
					)
				: interval;
		this.#refreshTimer = setTimeout(() => {
			this.#refreshTimer = undefined;
			if (this.#latestProxyData) {
				this.onPreviewTokenExpired({
					type: "previewTokenExpired",
					proxyData: this.#latestProxyData,
				});
			} else if (!this.tearingDown) {
				this.#scheduleRefresh(PREVIEW_TOKEN_REFRESH_RETRY_INTERVAL);
			}
		}, delay);
		this.#refreshTimer.unref?.();
	}

	async #onBundleComplete({ config, bundle }: BundleCompleteEvent, id: number) {
		// A newer bundle has already been queued — skip this stale one.
		if (id !== this.#currentBundleId) {
			return;
		}

		logger.log(chalk.dim("⎔ Starting remote preview..."));

		try {
			const routes = this.#extractRoutes(config);

			if (!config.dev?.auth) {
				throw new MissingConfigError("config.dev.auth");
			}

			assert(config.dev.auth);
			const auth = await unwrapHook(config.dev.auth);

			this.#latestConfig = config;
			this.#latestBundle = bundle;
			this.#latestRoutes = routes;

			if (this.#session) {
				logger.log(chalk.dim("⎔ Detected changes, restarted server."));
			}

			// Recreate session if the worker name changed, since the session
			// host bakes in the name from creation time.
			if (this.#session && config.name !== this.#session.name) {
				this.#session = undefined;
			}

			this.#session ??= await this.#getPreviewSession(config, auth, routes);
			await this.#updatePreviewToken(config, bundle, auth, routes, id);
		} catch (error) {
			if (error instanceof Error && error.name == "AbortError") {
				return;
			}

			this.emitErrorEvent({
				type: "error",
				reason: "Error reloading remote server",
				cause: castErrorCause(error),
				source: "RemoteRuntimeController",
				data: undefined,
			});
		}
	}

	async #refreshPreviewToken() {
		if (!this.#latestConfig || !this.#latestBundle) {
			logger.warn(
				"Cannot refresh preview token: missing config or bundle data"
			);
			return;
		}

		const bundleId = this.#currentBundleId;
		// Captured before anything async: `onBundleStart()` aborts this exact
		// signal (before replacing `#abortController`) if a rebuild starts
		// while this refresh is in flight, but doesn't bump `#currentBundleId`
		// until that rebuild *completes* — so a bundle-ID match alone can't
		// tell an aborted-by-rebuild refresh apart from a genuine failure,
		// whether that failure surfaces as a thrown error or (from
		// `#previewToken`'s non-restart upload-error path) a `false` return.
		const abortSignal = this.#abortController.signal;
		// A newer bundle superseding this refresh, or this refresh's own
		// signal having been aborted, means a rebuild is already handling
		// things — that rebuild's own success path reschedules normally, so
		// retrying a stale attempt here would revive outdated worker code.
		const shouldRetry = () =>
			bundleId === this.#currentBundleId &&
			!abortSignal.aborted &&
			!this.tearingDown;
		try {
			assert(this.#latestConfig.dev.auth);
			const auth = await unwrapHook(this.#latestConfig.dev.auth);

			this.#session = await this.#getPreviewSession(
				this.#latestConfig,
				auth,
				this.#latestRoutes
			);

			if (this.#bundlePending) {
				// `onBundleStart()` paused the proxy for a rebuild that hasn't
				// produced a bundle yet. Uploading `#latestBundle` now would emit
				// `reloadComplete` and unpause the proxy onto the code being
				// replaced. Keeping the fresh session is all this refresh needs to
				// do: the rebuild's `bundleComplete` uploads onto it (and plays the
				// proxy), so a long or failed build still recovers on the next save
				// without its session having expired in the meantime.
				logger.debug(
					"Refreshed the remote preview session; deferring the reload until the pending bundle completes"
				);
				this.#scheduleRefresh(PREVIEW_TOKEN_REFRESH_INTERVAL);
				return;
			}

			const refreshed = await this.#updatePreviewToken(
				this.#latestConfig,
				this.#latestBundle,
				auth,
				this.#latestRoutes,
				bundleId
			);

			if (refreshed) {
				logger.log(chalk.green("✔ Preview token refreshed successfully"));
			} else if (shouldRetry()) {
				// `#updatePreviewToken` (via `#previewToken`) already reported a
				// non-restart upload failure and returned `false` without
				// throwing — that failure needs the same retry as a thrown one.
				this.#scheduleRefresh(PREVIEW_TOKEN_REFRESH_RETRY_INTERVAL);
			}
		} catch (error) {
			if (error instanceof Error && error.name == "AbortError") {
				return;
			}

			this.emitErrorEvent({
				type: "error",
				reason: "Error refreshing preview token",
				cause: castErrorCause(error),
				source: "RemoteRuntimeController",
				data: undefined,
			});

			// A failed refresh must not give up the retry cycle for good: unlike
			// a successful refresh (which reschedules itself via
			// `#updatePreviewToken`), nothing else will trigger another attempt
			// for a session that isn't otherwise reloading — so a transient
			// failure (e.g. the machine is offline) would otherwise strand the
			// session even after connectivity returns.
			if (shouldRetry()) {
				this.#scheduleRefresh(PREVIEW_TOKEN_REFRESH_RETRY_INTERVAL);
			}
		}
	}

	// ******************
	//   Event Handlers
	// ******************

	onBundleStart(event: BundleStartEvent) {
		// Abort any previous operations when a new bundle is started
		this.#abortController.abort();
		if (!event.config.dev?.remote) {
			clearTimeout(this.#refreshTimer);
			this.#refreshTimer = undefined;
			return;
		}
		this.#abortController = new AbortController();
		this.#bundlePending = true;
		if (!this.#refreshTimer && this.#latestProxyData && !this.tearingDown) {
			this.#scheduleRefresh(PREVIEW_TOKEN_REFRESH_RETRY_INTERVAL);
		}
	}
	onBundleComplete(ev: BundleCompleteEvent) {
		const id = ++this.#currentBundleId;
		this.#bundlePending = false;

		if (!ev.config.dev?.remote) {
			void this.#mutex.runWith(() => this.teardown());
			return;
		}

		this.emitReloadStartEvent({
			type: "reloadStart",
			config: ev.config,
			bundle: ev.bundle,
		});

		void this.#mutex.runWith(() => this.#onBundleComplete(ev, id));
	}
	onPreviewTokenExpired(_: PreviewTokenExpiredEvent): void {
		logger.log(chalk.dim("⎔ Refreshing preview token..."));
		void this.#mutex.runWith(() => this.#refreshPreviewToken());
	}

	override get mf(): Miniflare | undefined {
		return undefined;
	}

	override async teardown() {
		await super.teardown();
		if (this.#session) {
			logger.log(chalk.dim("⎔ Shutting down remote preview..."));
		}
		logger.debug("RemoteRuntimeController teardown beginning...");
		this.#session = undefined;
		clearTimeout(this.#refreshTimer);
		this.#abortController.abort();
		// Suppress errors from terminating a WebSocket that hasn't connected yet
		this.#activeTail?.removeAllListeners("error");
		this.#activeTail?.on("error", () => {});
		this.#activeTail?.terminate();
		logger.debug("RemoteRuntimeController teardown complete");
	}

	// *********************
	//   Event Dispatchers
	// *********************

	emitReloadStartEvent(data: ReloadStartEvent) {
		this.bus.dispatch(data);
	}
	emitReloadCompleteEvent(data: ReloadCompleteEvent) {
		this.bus.dispatch(data);
	}
}
