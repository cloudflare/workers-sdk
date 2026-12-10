import { isInteractive } from "@cloudflare/workers-utils";
import { configFormat } from "@cloudflare/workers-utils/config";
import { fetch } from "@cloudflare/workers-utils/http-transport";
import chalk from "chalk";
import ci from "ci-info";
import { telemetryCurrentAgentSkillsInstalled } from "../agents-skills-install";
import { logger } from "../logger";
import { sniffUserAgent } from "../package-manager";
import { detectAgent } from "../utils/detect-agent";
import {
	getNodeVersion,
	getOS,
	getOSVersion,
	getPlatform,
	getWranglerVersion,
} from "./helpers";
import {
	getMetricsConfig,
	readMetricsConfig,
	writeMetricsConfig,
} from "./metrics-config";
import type { CommandDefinition } from "../core/types";
import type { MetricsConfigOptions } from "./metrics-config";
import type {
	CommonCommandEventProperties,
	CommonEventProperties,
	Events,
} from "./types";

const SPARROW_URL = "https://sparrow.cloudflare.com";

// Module-level Set to track all pending requests across all dispatchers.
// Promises are automatically removed from this Set once they settle.
const pendingRequests = new Set<Promise<void>>();

/**
 * Returns a promise that resolves when all pending metrics requests have completed.
 *
 * The returned promise should be awaited before the process exits to ensure we don't drop any metrics.
 */
export function allMetricsDispatchesCompleted(): Promise<void> {
	return Promise.allSettled(pendingRequests).then(() => {});
}

export function getMetricsDispatcher(options: MetricsConfigOptions) {
	// The SPARROW_SOURCE_KEY will be provided at build time through esbuild's `define` option
	// No events will be sent if the env `SPARROW_SOURCE_KEY` is not provided and the value will be set to an empty string instead.
	const SPARROW_SOURCE_KEY = process.env.SPARROW_SOURCE_KEY ?? "";
	const wranglerVersion = getWranglerVersion();
	const [wranglerMajorVersion, wranglerMinorVersion, wranglerPatchVersion] =
		wranglerVersion.split(".").map((v) => parseInt(v, 10));
	const amplitude_session_id = Date.now();
	let amplitude_event_id = 0;

	// Detect agent environment once when dispatcher is created.
	const agent = detectAgent().id;

	function getCommonEventProperties(): CommonEventProperties {
		return {
			amplitude_session_id,
			amplitude_event_id: amplitude_event_id++,
			wranglerVersion,
			wranglerMajorVersion,
			wranglerMinorVersion,
			wranglerPatchVersion,
			osPlatform: getPlatform(),
			osVersion: getOSVersion(),
			nodeVersion: getNodeVersion(),
			packageManager: sniffUserAgent(),
			isFirstUsage: readMetricsConfig().permission === undefined,
			configFileType: configFormat(options.configPath),
			isCI: ci.isCI,
			isPagesCI: ci.CLOUDFLARE_PAGES,
			isWorkersCI: ci.CLOUDFLARE_WORKERS,
			isInteractive: isInteractive(),
			hasAssets: options.hasAssets ?? false,
			agent,
		};
	}

	return {
		/**
		 * This doesn't have a session id and is not tied to the command events.
		 *
		 * The event should follow these conventions
		 *  - name is of the form `[action] [object]` (lower case)
		 *  - additional properties are camelCased
		 */
		sendAdhocEvent(name: string, properties: Properties = {}) {
			trackDispatch(
				currentAgentSkillsInstalledForTelemetry()
					.then((currentAgentSkillsInstalled) => {
						const baseProperties = {
							...getCommonEventProperties(),
							category: "Workers",
							wranglerVersion,
							wranglerMajorVersion,
							wranglerMinorVersion,
							wranglerPatchVersion,
							os: getOS(),
							agent,
							...properties,
						};

						return dispatch({
							name,
							properties: {
								...baseProperties,
								currentAgentSkillsInstalled,
							},
						});
					})
					.catch((err) => {
						logger.debug("Error sending adhoc metrics event", err);
					})
			);
		},

		/**
		 * Posts events to telemetry when a command is started, has completed, or has errored.
		 *
		 * @param name The name of the event to send
		 * @param properties The properties specific to this event
		 * @param cmdBehaviour The behavior of the command being executed. Might not been provided for unrecognized commands.
		 */
		sendCommandEvent<EventName extends Events["name"]>(
			name: EventName,
			properties: Omit<
				Extract<Events, { name: EventName }>["properties"],
				keyof CommonCommandEventProperties
			> & { argsUsed: string[] },
			cmdBehaviour?: CommandDefinition["behaviour"]
		): void {
			if (cmdBehaviour?.sendMetrics === false) {
				return;
			}

			try {
				if (cmdBehaviour?.printMetricsBanner === true) {
					// printMetricsBanner can throw
					printMetricsBanner();
				}

				const argsUsed = properties.argsUsed;
				const argsCombination = argsUsed.join(", ");

				const commonCommandEventProperties: CommonCommandEventProperties = {
					...getCommonEventProperties(),
					argsUsed,
					argsCombination,
				};

				trackDispatch(
					currentAgentSkillsInstalledForTelemetry()
						.then((currentAgentSkillsInstalled) => {
							return dispatch({
								name,
								properties: {
									...commonCommandEventProperties,
									...properties,
									currentAgentSkillsInstalled,
								},
							});
						})
						.catch((err) => {
							logger.debug("Error sending command metrics event", err);
						})
				);
			} catch (err) {
				logger.debug("Error sending metrics event", err);
			}
		},
	};

	/**
	 * Resolves the `currentAgentSkillsInstalled` telemetry property, but only
	 * when telemetry is enabled. The underlying lookup can hit the GitHub API,
	 * so it must be skipped entirely for users who have opted out of telemetry
	 * rather than being resolved and then discarded in {@link dispatch}.
	 */
	function currentAgentSkillsInstalledForTelemetry() {
		if (!getMetricsConfig(options).enabled) {
			return Promise.resolve(null);
		}
		return telemetryCurrentAgentSkillsInstalled().catch(() => null);
	}

	function dispatch(event: {
		name: string;
		properties: Properties;
	}): Promise<void> | void {
		const metricsConfig = getMetricsConfig(options);
		const body = {
			deviceId: metricsConfig.deviceId,
			event: event.name,
			timestamp: Date.now(),
			properties: event.properties,
		};

		if (!metricsConfig.enabled) {
			logger.debug(
				`Metrics dispatcher: Dispatching disabled - would have sent ${JSON.stringify(
					body
				)}.`
			);
			return;
		}

		if (!SPARROW_SOURCE_KEY) {
			logger.debug(
				"Metrics dispatcher: Source Key not provided. Be sure to initialize before sending events",
				JSON.stringify(body)
			);
			return;
		}

		logger.debug(`Metrics dispatcher: Posting data ${JSON.stringify(body)}`);

		// Don't await fetch but make sure requests are resolved (with a timeout)
		// before exiting Wrangler. The exit handler in index.ts races
		// allMetricsDispatchesCompleted() against a 1s timeout, which is the
		// real protection against slow connections at shutdown.
		return fetch(`${SPARROW_URL}/api/v1/event`, {
			method: "POST",
			headers: {
				Accept: "*/*",
				"Content-Type": "application/json",
				"Sparrow-Source-Key": SPARROW_SOURCE_KEY,
			},
			mode: "cors",
			keepalive: true,
			body: JSON.stringify(body),
		})
			.then((res) => {
				if (!res.ok) {
					logger.debug(
						"Metrics dispatcher: Failed to send request:",
						res.statusText
					);
				}
			})
			.catch((e) => {
				logger.debug(
					"Metrics dispatcher: Failed to send request:",
					(e as Error).message
				);
			});
	}

	/**
	 * Adds a dispatch promise (or promise chain) to `pendingRequests` so it
	 * is awaited at process exit. Automatically removes itself once settled.
	 *
	 * @param maybePromise The dispatch promise to track, or `void` if no async work is needed.
	 */
	function trackDispatch(maybePromise: Promise<void> | void): void {
		if (!maybePromise) {
			return;
		}
		const tracked = maybePromise.finally(() => {
			pendingRequests.delete(tracked);
		});
		pendingRequests.add(tracked);
	}

	/**
	 * Note that this function can throw if writing to the config file fails.
	 */
	function printMetricsBanner() {
		const metricsConfig = readMetricsConfig();
		if (
			metricsConfig.permission?.enabled &&
			metricsConfig.permission?.bannerLastShown !== wranglerVersion
		) {
			logger.log(
				chalk.gray(
					`\nCloudflare collects anonymous telemetry about your usage of Wrangler. Learn more at https://github.com/cloudflare/workers-sdk/tree/main/packages/wrangler/telemetry.md`
				)
			);
			metricsConfig.permission.bannerLastShown = wranglerVersion;
			writeMetricsConfig(metricsConfig);
		}
	}
}

export type Properties = Record<string, unknown>;
