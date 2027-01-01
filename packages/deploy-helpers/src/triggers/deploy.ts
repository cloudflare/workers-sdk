import assert from "node:assert";
import {
	APIError,
	formatTime,
	getSubdomainMixedStateCheckDisabled,
	isNonInteractiveOrCI,
	retryOnAPIFailure,
	UserError,
} from "@cloudflare/workers-utils";
import { configFileName } from "@cloudflare/workers-utils/config";
import chalk from "chalk";
import PQueue from "p-queue";
import { diffJsonObjects } from "../deploy/helpers/diff-json";
import {
	WORKERS_DEV_EMAIL_NOT_ENTITLED_CODE,
	WORKFLOW_CRON_REQUIRES_PAID_PLAN_CODE,
	WORKFLOW_JURISDICTION_IMMUTABLE_CODE,
} from "../deploy/helpers/error-codes";
import {
	getWorkflowsOwnedByScript,
	isWorkflowDefinedInThisScript,
	validateOwnedWorkflowDeclarations,
} from "../deploy/helpers/owned-workflows";
import {
	fetchListResult,
	fetchPagedListResult,
	fetchResult,
	logger,
} from "../shared/context";
import { partitionRoutes } from "../shared/partition-routes";
import { applyEmailRoutingAddresses } from "./email-routing";
import {
	publishCustomDomains,
	publishRoutes,
	renderRoute,
} from "./publish-routes";
import {
	ensureQueuesExistByConfig,
	updateQueueConsumers,
} from "./queue-consumers";
import {
	getWorkerSubdomain,
	getWorkersDevSubdomain,
	getWorkersDevSubdomainIfAccessible,
} from "./subdomain";
import { getZoneForRoute } from "./zones";
import type { JsonLike } from "../deploy/helpers/diff-json";
import type { TriggerDeployment, TriggerProps } from "../shared/types";
import type { WorkerSubdomain } from "./subdomain";
import type {
	Config,
	CustomDomainRoute,
	Route,
} from "@cloudflare/workers-utils/config";

export const PREVIEW_DOMAIN_PROVISIONING_NOTE =
	"Note: DNS and TLS certificate provisioning for Preview domains may continue after this deploy. If a new Preview URL does not work immediately, wait a few minutes and retry.";

export async function triggersDeploy(
	props: TriggerProps
): Promise<string[] | void> {
	const { config, scriptName, routes, crons } = props;

	if (props.validated !== true) {
		validateEventTriggerTargets(config, scriptName);
		validateOwnedWorkflowDeclarations(config, scriptName);
		validateWorkersDevEmail(
			config.workers_dev,
			routes,
			props.workersDevConfigFieldName,
			"triggers deploy workers.dev email without workers.dev URL"
		);
	}

	const { routesOnly, customDomainsOnly } = partitionRoutes(routes);
	const ownedWorkflows = getWorkflowsOwnedByScript(config, scriptName);

	for (const workflow of config.workflows) {
		if (!isWorkflowDefinedInThisScript(workflow, scriptName)) {
			if (workflow.limits) {
				throw new UserError(
					`Workflow "${workflow.name}" has "limits" configured but references external script "${workflow.script_name}". ` +
						`Configure limits on the worker that defines the workflow.`,
					{
						telemetryMessage: "triggers deploy workflow limits external script",
					}
				);
			}
			if (workflow.concurrency) {
				throw new UserError(
					`Workflow "${workflow.name}" has "concurrency" configured but references external script "${workflow.script_name}". ` +
						`Configure concurrency on the worker that defines the workflow.`,
					{
						telemetryMessage:
							"triggers deploy workflow concurrency external script",
					}
				);
			}
			if (workflow.schedules) {
				throw new UserError(
					`Workflow "${workflow.name}" has "schedules" configured but references external script "${workflow.script_name}". ` +
						`Configure schedules on the worker that defines the workflow.`,
					{
						telemetryMessage:
							"triggers deploy workflow schedules external script",
					}
				);
			}
			if (workflow.default_retention) {
				throw new UserError(
					`Workflow "${workflow.name}" has "default_retention" configured but references external script "${workflow.script_name}". ` +
						`Configure default_retention on the worker that defines the workflow.`,
					{
						telemetryMessage:
							"triggers deploy workflow default_retention external script",
					}
				);
			}
			if (workflow.jurisdiction) {
				throw new UserError(
					`Workflow "${workflow.name}" has "jurisdiction" configured but references external script "${workflow.script_name}". ` +
						`Configure jurisdiction on the worker that defines the workflow.`,
					{
						telemetryMessage:
							"triggers deploy workflow jurisdiction external script",
					}
				);
			}
		}
	}

	if (props.dryRun && !props.showDiff) {
		const { workers_dev: wantWorkersDev } = getSubdomainValues(
			config.workers_dev,
			config.preview_urls,
			routes
		);
		const eventTriggers = config.triggers?.events;
		const targets = [
			...(wantWorkersDev ? ["workers.dev (enabled)"] : []),
			...(getWorkersDevEmail(config.workers_dev)
				? ["workers.dev email (enabled)"]
				: []),
			...routesOnly.map(renderRoute),
			...customDomainsOnly.map(renderRoute),
			...(crons === undefined
				? []
				: crons.length === 0
					? ["schedule: remove all"]
					: crons.map((cron) => `schedule: ${cron}`)),
			...(config.queues.producers ?? []).map(
				(producer) => `Producer for ${producer.queue ?? producer.binding}`
			),
			...(config.queues.consumers ?? []).map(
				(consumer) => `Consumer for ${consumer.queue}`
			),
			...ownedWorkflows.map((workflow) => `workflow: ${workflow.name}`),
			...(eventTriggers !== undefined
				? [`event triggers: ${eventTriggers.length}`]
				: []),
			...(config.addresses === undefined
				? []
				: config.addresses.length === 0
					? ["email routing addresses: remove all"]
					: [`email routing addresses: ${config.addresses.length}`]),
		];
		if (targets.length > 0) {
			logger.log(
				`--dry-run: no changes will be made. Would deploy ${scriptName} triggers:`
			);
			for (const target of targets) {
				logger.log(" ", target);
			}
		} else {
			logger.log(
				`--dry-run: no changes will be made. No targets to deploy for ${scriptName}.`
			);
		}
		return;
	}

	const { accountId } = props;
	assert(accountId);

	if (props.showDiff) {
		let remoteTriggersSnapshot: Record<string, JsonLike> | undefined;
		try {
			remoteTriggersSnapshot = await fetchRemoteTriggers(
				config,
				accountId,
				scriptName,
				routesOnly,
				customDomainsOnly
			);
		} catch (error) {
			if (props.dryRun) {
				throw error;
			}
			logger.warn(
				"Unable to fetch remote trigger configuration. Skipping trigger diff and continuing with deployment."
			);
			logger.debug(error);
		}

		displayTriggerDiff(
			remoteTriggersSnapshot,
			buildLocalTriggers(
				config,
				routes,
				routesOnly,
				customDomainsOnly,
				crons,
				remoteTriggersSnapshot
			)
		);
	}

	if (props.dryRun) {
		logger.log(`--dry-run: exiting now.`);
		return;
	}

	if (props.validated !== true) {
		await ensureQueuesExistByConfig(
			config,
			accountId,
			true,
			scriptName,
			props.queueCreateCommand
		);
	}

	const start = Date.now();

	const workerUrl = `/accounts/${accountId}/workers/scripts/${scriptName}`;

	const uploadMs = Date.now() - start;
	const deployments: Promise<TriggerDeployment>[] = [];
	const workflowDeployments: {
		name: string;
		deployment: Promise<TriggerDeployment>;
	}[] = [];
	const { wantWorkersDev, workersDevInSync, workersDevEmail } =
		await subdomainDeploy(
			props,
			accountId,
			scriptName,
			workerUrl,
			routes,
			deployments,
			props.firstDeploy
		);

	if (!wantWorkersDev && workersDevInSync && routesOnly.length !== 0) {
		// TODO is this true? How does last subdomain status affect route confict??
		// Why would we only need to validate route conflicts if didn't need to
		// disable the subdomain deployment?

		// if you get to this point it's because
		// you're trying to deploy a worker to a route
		// that's already bound to another worker.
		// so this thing is about finding workers that have
		// bindings to the routes you're trying to deploy to.
		//
		// the logic is kinda similar (read: duplicated) from publishRoutesFallback,
		// except here we know we have a good API token or whatever so we don't need
		// to bother with all the error handling tomfoolery.
		const routesWithOtherBindings: Record<string, string[]> = {};

		/**
		 * This queue ensures we limit how many concurrent fetch
		 * requests we're making to the Zones API.
		 */
		const queue = new PQueue({ concurrency: 10 });
		const queuePromises: Array<Promise<void>> = [];
		const zoneRoutesCache = new Map<
			string,
			Promise<Array<{ pattern: string; script: string }>>
		>();

		const zoneIdCache = new Map();
		for (const route of routesOnly) {
			queuePromises.push(
				queue.add(async () => {
					const zone = await getZoneForRoute(
						config,
						{ route, accountId },
						zoneIdCache
					);
					if (!zone) {
						return;
					}

					const routePattern =
						typeof route === "string" ? route : route.pattern;

					let routesInZone = zoneRoutesCache.get(zone.id);
					if (!routesInZone) {
						routesInZone = retryOnAPIFailure(
							() =>
								fetchListResult<{
									pattern: string;
									script: string;
								}>(config, `/zones/${zone.id}/workers/routes`),
							logger
						);
						zoneRoutesCache.set(zone.id, routesInZone);
					}

					(await routesInZone).forEach(({ script, pattern }) => {
						if (pattern === routePattern && script !== scriptName) {
							if (!(script in routesWithOtherBindings)) {
								routesWithOtherBindings[script] = [];
							}

							routesWithOtherBindings[script].push(pattern);
						}
					});
				})
			);
		}
		// using Promise.all() here instead of queue.onIdle() to ensure
		// we actually throw errors that occur within queued promises.
		await Promise.all(queuePromises);

		if (Object.keys(routesWithOtherBindings).length > 0) {
			let errorMessage =
				"Can't deploy routes that are assigned to another worker.\n";

			for (const worker in routesWithOtherBindings) {
				const assignedRoutes = routesWithOtherBindings[worker];
				errorMessage += `"${worker}" is already assigned to routes:\n${assignedRoutes
					.map((r) => `  - ${chalk.underline(r)}\n`)
					.join("")}`;
			}

			const resolution =
				"Unassign other workers from the routes you want to deploy to, and then try again.";
			const dashHref = chalk.blue.underline(
				`https://dash.cloudflare.com/${accountId}/workers/overview`
			);
			const dashLink = `Visit ${dashHref} to unassign a worker from a route.`;

			throw new UserError(`${errorMessage}\n${resolution}\n${dashLink}`, {
				telemetryMessage: "triggers deploy routes assigned",
			});
		}
	}

	if (!wantWorkersDev && ownedWorkflows.length > 0) {
		await getWorkersDevSubdomainIfAccessible(config, accountId, {
			configPath: config.configPath,
			registrationContext: "workflows",
		});
	}

	// Update routing table for the script.
	if (routesOnly.length > 0) {
		deployments.push(
			publishRoutes(config, routesOnly, {
				workerUrl,
				scriptName,
				accountId,
			}).then(
				() => {
					if (routesOnly.length > 10) {
						return {
							targets: routesOnly
								.slice(0, 9)
								.map((route) => renderRoute(route))
								.concat([`...and ${routesOnly.length - 9} more routes`]),
						};
					}
					return { targets: routesOnly.map((route) => renderRoute(route)) };
				},
				(error) => ({ category: "Routes", targets: [], error })
			)
		);
	}

	// Update custom domains for the script
	if (customDomainsOnly.length > 0) {
		deployments.push(
			publishCustomDomains(
				config,
				workerUrl,
				accountId,
				scriptName,
				customDomainsOnly
			).then(
				(result) => ({ ...result, category: "Custom domains" }),
				(error) => ({ category: "Custom domains", targets: [], error })
			)
		);
	}

	// Configure any schedules for the script.
	// If schedules is not defined then we just leave whatever is previously deployed alone.
	// If it is an empty array we will remove all schedules.
	if (crons) {
		deployments.push(
			fetchResult(config, `${workerUrl}/schedules`, {
				// Note: PUT will override previous schedules on this script.
				method: "PUT",
				body: JSON.stringify(crons.map((cron) => ({ cron }))),
				headers: {
					"Content-Type": "application/json",
				},
			}).then(
				() => ({
					targets: crons.map((trigger) => `schedule: ${trigger}`),
				}),
				(error) => ({ category: "Cron schedules", targets: [], error })
			)
		);
	}

	if (config.queues.producers && config.queues.producers.length) {
		deployments.push(
			...config.queues.producers.map((producer) =>
				Promise.resolve({
					targets: [`Producer for ${producer.queue ?? producer.binding}`],
				})
			)
		);
	}

	if (config.queues.consumers && config.queues.consumers.length) {
		const consumerUpdates = await updateQueueConsumers(
			config,
			accountId,
			scriptName,
			config,
			props.queueCreateCommand
		);
		deployments.push(
			...consumerUpdates.map((update) =>
				update.then((result) => ({
					...result,
					category: "Queue consumers",
				}))
			)
		);
	}

	for (const workflow of ownedWorkflows) {
		workflowDeployments.push({
			name: workflow.name,
			deployment: fetchResult(
				config,
				`/accounts/${accountId}/workflows/${workflow.name}`,
				{
					method: "PUT",
					body: JSON.stringify({
						script_name: scriptName,
						class_name: workflow.class_name,
						...(workflow.limits && { limits: workflow.limits }),
						...(workflow.concurrency && {
							concurrency: workflow.concurrency,
						}),
						...(workflow.schedules && {
							schedules: (Array.isArray(workflow.schedules)
								? workflow.schedules
								: [workflow.schedules]
							).map((cron) => ({ cron })),
						}),
						...(workflow.default_retention && {
							default_retention: workflow.default_retention,
						}),
						...(workflow.jurisdiction && {
							jurisdiction: workflow.jurisdiction,
						}),
					}),
					headers: {
						"Content-Type": "application/json",
					},
				}
			).then(
				() => ({
					category: "Workflows",
					targets: [`workflow: ${workflow.name}`],
				}),
				(error) => {
					if (
						error instanceof APIError &&
						error.code === WORKFLOW_CRON_REQUIRES_PAID_PLAN_CODE &&
						workflow.schedules
					) {
						error.preventReport();
						return {
							category: "Workflows",
							targets: [],
							error: new UserError(
								`Workflow "${workflow.name}" has "schedules" configured, but scheduled Workflows require a paid Workers plan.`,
								{
									cause: error,
									telemetryMessage:
										"triggers deploy workflow cron requires paid plan",
								}
							),
						};
					}

					if (
						error instanceof APIError &&
						error.code === WORKFLOW_JURISDICTION_IMMUTABLE_CODE &&
						workflow.jurisdiction
					) {
						error.preventReport();
						return {
							category: "Workflows",
							targets: [],
							error: new UserError(
								`Workflow "${workflow.name}" already exists with a different jurisdiction, and a Workflow's jurisdiction cannot be changed after it is created. Give the Workflow a new name, or delete the existing Workflow first, which also deletes its instances.`,
								{
									cause: error,
									telemetryMessage:
										"triggers deploy workflow jurisdiction immutable",
								}
							),
						};
					}

					return {
						category: "Workflows",
						resource: `Workflow "${workflow.name}"`,
						targets: [],
						error,
					};
				}
			),
		});
	}

	const completedWorkflowDeployments = await Promise.all(
		workflowDeployments.map(async ({ name, deployment }) => ({
			name,
			deployment: await deployment,
		}))
	);
	deployments.push(
		...completedWorkflowDeployments.map(({ deployment }) =>
			Promise.resolve(deployment)
		)
	);

	const eventTriggers = config.triggers?.events;
	const targetedWorkflowNames = new Set(
		eventTriggers?.flatMap((event) =>
			event.targets.map((target) => target.workflow_name)
		) ?? []
	);
	const failedTargetedWorkflowNames = completedWorkflowDeployments
		.filter(
			({ name, deployment }) =>
				deployment.error !== undefined && targetedWorkflowNames.has(name)
		)
		.map(({ name }) => name);

	if (eventTriggers !== undefined && failedTargetedWorkflowNames.length === 0) {
		deployments.push(
			fetchResult(
				config,
				`/accounts/${accountId}/triggers/${encodeURIComponent(scriptName)}`,
				{
					method: "PUT",
					body: JSON.stringify(
						eventTriggers.map((event) => ({
							...event,
							targets: event.targets.map((target) => ({
								...target,
								script_name: scriptName,
							})),
						}))
					),
					headers: { "Content-Type": "application/json" },
				}
			).then(
				() => ({
					category: "Event triggers",
					resource: `Worker "${scriptName}"`,
					targets: [`event triggers: ${eventTriggers.length}`],
				}),
				(error) => ({
					category: "Event triggers",
					resource: `Worker "${scriptName}"`,
					targets: [],
					error,
				})
			)
		);
	} else if (eventTriggers !== undefined) {
		const workflowLabel =
			failedTargetedWorkflowNames.length === 1 ? "Workflow" : "Workflows";
		const failedWorkflows = failedTargetedWorkflowNames
			.map((name) => `"${name}"`)
			.join(", ");

		deployments.push(
			Promise.resolve({
				category: "Event triggers",
				targets: [],
				error: new UserError(
					`Not updated because ${workflowLabel} ${failedWorkflows} failed to deploy.`,
					{
						telemetryMessage:
							"triggers deploy event update skipped after workflow failure",
					}
				),
			})
		);
	}

	const completedDeployments = await Promise.all(deployments);
	const deployMs = Date.now() - start - uploadMs;

	const workerName = scriptName;

	const targets = completedDeployments
		.flatMap((deployment) => deployment.targets)
		.map(
			// Append protocol only on workers.dev domains
			(target) => (target.endsWith("workers.dev") ? "https://" : "") + target
		);
	if (targets.length > 0) {
		logger.log(`Deployed ${workerName} triggers`, formatTime(deployMs));
		for (const target of targets) {
			logger.log(" ", target);
			if (target === workersDevEmail?.url) {
				logger.log(
					" ",
					`Email: ${workersDevEmail.address}${workersDevEmail.state}`
				);
			}
		}
	} else {
		logger.log("No targets deployed for", workerName, formatTime(deployMs));
	}

	const customDomainDeployment = completedDeployments.find(
		(deployment) => deployment.category === "Custom domains"
	);
	if (
		customDomainsOnly.some(
			(domain) =>
				"previews_enabled" in domain && domain.previews_enabled === true
		) &&
		customDomainDeployment !== undefined &&
		customDomainDeployment.changed === true &&
		customDomainDeployment.error === undefined
	) {
		logger.log(PREVIEW_DOMAIN_PROVISIONING_NOTE);
	}

	const failedDeployments = completedDeployments.filter(
		(deployment): deployment is TriggerDeployment & { error: Error } =>
			deployment.error !== undefined
	);

	try {
		await applyEmailRoutingAddresses({
			config,
			accountId,
			scriptName,
			workerTag: props.workerTag,
		});
	} catch (error) {
		if (failedDeployments.length === 0) {
			throw error;
		}

		failedDeployments.push({
			category: "Email routing",
			targets: [],
			error: error instanceof Error ? error : new Error(String(error)),
		});
	}

	if (failedDeployments.length > 0) {
		const failuresByCategory = new Map<
			string,
			(TriggerDeployment & { error: Error })[]
		>();

		for (const deployment of failedDeployments) {
			const category = deployment.category ?? "Other triggers";
			const categoryDeployments = failuresByCategory.get(category) ?? [];

			categoryDeployments.push(deployment);
			failuresByCategory.set(category, categoryDeployments);
		}

		const errors = failedDeployments.map((deployment) => deployment.error);
		const formattedFailures = [...failuresByCategory]
			.map(([category, categoryDeployments]) => {
				const messages = categoryDeployments
					.map((deployment) => {
						const resource = deployment.resource
							? `${deployment.resource}: `
							: "";
						const lines = [`    - ${resource}${deployment.error.message}`];

						if (deployment.error instanceof APIError) {
							lines.push(
								...deployment.error.notes.map((note) => `      - ${note.text}`)
							);
						}

						return lines.join("\n");
					})
					.join("\n");

				return `  ${category}:\n${messages}`;
			})
			.join("\n\n");

		throw new UserError(
			`Trigger configuration for "${workerName}" was only partially updated:\n\n${formattedFailures}\n\nSuccessful trigger changes were not rolled back.`,
			{
				cause: new AggregateError(errors),
				telemetryMessage: `triggers deploy partial failure: ${aggregateTelemetryMessages(errors)}`,
			}
		);
	}

	return targets;
}

type NormalizedRoute = {
	pattern: string;
	zone_name?: string;
	zone_id?: string;
	custom_domain?: boolean;
	enabled?: boolean;
	previews_enabled?: boolean;
};

/** Normalizes a route for comparison, excluding API-only fields. */
function normalizeRoute(route: Route): NormalizedRoute {
	if (typeof route === "string") {
		return { pattern: route };
	}
	const normalized: NormalizedRoute = { pattern: route.pattern };
	if ("zone_name" in route && route.zone_name) {
		normalized.zone_name = route.zone_name;
	}
	if ("zone_id" in route && route.zone_id) {
		normalized.zone_id = route.zone_id;
	}
	if (route.custom_domain) {
		normalized.custom_domain = true;
		normalized.enabled =
			("enabled" in route ? route.enabled : undefined) ?? true;
		normalized.previews_enabled =
			("previews_enabled" in route ? route.previews_enabled : undefined) ??
			false;
	}
	return normalized;
}

/** Orders normalized routes by their pattern for stable comparisons. */
function byPattern(firstRoute: NormalizedRoute, secondRoute: NormalizedRoute) {
	return firstRoute.pattern.localeCompare(secondRoute.pattern);
}

/** Compares explicit zone selections while omitting zones inferred by the API. */
async function normalizeRemoteRoutes(
	config: Config,
	accountId: string,
	remoteRoutes: Route[],
	localRoutes: Route[]
): Promise<NormalizedRoute[]> {
	const zoneIdCache = new Map<string, Promise<string | null>>();
	const normalizedRoutes = await Promise.all(
		remoteRoutes.map(async (route) => {
			const normalized = normalizeRoute(route);
			const matchingRoute = localRoutes.find(
				(candidate) =>
					(typeof candidate === "string" ? candidate : candidate.pattern) ===
					normalized.pattern
			);
			if (matchingRoute === undefined) {
				return normalized;
			}
			const localRoute = normalizeRoute(matchingRoute);
			if (localRoute.zone_id) {
				const zone = await getZoneForRoute(
					config,
					{ route, accountId },
					zoneIdCache
				);
				normalized.zone_id = zone?.id;
				delete normalized.zone_name;
			} else {
				delete normalized.zone_id;
				if (!localRoute.zone_name) {
					delete normalized.zone_name;
				}
			}
			return normalized;
		})
	);
	return normalizedRoutes.sort(byPattern);
}

/** Returns `workers_dev` for the trigger diff: an object only when the email part is set. */
function workersDevTrigger(
	url: boolean,
	email: boolean | null | undefined
): JsonLike {
	return typeof email === "boolean" ? { url, email } : url;
}

/**
 * Builds the normalized local trigger configuration to compare with the remote.
 */
function buildLocalTriggers(
	config: Config,
	routes: Route[],
	routesOnly: Route[],
	customDomainsOnly: CustomDomainRoute[],
	crons: string[] | undefined,
	remoteTriggers: Record<string, JsonLike> = {}
): Record<string, JsonLike> {
	const { workers_dev, preview_urls } = getSubdomainValuesAPIMock(
		config.workers_dev,
		config.preview_urls,
		routes
	);
	const triggers: Record<string, JsonLike> = {
		...remoteTriggers,
		workers_dev: workersDevTrigger(
			workers_dev,
			getWorkersDevEmail(config.workers_dev)
		),
		preview_urls,
	};

	const normalizedRoutes = routesOnly.map(normalizeRoute).sort(byPattern);
	if (normalizedRoutes.length > 0) {
		triggers.routes = normalizedRoutes;
	}

	const normalizedCustomDomains = customDomainsOnly
		.map(normalizeRoute)
		.sort(byPattern);
	if (normalizedCustomDomains.length > 0) {
		triggers.custom_domains = normalizedCustomDomains;
	}

	if (crons !== undefined) {
		triggers.crons = [...crons].sort();
	}

	return triggers;
}

/**
 * Fetches and normalizes the deployed routes, domains, crons and subdomain settings.
 */
async function fetchRemoteTriggers(
	config: Config,
	accountId: string,
	workerName: string,
	localRoutes: Route[],
	localCustomDomains: CustomDomainRoute[]
): Promise<Record<string, JsonLike>> {
	const [routes, customDomains, subdomainStatus, cronTriggers] =
		await Promise.all([
			localRoutes.length > 0
				? fetchResult<Route[]>(
						config,
						`/accounts/${accountId}/workers/scripts/${workerName}/routes?show_zonename=true`
					)
				: [],
			localCustomDomains.length > 0
				? fetchPagedListResult<{
						hostname: string;
						zone_id: string;
						zone_name: string;
						enabled: boolean;
						previews_enabled: boolean;
					}>(
						config,
						`/accounts/${accountId}/workers/domains/records`,
						{},
						new URLSearchParams({
							service: workerName,
							environment: "production",
						})
					)
				: [],
			// The Worker resource (`getWorkerSubdomain`) does not return the email part.
			retryOnAPIFailure(
				() =>
					fetchResult<WorkerSubdomain>(
						config,
						`/accounts/${accountId}/workers/scripts/${workerName}/subdomain`
					),
				logger
			),
			fetchResult<{ schedules: { cron: string }[] }>(
				config,
				`/accounts/${accountId}/workers/scripts/${workerName}/schedules`
			),
		]);
	const [normalizedRoutes, normalizedCustomDomains] = await Promise.all([
		normalizeRemoteRoutes(config, accountId, routes, localRoutes),
		normalizeRemoteRoutes(
			config,
			accountId,
			customDomains.map((domain) => ({
				pattern: domain.hostname,
				zone_id: domain.zone_id,
				zone_name: domain.zone_name,
				custom_domain: true,
				enabled: domain.enabled,
				previews_enabled: domain.previews_enabled,
			})),
			localCustomDomains
		),
	]);
	return {
		workers_dev: workersDevTrigger(
			subdomainStatus.enabled,
			subdomainStatus.email_enabled
		),
		preview_urls: subdomainStatus.previews_enabled,
		routes: normalizedRoutes,
		custom_domains: normalizedCustomDomains,
		crons: cronTriggers.schedules.map((schedule) => schedule.cron).sort(),
	};
}

/**
 * Displays the differences between the deployed and local trigger configurations.
 */
function displayTriggerDiff(
	remoteTriggers: Record<string, JsonLike> | undefined,
	localTriggers: Record<string, JsonLike>
): void {
	if (!remoteTriggers) {
		return;
	}

	// When only one side has the email part, compare both sides as objects, so the diff shows the email
	// part and not a change of the whole value.
	if (typeof remoteTriggers.workers_dev !== typeof localTriggers.workers_dev) {
		for (const triggers of [remoteTriggers, localTriggers]) {
			if (typeof triggers.workers_dev === "boolean") {
				triggers.workers_dev = { url: triggers.workers_dev };
			}
		}
	}

	const diff = diffJsonObjects(remoteTriggers, localTriggers);

	logger.log("");
	if (diff) {
		logger.log(
			`Trigger changes (remote ${chalk.red("\u2192")} local):\n${diff}`
		);
	} else {
		logger.log(
			"No changes detected to routes, custom domains, cron schedules, workers.dev, or Preview URLs."
		);
	}
}

/**
 * Collapse the telemetry labels of a set of inner errors into a single sorted,
 * deduplicated string. Each `UserError` contributes its own `telemetryMessage`;
 * anything else contributes `"non-user error"`.
 */
function aggregateTelemetryMessages(errors: Error[]): string {
	const labels = errors.map((error) =>
		error instanceof UserError && error.telemetryMessage
			? error.telemetryMessage
			: "non-user error"
	);
	return Array.from(new Set(labels)).sort().join(", ");
}

/**
 * Short text for each `email_inactive_reason` that Wrangler knows. The API can add values,
 * and Wrangler shows a value that it does not know as plain "off".
 */
const WORKERS_DEV_EMAIL_ROUTE_DISABLED_REASONS: Record<string, string> = {
	workers_dev_disabled: "the workers.dev URL is off",
	email_off: "email is turned off",
	email_unset: "email is not turned on",
	not_deployed: "the Worker has no deployment",
	version_without_email: "a deployed version does not export email()",
};

/**
 * Returns the state after the workers.dev email address: empty when it receives mail, otherwise
 * " (off)" with the reason when Wrangler knows it.
 */
function formatWorkersDevEmailState(
	routeEnabled: boolean,
	reason: string | undefined
): string {
	if (routeEnabled) {
		return "";
	}
	const text =
		reason !== undefined &&
		Object.hasOwn(WORKERS_DEV_EMAIL_ROUTE_DISABLED_REASONS, reason)
			? WORKERS_DEV_EMAIL_ROUTE_DISABLED_REASONS[reason]
			: undefined;
	return text === undefined ? " (off)" : ` (off: ${text})`;
}

/**
 * Returns the URL part of `workers_dev`, which is the whole value in its boolean form.
 */
export function getWorkersDevUrl(
	config_workers_dev: Config["workers_dev"]
): boolean | undefined {
	return typeof config_workers_dev === "object"
		? config_workers_dev.url
		: config_workers_dev;
}

/**
 * Returns the email part of `workers_dev`. It is only set in the object form.
 * When it is undefined, a deploy resets a stored value to the default.
 */
export function getWorkersDevEmail(
	config_workers_dev: Config["workers_dev"]
): boolean | undefined {
	return typeof config_workers_dev === "object"
		? config_workers_dev.email
		: undefined;
}

/**
 * Throws when `workers_dev.email` is on but the workers.dev URL is off for this deployment. The
 * email address needs the URL, as in the dashboard. It runs at deploy time, so it sees the routes of
 * the deployed environment, including routes from `--route`.
 *
 * @param config_workers_dev The `workers_dev` setting
 * @param routes The routes of this deployment
 * @param workersDevConfigFieldName The name of the `workers_dev` setting in the consumer's config
 * @param telemetryMessage The telemetry message of the error
 */
export function validateWorkersDevEmail(
	config_workers_dev: Config["workers_dev"],
	routes: Route[],
	workersDevConfigFieldName: string,
	telemetryMessage: string
): void {
	if (
		getWorkersDevEmail(config_workers_dev) !== true ||
		getSubdomainValues(config_workers_dev, undefined, routes).workers_dev
	) {
		return;
	}
	throw new UserError(
		`"${workersDevConfigFieldName}.email" is true, but the workers.dev URL is off by default because this deployment has routes. The workers.dev email address needs the workers.dev URL: set "${workersDevConfigFieldName}.url" to true.`,
		{ telemetryMessage }
	);
}

// getSubdomainValues returns the values for workers_dev and preview_urls.
// Defaults are computed at the API level.
export function getSubdomainValues(
	config_workers_dev: Config["workers_dev"],
	config_preview_urls: boolean | undefined,
	routes: Route[]
): {
	workers_dev: boolean;
	preview_urls?: boolean;
} {
	const defaultWorkersDev = routes.length === 0; // Default to true only if there aren't any routes defined.
	const workers_dev = getWorkersDevUrl(config_workers_dev) ?? defaultWorkersDev;
	const defaultPreviewUrls = undefined; // Undefined lets the API compute the default.
	const preview_urls = config_preview_urls ?? defaultPreviewUrls;
	return {
		workers_dev,
		preview_urls,
	};
}

// getSubdomainValuesAPIMock returns the values for workers_dev and preview_urls.
// Mimics the logic in the API, ideally we would obtain defaults from the API.
export function getSubdomainValuesAPIMock(
	config_workers_dev: Config["workers_dev"],
	config_preview_urls: boolean | undefined,
	routes: Route[]
): {
	workers_dev: boolean;
	preview_urls: boolean;
} {
	const defaultWorkersDev = routes.length === 0; // Default to true only if there aren't any routes defined.
	const workers_dev = getWorkersDevUrl(config_workers_dev) ?? defaultWorkersDev;
	const defaultPreviewUrls = defaultWorkersDev; // Default to workers_dev status.
	const preview_urls = config_preview_urls ?? defaultPreviewUrls;
	return {
		workers_dev,
		preview_urls,
	};
}

/**
 * Renders the warning shown when the configured workers.dev state differs from
 * the remotely configured state.
 *
 * @param beforeEnabled Whether workers.dev was enabled before the deployment.
 * @param afterEnabled Whether workers.dev is enabled for the deployment.
 * @returns Consumer-specific guidance for making the setting explicit.
 */
export function renderWorkersDevDefaultWarning(
	beforeEnabled: boolean,
	afterEnabled: boolean,
	configFile: string,
	workersDevConfigFieldName: string,
	workersDevConfigAssignment: (value: boolean) => string
): string {
	const workersDevAssignment = workersDevConfigAssignment(beforeEnabled);
	const status = (enabled: boolean, past: boolean) => {
		if (past) {
			return enabled ? "enabled" : "disabled";
		} else {
			return enabled ? "enable" : "disable";
		}
	};

	return [
		`Because '${workersDevConfigFieldName}' is not in your ${configFile}, it will be ${status(afterEnabled, true)} for this deployment by default.`,
		`To override this setting, you can ${status(beforeEnabled, false)} workers.dev by explicitly setting '${workersDevAssignment}' in your ${configFile}.`,
	].join("\n");
}

/**
 * Renders the warning shown when the default changes the workers.dev URL and `workers_dev` is an
 * object without `url`. It names only that part, because a boolean would remove the email part. It
 * describes the change instead of an assignment, because the syntax depends on the config file.
 */
function renderWorkersDevUrlDefaultWarning(
	beforeEnabled: boolean,
	wantEmail: boolean | undefined,
	configFile: string,
	workersDevConfigFieldName: string
): string {
	const field = `${workersDevConfigFieldName}.url`;
	return [
		`Because '${field}' is not in your ${configFile}, it will be ${beforeEnabled ? "disabled" : "enabled"} for this deployment by default.`,
		`To override this setting, you can ${beforeEnabled ? "enable" : "disable"} workers.dev by setting '${field}' to ${beforeEnabled} in your ${configFile}.${
			wantEmail && !beforeEnabled
				? ` The workers.dev email address needs the workers.dev URL, so also set '${workersDevConfigFieldName}.email' to false.`
				: ""
		}`,
	].join("\n");
}

/**
 * Renders the warning shown when a deploy resets a stored workers.dev email setting, because the
 * config does not set it. The setting can be changed outside the config, for example in the
 * dashboard, which does not create a version, so the remote config diff does not show it.
 *
 * @param storedEnabled The stored email setting that the deploy resets.
 * @param workersDevEnabled Whether the workers.dev URL is on for the deployment.
 * @param configFile The name of the config file.
 * @param workersDevConfigFieldName The name of the `workers_dev` setting in the consumer's config.
 * @returns The warning text.
 */
export function renderWorkersDevEmailDefaultWarning(
	storedEnabled: boolean,
	workersDevEnabled: boolean,
	configFile: string,
	workersDevConfigFieldName: string
): string {
	const state = storedEnabled ? "on" : "off";
	return [
		`Because '${workersDevConfigFieldName}.email' is not in your ${configFile}, the workers.dev email address of this Worker will be reset to its default (off during the beta) for this deployment. It was turned ${state}, for example in the dashboard.`,
		`To keep it ${state}, set '${workersDevConfigFieldName}.email' to ${storedEnabled} in your ${configFile}.${
			storedEnabled && !workersDevEnabled
				? ` The address also needs the workers.dev URL, so set '${workersDevConfigFieldName}.url' to true.`
				: ""
		}`,
	].join("\n");
}

async function validateSubdomainMixedState(
	scriptName: string,
	before: { workers_dev: boolean; preview_urls: boolean },
	after: { workers_dev: boolean; preview_urls: boolean },
	previewURLSuffix: string | undefined,
	firstDeploy: boolean,
	configFile: string,
	previewUrlsConfigAssignment: (value: boolean) => string
): Promise<{
	workers_dev: boolean;
	preview_urls: boolean;
}> {
	const changed =
		after.workers_dev !== before.workers_dev ||
		after.preview_urls !== before.preview_urls;

	// Early return if config values are the same as remote values (so we only warn on change)
	if (!changed) {
		return after;
	}

	// Early return if check disabled through environment variable.
	if (getSubdomainMixedStateCheckDisabled()) {
		return after;
	}

	// Early return if non-interactive or CI
	if (isNonInteractiveOrCI()) {
		return after;
	}

	// Early return if this is the first deploy
	if (firstDeploy) {
		return after;
	}

	// Early return if config values are the same (e.g. both true or both false, not in mixed state)
	if (after.workers_dev === after.preview_urls) {
		return after;
	}

	const previewUrl = previewURLSuffix
		? `https://<VERSION_PREFIX>${previewURLSuffix}`
		: `https://<VERSION_PREFIX>-${scriptName}.<YOUR_SUBDOMAIN>.workers.dev`;

	// Scenario 1: User disables workers.dev while having preview URLs enabled
	if (!after.workers_dev && after.preview_urls) {
		logger.warn(
			[
				"You are disabling the 'workers.dev' subdomain for this Worker, but Preview URLs are still enabled.",
				"Preview URLs will automatically generate a unique, shareable link for each new version which will be accessible at:",
				`  ${previewUrl}`,
				"",
				`To prevent this Worker from being unintentionally public, you may want to disable the Preview URLs as well by setting \`${previewUrlsConfigAssignment(false)}\` in your ${configFile}.`,
			].join("\n")
		);
	}

	// Scenario 2: User enables workers.dev when Preview URLs are off
	if (after.workers_dev && !after.preview_urls) {
		logger.warn(
			[
				"You are enabling the 'workers.dev' subdomain for this Worker, but Preview URLs are still disabled.",
				"Preview URLs will automatically generate a unique, shareable link for each new version which will be accessible at:",
				`  ${previewUrl}`,
				"",
				`You may want to enable the Preview URLs as well by setting \`${previewUrlsConfigAssignment(true)}\` in your ${configFile}.`,
			].join("\n")
		);
	}

	return after;
}

/**
 * Writes the subdomain settings of a Worker and returns the stored state. Occasionally this
 * request fails because of an internal API error, so it is retried a few times. An undefined
 * `emailEnabled` omits the field, so the API keeps the stored value.
 */
function updateWorkerSubdomain(
	config: Config,
	workerUrl: string,
	settings: { enabled: boolean; previews_enabled?: boolean },
	emailEnabled: boolean | null | undefined
): Promise<WorkerSubdomain> {
	return retryOnAPIFailure(
		async () =>
			fetchResult<WorkerSubdomain>(config, `${workerUrl}/subdomain`, {
				method: "POST",
				body: JSON.stringify({ ...settings, email_enabled: emailEnabled }),
				headers: {
					"Content-Type": "application/json",
					"Cloudflare-Workers-Script-Api-Date": "2025-08-01",
				},
			}),
		logger
	);
}

/**
 * Writes the subdomain settings of a Worker, with the email part of `workers_dev`, and returns
 * the stored state.
 *
 * @param wantEmail The email part of the config. When it is undefined, the deploy resets a stored
 * value to the default, and warns first when `warnOnReset` is true.
 */
async function setWorkerSubdomain(
	props: TriggerProps,
	workerUrl: string,
	settings: { enabled: boolean; previews_enabled?: boolean },
	wantEmail: boolean | undefined,
	warnOnReset: boolean,
	configFile: string
): Promise<WorkerSubdomain> {
	const update = (emailEnabled: boolean | null | undefined) =>
		updateWorkerSubdomain(props.config, workerUrl, settings, emailEnabled);

	if (wantEmail === undefined) {
		// Omit the email part first: the API keeps the stored value and returns it, so the deploy can
		// warn before it clears a value that was set outside the config, such as in the dashboard. A
		// stored value that is not a boolean (unset, or an account without the feature) needs no
		// second request.
		const stored = await update(undefined);
		if (typeof stored.email_enabled !== "boolean") {
			return stored;
		}
		if (warnOnReset) {
			logger.warn(
				renderWorkersDevEmailDefaultWarning(
					stored.email_enabled,
					settings.enabled,
					configFile,
					props.workersDevConfigFieldName
				)
			);
		}
		return update(null);
	}

	try {
		return await update(wantEmail);
	} catch (error) {
		// During the beta, the API refuses `email: true` for accounts that are not in the beta.
		// Apply the rest of the subdomain settings without the email part, and keep the stored value.
		if (
			!(error instanceof APIError) ||
			error.code !== WORKERS_DEV_EMAIL_NOT_ENTITLED_CODE
		) {
			throw error;
		}
		logger.warn(
			[
				`Could not set the workers.dev email address of this Worker, so "${props.workersDevConfigFieldName}.email" was not applied:`,
				...error.notes.map((note) => `  ${note.text}`),
			].join("\n")
		);
		return update(undefined);
	}
}

async function subdomainDeploy(
	props: TriggerProps,
	accountId: string,
	scriptName: string,
	workerUrl: string,
	routes: Route[],
	deployments: Promise<TriggerDeployment>[],
	firstDeploy: boolean
) {
	const { config } = props;
	const displayConfigFileName = configFileName(
		config.configPath,
		config.userConfigPath
	);

	// Get desired subdomain enablement status.

	const { workers_dev: wantWorkersDev, preview_urls: wantPreviews } =
		getSubdomainValues(config.workers_dev, config.preview_urls, routes);
	const wantEmail = getWorkersDevEmail(config.workers_dev);
	const before = await getWorkerSubdomain(config, accountId, scriptName, {
		fallbackToScriptOnNotFound: firstDeploy,
	});

	// workers.dev URL is only set if we want to deploy to workers.dev.
	let workersDevHostname: string | undefined;
	if (wantWorkersDev) {
		workersDevHostname = before.url
			? new URL(before.url).hostname
			: `${scriptName}.${await getWorkersDevSubdomain(config, accountId, {
					configPath: config.configPath,
				})}`;
		deployments.push(
			Promise.resolve({
				targets: [workersDevHostname],
			})
		);
	}

	const after = await setWorkerSubdomain(
		props,
		workerUrl,
		{ enabled: wantWorkersDev, previews_enabled: wantPreviews },
		wantEmail,
		!firstDeploy,
		displayConfigFileName
	);

	// Warn about mismatching config and current values.
	if (
		!firstDeploy &&
		getWorkersDevUrl(config.workers_dev) === undefined &&
		after.enabled !== before.enabled
	) {
		logger.warn(
			typeof config.workers_dev === "object"
				? renderWorkersDevUrlDefaultWarning(
						before.enabled,
						wantEmail,
						displayConfigFileName,
						props.workersDevConfigFieldName
					)
				: renderWorkersDevDefaultWarning(
						before.enabled,
						after.enabled,
						displayConfigFileName,
						props.workersDevConfigFieldName,
						props.workersDevConfigAssignment
					)
		);
	}

	if (
		!firstDeploy &&
		config.preview_urls == undefined &&
		after.previews_enabled !== before.previews_enabled
	) {
		const status = (enabled: boolean, past: boolean) => {
			if (past) {
				return enabled ? "enabled" : "disabled";
			} else {
				return enabled ? "enable" : "disable";
			}
		};
		logger.warn(
			[
				`Because your 'workers.dev' route is ${status(after.enabled, true)} and your '${props.previewUrlsConfigFieldName}' setting is not in your ${displayConfigFileName}, Preview URLs will be ${status(after.previews_enabled, true)} for this deployment by default.`,
				`To override this setting, you can ${status(before.previews_enabled, false)} Preview URLs by explicitly setting '${props.previewUrlsConfigAssignment(before.previews_enabled)}' in your ${displayConfigFileName}.`,
			].join("\n")
		);
	}

	// Warn about mixed status.
	await validateSubdomainMixedState(
		scriptName,
		{ workers_dev: before.enabled, preview_urls: before.previews_enabled },
		{ workers_dev: after.enabled, preview_urls: after.previews_enabled },
		before.preview_url_suffix,
		firstDeploy,
		displayConfigFileName,
		props.previewUrlsConfigAssignment
	);

	// The API decides whether the address receives mail (`email_active`) and why not. The
	// response is read after the write and the deploy, so it has the new state. Wrangler prints the
	// address when it receives mail, or when email is on but the address does not receive mail.
	const workersDevEmail =
		workersDevHostname !== undefined &&
		after.email_active !== undefined &&
		(after.email_active || after.email_enabled === true)
			? {
					url: `https://${workersDevHostname}`,
					address: workersDevHostname.replace(".", "@"),
					state: formatWorkersDevEmailState(
						after.email_active,
						after.email_inactive_reason
					),
				}
			: undefined;

	return {
		wantWorkersDev,
		wantPreviews,
		workersDevInSync: before.enabled === after.enabled,
		previewsInSync: before.previews_enabled === after.previews_enabled,
		workersDevEmail,
	};
}

export function validateEventTriggerTargets(
	config: Config,
	scriptName: string
): void {
	const ownedWorkflowNames = new Set(
		getWorkflowsOwnedByScript(config, scriptName).map(({ name }) => name)
	);
	for (const event of config.triggers?.events ?? []) {
		for (const target of event.targets) {
			if (!ownedWorkflowNames.has(target.workflow_name)) {
				throw new UserError(
					`Event trigger "${event.type}" targets Workflow "${target.workflow_name}", but that Workflow is not defined by this Worker.\n\nAdd it to the "workflows" configuration or remove the event trigger target.`,
					{
						telemetryMessage:
							"triggers deploy event target workflow not defined",
					}
				);
			}
		}
	}
}
