import { UserError } from "@cloudflare/workers-utils";
import { toApiComplianceRegion } from "@cloudflare/workers-utils/compliance";
import {
	type RawConfig,
	type ContainerApp,
	type DurableObjectContainerImage,
	type Exports,
} from "@cloudflare/workers-utils/config";
import { isParsedUnsafeBinding } from "./schema";
import type {
	ParsedCloudflareConfig,
	ParsedContainerConfig,
	ParsedSettings,
	ParsedWorkerConfig,
} from "./schema";
import type { Json } from "./utils";

const ROLLOUT_KIND_MAP = {
	"full-auto": "full_auto",
	"full-manual": "full_manual",
	none: "none",
} as const;

/**
 * Convert a parsed `@cloudflare/config` config into a Wrangler `RawConfig`.
 *
 * The caller is responsible for resolving any function/promise wrappers and
 * parsing the configuration before passing it in.
 *
 * @param config The parsed configuration.
 * @returns The corresponding Wrangler `RawConfig`.
 */
export function convertToWranglerConfig(
	config: ParsedCloudflareConfig
): RawConfig {
	const result: RawConfig = {};
	const { worker, containers = [] } = config;

	if (worker !== undefined) {
		convertTopLevel(worker, result);
		convertBindingsAndAssets(worker, result);
		convertExports(worker, result);
		convertDomains(worker, result);
		convertTriggers(worker, result);
		convertTailConsumers(worker, result);
	}

	convertSettings(config, result);
	if (containers.length > 0) {
		result.containers = containers.map((container) =>
			convertContainer(container)
		);
	}

	return result;
}

function convertContainer(container: ParsedContainerConfig): ContainerApp {
	const converted: ContainerApp = {
		name: container.name,
	};

	if (container.observability !== undefined) {
		converted.observability = convertContainerObservability(
			container.observability
		);
	}
	if (container.unsafe !== undefined) {
		converted.unsafe = container.unsafe;
	}
	if (container.ssh !== undefined) {
		converted.ssh = container.ssh;
	}
	if (container.authorizedKeys !== undefined) {
		converted.authorized_keys = container.authorizedKeys.map(
			({ name, publicKey }) => ({ name, public_key: publicKey })
		);
	}
	if (container.schedulingPolicy === "durable-object") {
		converted.scheduling_policy = "durable_object";
		if (container.images !== undefined) {
			converted.images = Object.fromEntries(
				Object.entries(container.images).map(([name, image]) => [
					name,
					convertDurableObjectContainerImage(image),
				])
			);
		}
		return converted;
	}

	converted.image =
		"dockerfile" in container.image
			? container.image.dockerfile
			: container.image.reference;
	if (container.maxInstances !== undefined) {
		converted.max_instances = container.maxInstances;
	}
	if ("dockerfile" in container.image) {
		if (container.image.buildContext !== undefined) {
			converted.image_build_context = container.image.buildContext;
		}
		if (container.image.buildVars !== undefined) {
			converted.image_vars = container.image.buildVars;
		}
	}
	if (container.instanceType !== undefined) {
		if (typeof container.instanceType === "string") {
			converted.instance_type = container.instanceType;
		} else {
			const instanceType: Exclude<
				NonNullable<ContainerApp["instance_type"]>,
				string
			> = {};
			if (container.instanceType.vcpu !== undefined) {
				instanceType.vcpu = container.instanceType.vcpu;
			}
			if (container.instanceType.memoryMib !== undefined) {
				instanceType.memory_mib = container.instanceType.memoryMib;
			}
			if (container.instanceType.diskMb !== undefined) {
				instanceType.disk_mb = container.instanceType.diskMb;
			}
			converted.instance_type = instanceType;
		}
	}
	if (container.schedulingPolicy !== undefined) {
		converted.scheduling_policy = container.schedulingPolicy;
	}
	if (container.constraints !== undefined) {
		converted.constraints = container.constraints;
	}
	if (container.rollout !== undefined) {
		if (container.rollout.kind !== undefined) {
			converted.rollout_kind = ROLLOUT_KIND_MAP[container.rollout.kind];
		}
		if (container.rollout.stepPercentage !== undefined) {
			converted.rollout_step_percentage = container.rollout.stepPercentage;
		}
		if (container.rollout.activeGracePeriod !== undefined) {
			converted.rollout_active_grace_period =
				container.rollout.activeGracePeriod;
		}
	}

	return converted;
}

type DurableObjectInputImage = NonNullable<
	Extract<
		ParsedContainerConfig,
		{ schedulingPolicy: "durable-object" }
	>["images"]
>[string];

function convertDurableObjectContainerImage(
	image: DurableObjectInputImage
): DurableObjectContainerImage {
	if ("reference" in image) {
		const converted: DurableObjectContainerImage = { image: image.reference };
		if (image.jurisdictions !== undefined) {
			converted.jurisdictions = image.jurisdictions;
		}
		return converted;
	}

	const converted: DurableObjectContainerImage = {
		dockerfile: image.dockerfile,
	};
	if (image.buildContext !== undefined) {
		converted.build_context = image.buildContext;
	}
	if (image.buildVars !== undefined) {
		converted.build_vars = image.buildVars;
	}
	if (image.jurisdictions !== undefined) {
		converted.jurisdictions = image.jurisdictions;
	}
	return converted;
}

function convertContainerObservability(
	observability: NonNullable<ParsedContainerConfig["observability"]>
): NonNullable<ContainerApp["observability"]> {
	const converted: NonNullable<ContainerApp["observability"]> = {};
	if (observability.enabled !== undefined) {
		converted.enabled = observability.enabled;
	}
	if (observability.logs !== undefined) {
		converted.logs = observability.logs;
	}
	if (
		"targetInstancePercentage" in observability &&
		observability.targetInstancePercentage !== undefined
	) {
		converted.target_instance_percentage =
			observability.targetInstancePercentage;
	}
	if (
		"targetInstanceCount" in observability &&
		observability.targetInstanceCount !== undefined
	) {
		converted.target_instance_count = observability.targetInstanceCount;
	}
	return converted;
}

/**
 * Merge a parsed settings config's fields (`account_id`, `compliance_region`)
 * onto an existing Wrangler `RawConfig`.
 */
function convertSettings(settings: ParsedSettings, result: RawConfig): void {
	if (settings.accountId !== undefined) {
		result.account_id = settings.accountId;
	}
	if (settings.complianceRegion !== undefined) {
		result.compliance_region = toApiComplianceRegion(settings.complianceRegion);
	}
}

// ═══════════════════════════════════════════════════════════════════════════
// TOP-LEVEL FIELDS
// ═══════════════════════════════════════════════════════════════════════════

function convertTopLevel(config: ParsedWorkerConfig, result: RawConfig): void {
	if (config.name !== undefined) {
		result.name = config.name;
	}
	if (typeof config.entrypoint === "string") {
		result.main = config.entrypoint;
	}
	if (config.compatibilityDate !== undefined) {
		result.compatibility_date = config.compatibilityDate;
	}
	if (config.compatibilityFlags !== undefined) {
		result.compatibility_flags = config.compatibilityFlags;
	}
	if (config.workersDev !== undefined) {
		result.workers_dev = config.workersDev;
	}
	if (config.previewUrls !== undefined) {
		result.preview_urls = config.previewUrls;
	}
	if (config.logpush !== undefined) {
		result.logpush = config.logpush;
	}
	if (config.experimental?.firstPartyWorker !== undefined) {
		result.first_party_worker = config.experimental.firstPartyWorker;
	}
	if (config.placement !== undefined) {
		// `placement` shapes match 1:1 between the two configs.
		result.placement = config.placement;
	}
	if (config.limits !== undefined) {
		const limits: NonNullable<RawConfig["limits"]> = {};
		if (config.limits.cpuMs !== undefined) {
			limits.cpu_ms = config.limits.cpuMs;
		}
		if (config.limits.subrequests !== undefined) {
			limits.subrequests = config.limits.subrequests;
		}
		result.limits = limits;
	}
	if (config.observability !== undefined) {
		result.observability = convertObservability(config.observability);
	}
	if (config.access !== undefined) {
		result.access = config.access;
	}
	if (config.images?.urlTransformations !== undefined) {
		const { enabled, allowedOrigins } = config.images.urlTransformations;
		result.images = {
			...result.images,
			url_transformations: omitUndefined({
				enabled,
				allowed_origins: allowedOrigins,
			}),
		};
	}
	if (config.cache !== undefined) {
		type RawCacheConfig = NonNullable<RawConfig["cache"]>;
		const cache: RawCacheConfig = {
			enabled: config.cache.enabled,
		};
		if (config.cache.crossVersionCache !== undefined) {
			cache.cross_version_cache = config.cache.crossVersionCache;
		}
		result.cache = cache;
	}
	if (config.unsafe !== undefined) {
		result.unsafe = convertUnsafeTopLevel(config.unsafe);
	}
}

function convertObservability(
	observability: NonNullable<ParsedWorkerConfig["observability"]>
): NonNullable<RawConfig["observability"]> {
	const out: NonNullable<RawConfig["observability"]> = {};
	if (observability.enabled !== undefined) {
		out.enabled = observability.enabled;
	}
	if (observability.headSamplingRate !== undefined) {
		out.head_sampling_rate = observability.headSamplingRate;
	}
	if (observability.redactQueryString !== undefined) {
		out.redact_query_string = observability.redactQueryString;
	}
	if (observability.issues !== undefined) {
		out.issues = { enabled: observability.issues.enabled };
	}
	if (observability.logs !== undefined) {
		const logs: NonNullable<NonNullable<RawConfig["observability"]>["logs"]> =
			{};
		const { logs: src } = observability;
		if (src.enabled !== undefined) {
			logs.enabled = src.enabled;
		}
		if (src.headSamplingRate !== undefined) {
			logs.head_sampling_rate = src.headSamplingRate;
		}
		if (src.invocationLogs !== undefined) {
			logs.invocation_logs = src.invocationLogs;
		}
		if (src.persist !== undefined) {
			logs.persist = src.persist;
		}
		if (src.destinations !== undefined) {
			logs.destinations = src.destinations;
		}
		out.logs = logs;
	}
	if (observability.traces !== undefined) {
		const traces: NonNullable<
			NonNullable<RawConfig["observability"]>["traces"]
		> = {};
		const { traces: src } = observability;
		if (src.enabled !== undefined) {
			traces.enabled = src.enabled;
		}
		if (src.headSamplingRate !== undefined) {
			traces.head_sampling_rate = src.headSamplingRate;
		}
		if (src.persist !== undefined) {
			traces.persist = src.persist;
		}
		if (src.destinations !== undefined) {
			traces.destinations = src.destinations;
		}
		out.traces = traces;
	}
	return out;
}

function convertUnsafeTopLevel(
	unsafe: NonNullable<ParsedWorkerConfig["unsafe"]>
): NonNullable<RawConfig["unsafe"]> {
	const out: NonNullable<RawConfig["unsafe"]> = {};
	if (unsafe.metadata !== undefined) {
		out.metadata = unsafe.metadata;
	}
	if (unsafe.capnp !== undefined) {
		if ("compiledSchema" in unsafe.capnp && unsafe.capnp.compiledSchema) {
			out.capnp = { compiled_schema: unsafe.capnp.compiledSchema };
		} else if ("basePath" in unsafe.capnp && unsafe.capnp.basePath) {
			out.capnp = {
				base_path: unsafe.capnp.basePath,
				source_schemas: unsafe.capnp.sourceSchemas ?? [],
			};
		}
	}
	return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// BINDINGS + ASSETS
// ═══════════════════════════════════════════════════════════════════════════

function convertBindingsAndAssets(
	config: ParsedWorkerConfig,
	result: RawConfig
): void {
	let assetsBindingName: string | undefined;

	const env = config.env ?? {};

	// Accumulators for array bindings.
	const kvNamespaces: NonNullable<RawConfig["kv_namespaces"]> = [];
	const d1Databases: NonNullable<RawConfig["d1_databases"]> = [];
	const r2Buckets: NonNullable<RawConfig["r2_buckets"]> = [];
	const vectorize: NonNullable<RawConfig["vectorize"]> = [];
	const mtlsCertificates: NonNullable<RawConfig["mtls_certificates"]> = [];
	const hyperdrive: NonNullable<RawConfig["hyperdrive"]> = [];
	const pipelines: NonNullable<RawConfig["pipelines"]> = [];
	const k2: NonNullable<RawConfig["k2"]> = [];
	const flagship: NonNullable<RawConfig["flagship"]> = [];
	const realtimekit: NonNullable<RawConfig["realtimekit"]> = [];
	const aiSearch: NonNullable<RawConfig["ai_search"]> = [];
	const aiSearchNamespaces: NonNullable<RawConfig["ai_search_namespaces"]> = [];
	const agentMemory: NonNullable<RawConfig["agent_memory"]> = [];
	const analyticsEngineDatasets: NonNullable<
		RawConfig["analytics_engine_datasets"]
	> = [];
	const artifacts: NonNullable<RawConfig["artifacts"]> = [];
	const dispatchNamespaces: NonNullable<RawConfig["dispatch_namespaces"]> = [];
	const secretsStoreSecrets: NonNullable<RawConfig["secrets_store_secrets"]> =
		[];
	const sendEmail: NonNullable<RawConfig["send_email"]> = [];
	const vpcServices: NonNullable<RawConfig["vpc_services"]> = [];
	const vpcNetworks: NonNullable<RawConfig["vpc_networks"]> = [];
	const oidcTokens: NonNullable<RawConfig["oidc_tokens"]> = [];
	const federatedCredentials: NonNullable<RawConfig["federated_credentials"]> =
		[];
	const workerLoaders: NonNullable<RawConfig["worker_loaders"]> = [];
	const ratelimits: NonNullable<RawConfig["ratelimits"]> = [];
	const services: NonNullable<RawConfig["services"]> = [];
	const durableObjectBindings: NonNullable<
		NonNullable<RawConfig["durable_objects"]>["bindings"]
	> = [];
	const workflows: NonNullable<RawConfig["workflows"]> = [];
	const queueProducers: NonNullable<
		NonNullable<RawConfig["queues"]>["producers"]
	> = [];
	const logfwdrBindings: NonNullable<
		NonNullable<RawConfig["logfwdr"]>["bindings"]
	> = [];
	const unsafeBindings: NonNullable<
		NonNullable<RawConfig["unsafe"]>["bindings"]
	> = [];
	const vars: Record<string, string | Json> = {};
	const secretsRequired: string[] = [];

	for (const [name, binding] of Object.entries(env)) {
		if (isParsedUnsafeBinding(binding)) {
			unsafeBindings.push({
				...binding,
				name,
				type: binding.type.slice("unsafe:".length),
			});
			continue;
		}

		switch (binding.type) {
			case "agent-memory": {
				agentMemory.push(
					omitUndefined({
						binding: name,
						namespace: binding.namespace,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "ai": {
				result.ai = omitUndefined({
					binding: name,
					remote: binding.dev?.remote,
				});
				break;
			}
			case "ai-search": {
				aiSearch.push(
					omitUndefined({
						binding: name,
						instance_name: binding.name,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "ai-search-namespace": {
				aiSearchNamespaces.push(
					omitUndefined({
						binding: name,
						namespace: binding.namespace,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "analytics-engine-dataset": {
				analyticsEngineDatasets.push(
					omitUndefined({
						binding: name,
						dataset: binding.name,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "artifacts": {
				artifacts.push(
					omitUndefined({
						binding: name,
						namespace: binding.namespace,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "assets": {
				assetsBindingName = name;
				break;
			}
			case "browser": {
				result.browser = omitUndefined({
					binding: name,
					remote: binding.dev?.remote,
				});
				break;
			}
			case "analytics-sql": {
				result.analytics = omitUndefined({
					binding: name,
					remote: binding.dev?.remote,
				});
				break;
			}
			case "d1": {
				d1Databases.push(
					omitUndefined({
						binding: name,
						database_id: binding.id,
						database_name: binding.name,
						jurisdiction: binding.jurisdiction,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "dispatch-namespace": {
				const entry: (typeof dispatchNamespaces)[number] = {
					binding: name,
					namespace: binding.namespace,
				};
				if (binding.outbound) {
					entry.outbound = omitUndefined({
						service: binding.outbound.worker,
						parameters: binding.outbound.parameters,
					});
				}
				if (binding.dev?.remote !== undefined) {
					entry.remote = binding.dev.remote;
				}
				dispatchNamespaces.push(entry);
				break;
			}
			case "durable-object": {
				durableObjectBindings.push({
					name,
					class_name: binding.exportName,
					script_name: binding.worker,
				});
				break;
			}
			case "flagship": {
				flagship.push(
					omitUndefined({
						binding: name,
						app_id: binding.id,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "realtime-kit": {
				realtimekit.push(
					omitUndefined({
						binding: name,
						app_id: binding.id,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "hyperdrive": {
				hyperdrive.push(
					omitUndefined({
						binding: name,
						id: binding.id,
						remote: binding.dev?.remote,
						localConnectionString: binding.dev?.connectionString,
					})
				);
				break;
			}
			case "images": {
				result.images = omitUndefined({
					...result.images,
					binding: name,
					remote: binding.dev?.remote,
				});
				break;
			}
			case "json": {
				vars[name] = binding.value as Json;
				break;
			}
			case "kv": {
				kvNamespaces.push(
					omitUndefined({
						binding: name,
						id: binding.id,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "logfwdr": {
				logfwdrBindings.push({ name, destination: binding.destination });
				break;
			}
			case "media": {
				result.media = omitUndefined({
					binding: name,
					remote: binding.dev?.remote,
				});
				break;
			}
			case "otlp": {
				result.otlp = omitUndefined({
					binding: name,
					remote: binding.dev?.remote,
				});
				break;
			}
			case "mtls-certificate": {
				mtlsCertificates.push(
					omitUndefined({
						binding: name,
						certificate_id: binding.id,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "oidc-token": {
				oidcTokens.push(
					omitUndefined({
						binding: name,
						audience: binding.audience,
						alg: binding.alg,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "federated-credential": {
				switch (binding.provider) {
					case "aws":
						federatedCredentials.push(
							omitUndefined({
								binding: name,
								provider: binding.provider,
								role_arn: binding.roleArn,
								region: binding.region,
								audience: binding.audience,
								remote: binding.dev?.remote,
							})
						);
						break;
					case "gcp":
						federatedCredentials.push(
							omitUndefined({
								binding: name,
								provider: binding.provider,
								workload_identity_provider: binding.workloadIdentityProvider,
								service_account: binding.serviceAccount,
								scopes: binding.scopes,
								subject: binding.subject,
								target_url: binding.targetUrl,
								audience: binding.audience,
								remote: binding.dev?.remote,
							})
						);
						break;
					case "anthropic":
						federatedCredentials.push(
							omitUndefined({
								binding: name,
								provider: binding.provider,
								organization_id: binding.organizationId,
								federation_rule_id: binding.federationRuleId,
								service_account_id: binding.serviceAccountId,
								workspace_id: binding.workspaceId,
								audience: binding.audience,
								remote: binding.dev?.remote,
							})
						);
						break;
					case "openai":
						federatedCredentials.push(
							omitUndefined({
								binding: name,
								provider: binding.provider,
								identity_provider_id: binding.identityProviderId,
								service_account_id: binding.serviceAccountId,
								audience: binding.audience,
								remote: binding.dev?.remote,
							})
						);
						break;
					case "azure":
						federatedCredentials.push(
							omitUndefined({
								binding: name,
								provider: binding.provider,
								tenant_id: binding.tenantId,
								client_id: binding.clientId,
								audience: binding.audience,
								remote: binding.dev?.remote,
							})
						);
						break;
				}
				break;
			}
			case "pipeline": {
				pipelines.push(
					omitUndefined({
						binding: name,
						stream: binding.streamId,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "k2": {
				k2.push(
					omitUndefined({
						binding: name,
						stream: binding.id,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "queue": {
				queueProducers.push(
					omitUndefined({
						binding: name,
						queue: binding.name,
						delivery_delay: binding.deliveryDelay,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "rate-limit": {
				ratelimits.push(
					omitUndefined({
						name,
						namespace_id: binding.namespace,
						simple: binding.simple,
						scope: binding.scope,
					})
				);
				break;
			}
			case "r2": {
				const experimentalS3Credentials =
					binding.dev?.experimentalS3Credentials;
				r2Buckets.push(
					omitUndefined({
						binding: name,
						bucket_name: binding.name,
						jurisdiction: binding.jurisdiction,
						remote: binding.dev?.remote,
						local_dev:
							experimentalS3Credentials === undefined
								? undefined
								: {
										experimental_s3_credentials: experimentalS3Credentials,
									},
					})
				);
				break;
			}
			case "secret": {
				secretsRequired.push(name);
				break;
			}
			case "secrets-store-secret": {
				secretsStoreSecrets.push({
					binding: name,
					store_id: binding.storeId,
					secret_name: binding.secretName,
				});
				break;
			}
			case "send-email": {
				sendEmail.push(
					omitUndefined({
						name,
						destination_address: binding.destinationAddress,
						allowed_destination_addresses: binding.allowedDestinationAddresses,
						allowed_sender_addresses: binding.allowedSenderAddresses,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "stream": {
				result.stream = omitUndefined({
					binding: name,
					remote: binding.dev?.remote,
				});
				break;
			}
			case "text": {
				vars[name] = binding.value;
				break;
			}
			case "vectorize": {
				vectorize.push(
					omitUndefined({
						binding: name,
						index_name: binding.name,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "version-metadata": {
				result.version_metadata = { binding: name };
				break;
			}
			case "vpc-service": {
				vpcServices.push(
					omitUndefined({
						binding: name,
						service_id: binding.id,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "vpc-network": {
				// The schema's `superRefine` guarantees exactly one of `tunnelId`
				// or `networkId` is defined, so an `else` branch on the
				// `tunnelId` check is sufficient.
				if (binding.tunnelId !== undefined) {
					vpcNetworks.push(
						omitUndefined({
							binding: name,
							tunnel_id: binding.tunnelId,
							remote: binding.dev?.remote,
						})
					);
				} else if (binding.networkId !== undefined) {
					vpcNetworks.push(
						omitUndefined({
							binding: name,
							network_id: binding.networkId,
							remote: binding.dev?.remote,
						})
					);
				}
				break;
			}
			case "worker": {
				services.push(
					omitUndefined({
						binding: name,
						service: binding.worker,
						entrypoint: binding.exportName,
						props: binding.props,
						remote: binding.dev?.remote,
					})
				);
				break;
			}
			case "worker-loader": {
				workerLoaders.push({ binding: name });
				break;
			}
			case "workflow": {
				workflows.push({
					binding: name,
					name: binding.name,
					class_name: binding.exportName,
					script_name: binding.worker,
				});
				break;
			}
		}
	}

	// Attach accumulated array bindings if non-empty.
	if (kvNamespaces.length) {
		result.kv_namespaces = kvNamespaces;
	}
	if (d1Databases.length) {
		result.d1_databases = d1Databases;
	}
	if (r2Buckets.length) {
		result.r2_buckets = r2Buckets;
	}
	if (vectorize.length) {
		result.vectorize = vectorize;
	}
	if (mtlsCertificates.length) {
		result.mtls_certificates = mtlsCertificates;
	}
	if (hyperdrive.length) {
		result.hyperdrive = hyperdrive;
	}
	if (pipelines.length) {
		result.pipelines = pipelines;
	}
	if (k2.length) {
		result.k2 = k2;
	}
	if (flagship.length) {
		result.flagship = flagship;
	}
	if (realtimekit.length) {
		result.realtimekit = realtimekit;
	}
	if (aiSearch.length) {
		result.ai_search = aiSearch;
	}
	if (aiSearchNamespaces.length) {
		result.ai_search_namespaces = aiSearchNamespaces;
	}
	if (agentMemory.length) {
		result.agent_memory = agentMemory;
	}
	if (analyticsEngineDatasets.length) {
		result.analytics_engine_datasets = analyticsEngineDatasets;
	}
	if (artifacts.length) {
		result.artifacts = artifacts;
	}
	if (dispatchNamespaces.length) {
		result.dispatch_namespaces = dispatchNamespaces;
	}
	if (secretsStoreSecrets.length) {
		result.secrets_store_secrets = secretsStoreSecrets;
	}
	if (sendEmail.length) {
		result.send_email = sendEmail;
	}
	if (vpcServices.length) {
		result.vpc_services = vpcServices;
	}
	if (vpcNetworks.length) {
		result.vpc_networks = vpcNetworks;
	}
	if (oidcTokens.length) {
		result.oidc_tokens = oidcTokens;
	}
	if (federatedCredentials.length) {
		result.federated_credentials = federatedCredentials;
	}
	if (workerLoaders.length) {
		result.worker_loaders = workerLoaders;
	}
	if (ratelimits.length) {
		result.ratelimits = ratelimits;
	}
	if (services.length) {
		result.services = services;
	}
	if (durableObjectBindings.length) {
		result.durable_objects = { bindings: durableObjectBindings };
	}
	if (workflows.length) {
		result.workflows = workflows;
	}
	if (queueProducers.length) {
		result.queues = { ...(result.queues ?? {}), producers: queueProducers };
	}
	if (logfwdrBindings.length) {
		result.logfwdr = { bindings: logfwdrBindings };
	}
	if (unsafeBindings.length) {
		result.unsafe = { ...(result.unsafe ?? {}), bindings: unsafeBindings };
	}
	if (Object.keys(vars).length) {
		result.vars = vars;
	}
	if (secretsRequired.length) {
		result.secrets = { required: secretsRequired };
	}

	// Merge top-level `assets` config with the assets binding name.
	if (config.assets !== undefined || assetsBindingName !== undefined) {
		const assets: NonNullable<RawConfig["assets"]> = {};
		if (assetsBindingName !== undefined) {
			assets.binding = assetsBindingName;
		}
		if (config.assets?.htmlHandling !== undefined) {
			assets.html_handling = config.assets.htmlHandling;
		}
		if (config.assets?.notFoundHandling !== undefined) {
			assets.not_found_handling = config.assets.notFoundHandling;
		}
		if (config.assets?.basePath !== undefined) {
			assets.base_path = config.assets.basePath;
		}
		if (config.assets?.runWorkerFirst !== undefined) {
			assets.run_worker_first = config.assets.runWorkerFirst;
		}
		result.assets = assets;
	}
}

// ═══════════════════════════════════════════════════════════════════════════
// EXPORTS (Workers + Durable Objects)
// ═══════════════════════════════════════════════════════════════════════════

function convertExports(config: ParsedWorkerConfig, result: RawConfig): void {
	const exports = config.exports;
	if (!exports) {
		return;
	}

	const converted: Exports = {};
	const unknownExports: typeof exports = {};
	for (const [exportName, value] of Object.entries(exports)) {
		if (value.type === "worker") {
			converted[exportName] = value;
			continue;
		}
		if (value.type === "workflow") {
			const { defaultRetention, events, ...workflow } = value;
			if (events?.length) {
				result.triggers ??= {};
				result.triggers.events ??= [];
				result.triggers.events.push(
					...events.map((event) => ({
						type: event.type,
						...(event.filter === undefined
							? {}
							: {
									filter: omitUndefined({
										namespace: event.filter.namespace,
										repo_name: event.filter.repoName,
									}),
								}),
						targets: [{ type: "workflow" as const, workflow_name: value.name }],
					}))
				);
			}
			converted[exportName] = {
				...workflow,
				...(defaultRetention !== undefined && {
					default_retention: {
						...(defaultRetention.successRetention !== undefined && {
							success_retention: defaultRetention.successRetention,
						}),
						...(defaultRetention.errorRetention !== undefined && {
							error_retention: defaultRetention.errorRetention,
						}),
					},
				}),
			};
			continue;
		}

		if (value.type !== "durable-object") {
			unknownExports[exportName] = value;
			continue;
		}
		switch (value.state) {
			case undefined:
			case "created": {
				converted[exportName] = {
					type: "durable-object",
					storage: value.storage,
					...(value.storage === "sqlite" &&
						value.container !== undefined && { container: value.container }),
				};
				break;
			}
			case "deleted": {
				converted[exportName] = {
					type: "durable-object",
					state: "deleted",
				};
				break;
			}
			case "renamed": {
				converted[exportName] = {
					type: "durable-object",
					state: "renamed",
					renamed_to: value.renamedTo,
				};
				break;
			}
			case "transferred": {
				converted[exportName] = {
					type: "durable-object",
					state: "transferred",
					transferred_to: value.transferredTo,
				};
				break;
			}
			case "expecting-transfer": {
				converted[exportName] = {
					type: "durable-object",
					state: "expecting-transfer",
					storage: value.storage,
					transfer_from: value.transferFrom,
					...(value.storage === "sqlite" &&
						value.container !== undefined && { container: value.container }),
				};
				break;
			}
		}
	}
	if (Object.keys(unknownExports).length > 0) {
		throw new UserError(
			"Unknown export types found: " +
				Object.entries(unknownExports)
					.map(([exportName, { type }]) => `- ${exportName} : ${type}`)
					.join("\n"),
			{
				telemetryMessage: "Unknown export types found",
			}
		);
	}

	if (Object.keys(converted).length > 0) {
		result.exports = converted;
	}
}

// ═══════════════════════════════════════════════════════════════════════════
// TRIGGERS (scheduled + fetch + queue consumer + email + connect)
// ═══════════════════════════════════════════════════════════════════════════

function convertTriggers(config: ParsedWorkerConfig, result: RawConfig): void {
	const triggers = config.triggers;
	if (!triggers || triggers.length === 0) {
		return;
	}

	const crons: string[] = [];
	const routes: NonNullable<RawConfig["routes"]> = result.routes
		? [...result.routes]
		: [];
	const queueConsumers: NonNullable<
		NonNullable<RawConfig["queues"]>["consumers"]
	> = result.queues?.consumers ? [...result.queues.consumers] : [];
	const connectHandlers: NonNullable<RawConfig["connect"]> = result.connect
		? [...result.connect]
		: [];
	let addresses: string[] | undefined;

	for (const trigger of triggers) {
		switch (trigger.type) {
			case "email": {
				addresses ??= [];
				addresses.push(...trigger.addresses);
				break;
			}
			case "scheduled": {
				crons.push(trigger.schedule);
				break;
			}
			case "fetch": {
				if (trigger.zone === undefined) {
					routes.push(trigger.pattern);
				} else if (trigger.zone.includes(".")) {
					routes.push({ pattern: trigger.pattern, zone_name: trigger.zone });
				} else {
					routes.push({ pattern: trigger.pattern, zone_id: trigger.zone });
				}
				break;
			}
			case "queue": {
				queueConsumers.push(
					omitUndefined({
						queue: trigger.name,
						dead_letter_queue: trigger.deadLetterQueue,
						max_batch_size: trigger.maxBatchSize,
						max_batch_timeout: trigger.maxBatchTimeout,
						max_concurrency: trigger.maxConcurrency,
						max_retries: trigger.maxRetries,
						retry_delay: trigger.retryDelay,
						visibility_timeout_ms: trigger.visibilityTimeoutMs,
					})
				);
				break;
			}
			case "connect": {
				connectHandlers.push(
					omitUndefined({
						protocol: trigger.protocol,
						port: trigger.port,
						address: trigger.address,
						...(trigger.protocol === "udp"
							? {
									idle_timeout_ms: trigger.idleTimeoutMs,
									max_pending_bytes: trigger.maxPendingBytes,
								}
							: {}),
					})
				);
				break;
			}
		}
	}

	if (crons.length) {
		result.triggers = { ...result.triggers, crons };
	}
	if (routes.length) {
		result.routes = routes;
	}
	if (queueConsumers.length) {
		result.queues = { ...(result.queues ?? {}), consumers: queueConsumers };
	}
	if (connectHandlers.length) {
		result.connect = connectHandlers;
	}
	// An empty array removes managed addresses; undefined means no email trigger.
	if (addresses !== undefined) {
		result.addresses = addresses;
	}
}

// ═══════════════════════════════════════════════════════════════════════════
// DOMAINS (top-level domains -> custom-domain routes)
// ═══════════════════════════════════════════════════════════════════════════

function convertDomains(config: ParsedWorkerConfig, result: RawConfig): void {
	if (!config.domains || config.domains.length === 0) {
		return;
	}
	const routes: NonNullable<RawConfig["routes"]> = result.routes
		? [...result.routes]
		: [];
	for (const domain of config.domains) {
		routes.push(
			typeof domain === "string"
				? { pattern: domain, custom_domain: true }
				: {
						pattern: domain.hostname,
						custom_domain: true,
						enabled: domain.production,
						previews_enabled: domain.previews,
					}
		);
	}
	result.routes = routes;
}

// ═══════════════════════════════════════════════════════════════════════════
// TAIL CONSUMERS
// ═══════════════════════════════════════════════════════════════════════════

function convertTailConsumers(
	config: ParsedWorkerConfig,
	result: RawConfig
): void {
	const tailConsumers = config.tailConsumers ?? [];
	if (tailConsumers.length > 0) {
		result.tail_consumers = tailConsumers.map((consumer) => ({
			service: consumer.worker,
		}));
	}
	const streamingTailConsumers =
		config.experimental?.streamingTailConsumers ?? [];
	if (streamingTailConsumers.length > 0) {
		result.streaming_tail_consumers = streamingTailConsumers.map(
			(consumer) => ({ service: consumer.worker })
		);
	}
}

// ═══════════════════════════════════════════════════════════════════════════
// UTILITIES
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Strip keys whose value is `undefined`. Returns a new object preserving the
 * input's value type.
 */
function omitUndefined<T extends Record<string, unknown>>(obj: T): T {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(obj)) {
		if (value !== undefined) {
			out[key] = value;
		}
	}
	return out as T;
}
