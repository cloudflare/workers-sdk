import assert from "node:assert";
import path from "node:path";
import { bold, green } from "@cloudflare/cli-shared-helpers/colors";
import { generateContainerBuildId } from "@cloudflare/containers-shared";
import {
	getRegistryPath,
	isInteractive,
	openInBrowser,
} from "@cloudflare/workers-utils";
import { CorePaths } from "miniflare";
import dedent from "ts-dedent";
import { DevEnv } from "../api";
import { convertStartDevOptionsToBindings } from "../api/startDevWorker/binding-utils";
import { MultiworkerRuntimeController } from "../api/startDevWorker/MultiworkerRuntimeController";
import { NoOpProxyController } from "../api/startDevWorker/NoOpProxyController";
import { validateNodeCompatMode } from "../deployment-bundle/node-compat";
import registerDevHotKeys from "../dev/hotkeys";
import isNonInteractiveTurborepo from "../is-non-interactive-turborepo";
import { logger } from "../logger";
import { getSiteAssetPaths } from "../sites";
import { TunnelManager } from "../tunnel/dev";
import { requireApiToken, requireAuth } from "../user";
import {
	collectKeyValues,
	collectPlainTextVars,
} from "../utils/collectKeyValues";
import type { AsyncHook, StartDevWorkerInput, Trigger } from "../api";
import type { StartDevOptionsBindings } from "../api/startDevWorker/binding-utils";
import type { StartDevOptions } from "../dev";
import type { EnablePagesAssetsServiceBindingOptions } from "../miniflare-cli/types";
import type { CfAccount } from "./create-worker-preview";
import type { ServiceFetch } from "@cloudflare/workers-utils";
import type { Config } from "@cloudflare/workers-utils/config";

/**
 * Starts one (primary) or more (secondary) DevEnv environments given the `args`.
 */
export async function startDev(args: StartDevOptions) {
	let devEnv: DevEnv | DevEnv[] | undefined;
	let tunnelManager: TunnelManager | undefined;
	let unregisterHotKeys: (() => void) | undefined;
	try {
		if (args.logLevel) {
			logger.loggerLevel = args.logLevel;
		}

		const authHook: AsyncHook<CfAccount, [Pick<Config, "account_id">]> = async (
			config
		) => {
			const hotkeysDisplayed = !!unregisterHotKeys;
			let accountId = args.accountId;
			if (!accountId) {
				unregisterHotKeys?.();
				accountId = await requireAuth(config);
				if (hotkeysDisplayed) {
					assert(devEnv !== undefined);
					unregisterHotKeys = registerDevHotKeys(
						Array.isArray(devEnv) ? devEnv : [devEnv],
						args,
						{
							tunnelManager,
							render: false,
						}
					);
				}
			}
			return {
				accountId,
				apiToken: requireApiToken(),
			};
		};

		if (args.remote) {
			logger.log(
				bold(
					dedent`
						Support for remote bindings in ${green("`wrangler dev`")} is now available as a replacement for ${green("`wrangler dev --remote`")}. Try it out now by running ${green("`wrangler dev`")} with the ${green("`remote`")} option enabled on your resources and let us know how it goes!
						This gives you access to remote resources in development while retaining all the usual benefits of local dev: fast iteration speed, breakpoint debugging, and more.

						Refer to https://developers.cloudflare.com/workers/development-testing/#remote-bindings for more information.`
				)
			);
		}

		if (Array.isArray(args.config)) {
			const numWorkers = args.config.length;
			const primaryDevEnv = new DevEnv({
				runtimeFactories: [
					(d) => new MultiworkerRuntimeController(d, numWorkers),
				],
			});

			// Set up the primary DevEnv (the one that the ProxyController will connect to)
			devEnv = [
				await setupDevEnv(primaryDevEnv, args.config[0], authHook, {
					...args,
					multiworkerPrimary: true,
				}),
			];

			// Set up all auxiliary DevEnvs
			devEnv.push(
				...(await Promise.all(
					(args.config as string[]).slice(1).map((c) => {
						const auxDevEnv = new DevEnv({
							runtimeFactories: [() => primaryDevEnv.runtimes[0]],
							proxyFactory: (d) => new NoOpProxyController(d),
						});
						return setupDevEnv(auxDevEnv, c, authHook, {
							env: args.env,
							disableDevRegistry: args.disableDevRegistry,
							multiworkerPrimary: false,
						});
					})
				))
			);
		} else {
			devEnv = new DevEnv();

			await setupDevEnv(devEnv, args.config, authHook, args);
		}

		const devEnvs = Array.isArray(devEnv) ? devEnv : [devEnv];
		const [primaryDevEnv, ...secondary] = devEnvs;

		tunnelManager = new TunnelManager(primaryDevEnv, args);

		let tornDown = false;
		primaryDevEnv.on("teardown", () => {
			tornDown = true;
			tunnelManager?.getTunnel()?.dispose();
		});

		const interactiveDevSession =
			isInteractive() &&
			!isNonInteractiveTurborepo() &&
			args.showInteractiveDevSession !== false;

		if (interactiveDevSession) {
			unregisterHotKeys = registerDevHotKeys(devEnvs, args, { tunnelManager });
		}

		// The ProxyWorker will have a stable host and port, so only listen for the first update
		void primaryDevEnv.proxy.ready.promise.then(({ url }) => {
			if (args.onReady) {
				args.onReady(url.hostname, parseInt(url.port));
			}

			// Print scheduled worker warning with the actual public URL
			const allDevEnvs = [primaryDevEnv, ...secondary];
			const hasCrons = allDevEnvs.some(
				(env) =>
					env.config.latestConfig?.triggers?.some((t) => t.type === "cron") ??
					false
			);
			maybePrintScheduledWorkerWarning(hasCrons, !!args.testScheduled, url);
			if (args.showLocalExplorerAgentHint) {
				printLocalExplorerAgentHint(url);
			}
		});

		if (
			(args.enableIpc || !args.onReady) &&
			process.send &&
			typeof vitest === "undefined"
		) {
			// The proxy accepts connections before the user Worker has started
			// and holds requests until it has. Wait for that first start, so the
			// parent process can send requests as soon as it gets the message.
			// Read the proxy address only then, as a config change while waiting
			// can move the proxy to another port.
			void primaryDevEnv.proxy.localServerReady.promise
				.then(() => primaryDevEnv.proxy.ready.promise)
				.then(({ url }) => {
					process.send?.(
						JSON.stringify({
							event: "DEV_SERVER_READY",
							ip: url.hostname,
							port: parseInt(url.port),
						})
					);
				});
		}

		if (args.open) {
			// Wait for the Worker's first start (same sequencing as DEV_SERVER_READY)
			// so the browser opens once it can serve requests and picks up any port change.
			void primaryDevEnv.proxy.localServerReady.promise
				.then(() => primaryDevEnv.proxy.ready.promise)
				.then(async ({ url }) => {
					if (tornDown) {
						return;
					}
					try {
						await openInBrowser(url.href, logger);
					} catch (error) {
						logger.warn(
							`Failed to open a browser automatically.\n` +
								`Please visit the following URL in your browser:\n${url.href}`
						);
						logger.debug(
							error instanceof Error
								? (error.stack ?? String(error))
								: String(error)
						);
					}
				})
				.catch(() => {
					// Startup errors are already reported by DevEnv's error handler.
				});
		}

		// Start tunnel early, before the proxy is ready.
		// The port is already resolved by ConfigController, so we can build the
		// origin URL now and let cloudflared connect as soon as the server binds.
		if (args.tunnel) {
			await tunnelManager.start();
		}

		return {
			devEnv: primaryDevEnv,
			secondary,
			unregisterHotKeys: () => unregisterHotKeys?.(),
		};
	} catch (e) {
		await Promise.allSettled([
			...(Array.isArray(devEnv)
				? devEnv.map((d) => d.teardown())
				: [devEnv?.teardown()]),
			(async () => {
				unregisterHotKeys?.();
			})(),
			(async () => {
				tunnelManager?.getTunnel()?.dispose();
			})(),
		]);
		throw e;
	}
}

async function setupDevEnv(
	devEnv: DevEnv,
	configPath: string | undefined,
	auth: AsyncHook<CfAccount, [Pick<Config, "account_id">]>,
	args: Partial<StartDevOptions> & { multiworkerPrimary?: boolean }
) {
	await devEnv.config.set(
		{
			name: args.name,
			config: configPath,
			entrypoint: args.script,
			compatibilityDate: args.compatibilityDate,
			compatibilityFlags: args.compatibilityFlags,
			triggers: args.routes?.map<Extract<Trigger, { type: "route" }>>((r) => ({
				type: "route",
				pattern: r,
			})),
			env: args.env,
			envFiles: args.envFile,
			build: {
				bundle: args.bundle !== undefined ? args.bundle : undefined,
				define: collectKeyValues(args.define),
				jsxFactory: args.jsxFactory,
				jsxFragment: args.jsxFragment,
				tsconfig: args.tsconfig,
				minify: args.minify,
				processEntrypoint: args.processEntrypoint,
				additionalModules: args.additionalModules,
				moduleRoot: args.moduleRoot,
				moduleRules: args.rules,
				nodejsCompatMode: (parsedConfig: Config) =>
					validateNodeCompatMode(
						args.compatibilityDate ?? parsedConfig.compatibility_date,
						args.compatibilityFlags ?? parsedConfig.compatibility_flags ?? [],
						{
							noBundle: args.noBundle ?? parsedConfig.no_bundle,
						}
					),
			},
			bindings: {
				...(await getPagesAssetsFetcher(args.enablePagesAssetsServiceBinding)),
				...collectPlainTextVars(args.var),
				...convertStartDevOptionsToBindings(args as StartDevOptionsBindings),
			},
			defaultBindings: args.defaultBindings,
			dev: {
				auth,
				remote: args.enablePagesAssetsServiceBinding
					? // When running `wrangler pages dev` we want `remote` to be `undefined` since that's the
						// only supported mode for pages (note: we can't set it to `false` as that would break
						// the AI binding)
						undefined
					: args.remote || (args.forceLocal || args.local ? false : undefined),
				server: {
					hostname: args.ip,
					port: args.port,
					secure:
						args.localProtocol === undefined
							? undefined
							: args.localProtocol === "https",
					httpsCertPath: args.httpsCertPath,
					httpsKeyPath: args.httpsKeyPath,
				},
				inspector: {
					hostname: args.inspectorIp,
					port: args.inspectorPort,
				},
				origin: {
					hostname: args.host ?? args.localUpstream,
					secure:
						args.upstreamProtocol === undefined
							? undefined
							: args.upstreamProtocol === "https",
				},
				inferOriginFromRoutes: args.inferOriginFromRoutes,
				persist: args.persist === false ? false : args.persistTo,
				liveReload: args.liveReload,
				testScheduled: args.testScheduled,
				logLevel: args.logLevel,
				registry: args.disableDevRegistry ? undefined : getRegistryPath(),
				multiworkerPrimary: args.multiworkerPrimary,
				enableContainers: args.enableContainers,
				dockerPath: args.dockerPath,
				// initialise with a random id
				containerBuildId: generateContainerBuildId(),
				generateTypes: args.types,
				experimentalNewConfig: args.experimentalNewConfig,
				tunnel: {
					enabled: args.tunnel ?? false,
					name: args.tunnelName,
					allowedMail: args.tunnelAllowedMail?.length
						? args.tunnelAllowedMail
						: undefined,
				},
			},
			legacy: {
				site: (configParam) => {
					const legacyAssetPaths = getResolvedSiteAssetPaths(args, configParam);
					return Boolean(args.site || configParam.site) && legacyAssetPaths
						? {
								bucket: path.join(
									legacyAssetPaths.baseDirectory,
									legacyAssetPaths?.assetDirectory
								),
								include: legacyAssetPaths.includePatterns,
								exclude: legacyAssetPaths.excludePatterns,
							}
						: undefined;
				},
			},
			assets: args.assets,
		} satisfies StartDevWorkerInput,
		true
	);
	return devEnv;
}

async function getPagesAssetsFetcher(
	options: EnablePagesAssetsServiceBindingOptions | undefined
): Promise<StartDevWorkerInput["bindings"] | undefined> {
	if (options !== undefined) {
		const { generateASSETSBinding } =
			await import("@cloudflare/dev-helpers/pages-assets");
		return {
			ASSETS: {
				type: "fetcher",
				fetcher: (await generateASSETSBinding({
					log: logger,
					...options,
				})) as unknown as ServiceFetch,
			},
		};
	}
}

function getResolvedSiteAssetPaths(
	args: Partial<StartDevOptions>,
	configParam: Config
) {
	return getSiteAssetPaths(
		configParam,
		args.site,
		args.siteInclude,
		args.siteExclude
	);
}

/**
 * Logs a warning about scheduled workers not being automatically triggered
 * during local development. This should be called after the server is ready
 * and the actual URL is known.
 */
function maybePrintScheduledWorkerWarning(
	hasCrons: boolean,
	testScheduled: boolean,
	url: URL
): void {
	if (!hasCrons || testScheduled) {
		return;
	}

	const host = formatHostname(url.hostname);
	const port = url.port;

	logger.once.warn(
		`Scheduled Workers are not automatically triggered during local development.\n` +
			`To manually trigger a scheduled event, run:\n` +
			`  curl "http://${host}:${port}/cdn-cgi/local/scheduled"\n` +
			`For more details, see https://developers.cloudflare.com/workers/configuration/cron-triggers/#test-cron-triggers-locally`
	);
}

/**
 * Keep the message in sync with:
 * - packages/vite-plugin-cloudflare/src/plugins/agent-hint.ts (printLocalExplorerAgentHint)
 * - packages/create-cloudflare/src/agents-md.ts (Local Explorer section)
 */
function printLocalExplorerAgentHint(url: URL): void {
	const displayUrl = new URL(url.href);
	displayUrl.hostname = formatHostname(url.hostname);
	const explorerApiUrl = new URL(`${CorePaths.EXPLORER}/api`, displayUrl).href;
	logger.once.log(dedent`
		Wrangler detected this dev session is running in an AI agent.
		The Local Explorer API is available at ${explorerApiUrl}
		Useful routes:
		  GET ${explorerApiUrl}/local/workers - local Workers and bindings
		  POST ${explorerApiUrl}/local/scheduled?worker=<name> - invoke a Worker's scheduled handler; cron is required (see the OpenAPI schema for the full request)
		  GET ${explorerApiUrl}/storage/kv/namespaces - KV namespaces
		  GET ${explorerApiUrl}/d1/database - D1 databases
		  GET ${explorerApiUrl}/r2/buckets - R2 buckets
		  GET ${explorerApiUrl}/workers/durable_objects/namespaces - Durable Object namespaces
		  GET ${explorerApiUrl}/workflows - Workflows
		  POST ${explorerApiUrl}/local/observability/query - run a read-only SQL query (SELECT/WITH only) over captured request traces and console logs. Tables: spans, logs (read attributes via json(attributes)). Example:
		    curl -X POST ${explorerApiUrl}/local/observability/query -H 'Content-Type: application/json' -d '{"sql":"SELECT service, name, outcome, duration_ms FROM spans WHERE parent_id IS NULL LIMIT 20"}'
		  POST ${explorerApiUrl}/local/observability/clear - clear all captured traces and logs
		If the routes above don't cover what you need, fetch the full OpenAPI schema (large - use only as a last resort):
		  GET ${explorerApiUrl} - OpenAPI schema`);
}

export function formatHostname(hostname: string): string {
	if (hostname === "0.0.0.0" || hostname === "::" || hostname === "*") {
		return "localhost";
	}

	return hostname.includes(":") ? `[${hostname}]` : hostname;
}
