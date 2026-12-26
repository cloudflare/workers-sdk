import { stripVTControlCharacters } from "node:util";
import chalk from "chalk";
import { extractBindingsOfType, isUnsafeBindingType } from "./binding-utils";
import { resolveBindingRemote } from "./config/binding-local-support";
import { getBindingTypeFriendlyName } from "./config/validation";
import type { ContainerApp } from "./config/environment";
import type { Binding } from "./types";
import type { CfSendEmailBindings, CfTailConsumer } from "./worker";

const { dim, white } = chalk;
const brandColor = chalk.hex("#BD5B08");

/**
 * Tracks whether we have already explained the connected status
 */
let isConnectedStatusExplained = false;

export type PrintBindingsOptions = {
	log: (message: string) => void;
	tailConsumers?: CfTailConsumer[];
	streamingTailConsumers?: CfTailConsumer[];
	containers?: ContainerApp[];
	containersDisabled?: boolean;
	registry?: Record<string, { debugPortAddress?: string }> | null;
	local?: boolean;
	isMultiWorker?: boolean;
	remoteBindingsDisabled?: boolean;
	name?: string;
	provisioning?: boolean;
	warnIfNoBindings?: boolean;
	unsafeMetadata?: Record<string, unknown>;
};

/**
 * Print all the bindings a worker would have access to.
 * Accepts the flat binding record used by StartDevWorkerInput["bindings"].
 */
export function printBindings(
	bindings: Record<string, Binding> | undefined,
	options: PrintBindingsOptions
) {
	const {
		containers = [],
		log,
		streamingTailConsumers = [],
		tailConsumers = [],
	} = options;
	const context = options;
	let hasConnectionStatus = false;

	const isMultiWorker = context.isMultiWorker ?? false;
	const getMode = createGetMode({
		isProvisioning: context.provisioning,
		isLocalDev: context.local,
	});
	const truncate = (item: string | Record<string, unknown>, maxLength = 40) => {
		const s = typeof item === "string" ? item : JSON.stringify(item);
		if (s.length < maxLength) {
			return s;
		}

		return `${s.substring(0, maxLength - 3)}...`;
	};

	const output: {
		name: string;
		type: string;
		value: string | undefined | symbol;
		mode: string | undefined;
	}[] = [];

	// Extract bindings by type
	const data_blobs = extractBindingsOfType("data_blob", bindings);
	const durable_objects = extractBindingsOfType(
		"durable_object_namespace",
		bindings
	);
	const workflows = extractBindingsOfType("workflow", bindings);
	const kv_namespaces = extractBindingsOfType("kv_namespace", bindings);
	const send_email = extractBindingsOfType("send_email", bindings);
	const queues = extractBindingsOfType("queue", bindings);
	const d1_databases = extractBindingsOfType("d1", bindings);
	const vectorize = extractBindingsOfType("vectorize", bindings);
	const ai_search_namespaces = extractBindingsOfType(
		"ai_search_namespace",
		bindings
	);
	const ai_search = extractBindingsOfType("ai_search", bindings);
	const agent_memory = extractBindingsOfType("agent_memory", bindings);
	const hyperdrive = extractBindingsOfType("hyperdrive", bindings);
	const r2_buckets = extractBindingsOfType("r2_bucket", bindings);
	const logfwdr = extractBindingsOfType("logfwdr", bindings);
	const secrets_store_secrets = extractBindingsOfType(
		"secrets_store_secret",
		bindings
	);
	const artifacts = extractBindingsOfType("artifacts", bindings);
	const services = extractBindingsOfType("service", bindings);
	const vpc_services = extractBindingsOfType("vpc_service", bindings);
	const vpc_networks = extractBindingsOfType("vpc_network", bindings);
	const oidc_tokens = extractBindingsOfType("oidc_token", bindings);
	const federated_credentials = extractBindingsOfType(
		"federated_credential",
		bindings
	);
	const analytics_engine_datasets = extractBindingsOfType(
		"analytics_engine",
		bindings
	);
	const text_blobs = extractBindingsOfType("text_blob", bindings);
	const browser = extractBindingsOfType("browser", bindings);
	const analytics = extractBindingsOfType("analytics", bindings);
	const images = extractBindingsOfType("images", bindings);
	const stream = extractBindingsOfType("stream", bindings);
	const ai = extractBindingsOfType("ai", bindings);
	const version_metadata = extractBindingsOfType("version_metadata", bindings);
	// Extract all vars (plain_text, json, secret_text) together to preserve insertion order
	const vars = Object.entries(bindings ?? {})
		.filter(
			([_, binding]) =>
				binding.type === "plain_text" ||
				binding.type === "json" ||
				binding.type === "secret_text"
		)
		.map(([name, binding]) => ({
			binding: name,
			...(binding as
				| Extract<Binding, { type: "plain_text" }>
				| Extract<Binding, { type: "json" }>
				| Extract<Binding, { type: "secret_text" }>),
		}));
	const wasm_modules = extractBindingsOfType("wasm_module", bindings);
	const dispatch_namespaces = extractBindingsOfType(
		"dispatch_namespace",
		bindings
	);
	const mtls_certificates = extractBindingsOfType("mtls_certificate", bindings);
	const pipelines = extractBindingsOfType("pipeline", bindings);
	const k2 = extractBindingsOfType("k2", bindings);
	const ratelimits = extractBindingsOfType("ratelimit", bindings);
	const assets = extractBindingsOfType("assets", bindings);
	const unsafe_hello_world = extractBindingsOfType(
		"unsafe_hello_world",
		bindings
	);
	const flagship = extractBindingsOfType("flagship", bindings);
	const realtimekit = extractBindingsOfType("realtimekit", bindings);
	const otlp = extractBindingsOfType("otlp", bindings);
	const media = extractBindingsOfType("media", bindings);
	const worker_loaders = extractBindingsOfType("worker_loader", bindings);

	// Extract generic unsafe bindings (type starts with "unsafe_" but isn't "unsafe_hello_world")
	const unsafe_bindings = Object.entries(bindings ?? {})
		.filter(
			([_, binding]) =>
				isUnsafeBindingType(binding.type) &&
				binding.type !== "unsafe_hello_world"
		)
		.map(([name, binding]) => ({ name, ...binding }));

	if (data_blobs.length > 0) {
		output.push(
			...data_blobs.map(({ binding, source }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("data_blob"),
				value: "contents" in source ? "<Buffer>" : truncate(source.path),
				mode: getMode({ isSimulatedLocally: true }),
			}))
		);
	}

	if (durable_objects.length > 0) {
		output.push(
			...durable_objects.map(({ name, class_name, script_name }) => {
				let value = class_name;
				let mode = undefined;
				if (script_name) {
					if (context.local && context.registry !== null) {
						const registryDefinition = context.registry?.[script_name];

						hasConnectionStatus = true;
						if (registryDefinition && registryDefinition.debugPortAddress) {
							value += `, defined in ${script_name}`;
							mode = getMode({ isSimulatedLocally: true, connected: true });
						} else {
							value += `, defined in ${script_name}`;
							mode = getMode({ isSimulatedLocally: true, connected: false });
						}
					} else {
						value += `, defined in ${script_name}`;
						mode = getMode({ isSimulatedLocally: true });
					}
				} else {
					mode = getMode({ isSimulatedLocally: true });
				}

				return {
					name,
					type: getBindingTypeFriendlyName("durable_object_namespace"),
					value: value,
					mode,
				};
			})
		);
	}

	if (workflows.length > 0) {
		output.push(
			...workflows.map(({ class_name, script_name, binding }) => {
				let value = class_name;
				if (script_name) {
					value += ` (defined in ${script_name})`;
				}

				return {
					name: binding,
					type: getBindingTypeFriendlyName("workflow"),
					value: value,
					mode: getMode({
						isSimulatedLocally: true,
					}),
				};
			})
		);
	}

	if (kv_namespaces.length > 0) {
		output.push(
			...kv_namespaces.map(({ binding, id, remote }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("kv_namespace"),
					value: id,
					mode: getMode({
						isSimulatedLocally: context.remoteBindingsDisabled || !remote,
					}),
				};
			})
		);
	}

	if (send_email.length > 0) {
		output.push(
			...send_email.map((emailBinding: CfSendEmailBindings) => {
				const destination_address =
					"destination_address" in emailBinding
						? emailBinding.destination_address
						: undefined;
				const allowed_destination_addresses =
					"allowed_destination_addresses" in emailBinding
						? emailBinding.allowed_destination_addresses
						: undefined;
				const allowed_sender_addresses =
					"allowed_sender_addresses" in emailBinding
						? emailBinding.allowed_sender_addresses
						: undefined;
				let value =
					destination_address ||
					allowed_destination_addresses?.join(", ") ||
					"unrestricted";

				if (allowed_sender_addresses) {
					value += ` - senders: ${allowed_sender_addresses.join(", ")}`;
				}
				return {
					name: emailBinding.name,
					type: getBindingTypeFriendlyName("send_email"),
					value,
					mode: getMode({
						isSimulatedLocally:
							context.remoteBindingsDisabled || !emailBinding.remote,
					}),
				};
			})
		);
	}

	if (queues.length > 0) {
		output.push(
			...queues.map(({ binding, queue_name, remote }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("queue"),
					value: queue_name,
					mode: getMode({
						isSimulatedLocally: context.remoteBindingsDisabled || !remote,
					}),
				};
			})
		);
	}

	if (d1_databases.length > 0) {
		output.push(
			...d1_databases.map(
				({
					binding,
					database_name,
					database_id,
					preview_database_id,
					remote,
				}) => {
					const value =
						typeof database_id == "symbol"
							? database_id
							: (preview_database_id ?? database_name ?? database_id);

					return {
						name: binding,
						type: getBindingTypeFriendlyName("d1"),
						mode: getMode({
							isSimulatedLocally: context.remoteBindingsDisabled || !remote,
						}),
						value,
					};
				}
			)
		);
	}

	if (vectorize.length > 0) {
		output.push(
			...vectorize.map(({ binding, index_name, remote }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("vectorize"),
					value: index_name,
					mode: getMode({
						isSimulatedLocally:
							remote && !context.remoteBindingsDisabled ? false : undefined,
					}),
				};
			})
		);
	}

	if (ai_search_namespaces.length > 0) {
		output.push(
			...ai_search_namespaces.map(({ binding, namespace }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("ai_search_namespace"),
				// Preserve `namespace` as-is so `typeof === "symbol"` handling
				// downstream can render INHERIT_SYMBOL as `"inherited"`. Using
				// `String(namespace)` would stringify it to
				// `"Symbol(inherit_binding)"` and defeat that check.
				value: namespace ?? undefined,
				mode: getMode({ isSimulatedLocally: false }),
			}))
		);
	}

	if (ai_search.length > 0) {
		output.push(
			...ai_search.map(({ binding, instance_name }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("ai_search"),
				value: instance_name ? String(instance_name) : undefined,
				mode: getMode({ isSimulatedLocally: false }),
			}))
		);
	}

	if (agent_memory.length > 0) {
		output.push(
			...agent_memory.map(({ binding, namespace }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("agent_memory"),
				value: namespace ?? undefined,
				mode: getMode({ isSimulatedLocally: false }),
			}))
		);
	}

	if (hyperdrive.length > 0) {
		output.push(
			...hyperdrive.map(({ binding, id, remote }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("hyperdrive"),
					value: id,
					mode: getMode({
						isSimulatedLocally: context.remoteBindingsDisabled || !remote,
					}),
				};
			})
		);
	}

	if (vpc_services.length > 0) {
		output.push(
			...vpc_services.map(({ binding, service_id, remote }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("vpc_service"),
					value: service_id,
					mode: getMode({
						isSimulatedLocally:
							remote && !context.remoteBindingsDisabled ? false : undefined,
					}),
				};
			})
		);
	}

	if (vpc_networks.length > 0) {
		output.push(
			...vpc_networks.map(({ binding, tunnel_id, network_id, remote }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("vpc_network"),
					value: tunnel_id ?? network_id,
					mode: getMode({
						isSimulatedLocally:
							remote && !context.remoteBindingsDisabled ? false : undefined,
					}),
				};
			})
		);
	}

	if (oidc_tokens.length > 0) {
		output.push(
			...oidc_tokens.map(({ binding, audience, alg, remote }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("oidc_token"),
					value: alg === undefined ? audience : `${audience}, ${alg}`,
					// There is no local signer. A remote proxy session issues tokens
					// for the deployed Worker's development identity.
					mode: getMode({
						isSimulatedLocally:
							remote && !context.remoteBindingsDisabled ? false : undefined,
					}),
				};
			})
		);
	}

	if (federated_credentials.length > 0) {
		output.push(
			...federated_credentials.map((credential) => {
				return {
					name: credential.binding,
					type: getBindingTypeFriendlyName("federated_credential"),
					value: describeFederatedCredential(credential),
					// Like oidc_tokens: there's no local signer, so only a remote proxy
					// session gets credentials, for the Worker's development identity.
					mode: getMode({
						isSimulatedLocally:
							credential.remote && !context.remoteBindingsDisabled
								? false
								: undefined,
					}),
				};
			})
		);
	}

	if (r2_buckets.length > 0) {
		output.push(
			...r2_buckets.map(({ binding, bucket_name, jurisdiction, remote }) => {
				const value =
					typeof bucket_name === "symbol"
						? bucket_name
						: bucket_name
							? `${bucket_name}${jurisdiction ? ` (${jurisdiction})` : ""}`
							: undefined;

				return {
					name: binding,
					type: getBindingTypeFriendlyName("r2_bucket"),
					value: value,
					mode: getMode({
						isSimulatedLocally: context.remoteBindingsDisabled || !remote,
					}),
				};
			})
		);
	}

	if (logfwdr.length > 0) {
		output.push(
			...logfwdr.map(({ name, destination }) => {
				return {
					name,
					type: getBindingTypeFriendlyName("logfwdr"),
					value: destination,
					mode: getMode(),
				};
			})
		);
	}

	if (secrets_store_secrets.length > 0) {
		output.push(
			...secrets_store_secrets.map(({ binding, store_id, secret_name }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("secrets_store_secret"),
					value: `${store_id}/${secret_name}`,
					mode: getMode({ isSimulatedLocally: true }),
				};
			})
		);
	}

	if (artifacts.length > 0) {
		output.push(
			...artifacts.map(({ binding, namespace, remote }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("artifacts"),
					value: namespace,
					mode: getMode({
						isSimulatedLocally: !resolveBindingRemote("artifacts", remote, {
							remoteBindingsDisabled: context.remoteBindingsDisabled,
						}),
					}),
				};
			})
		);
	}

	if (unsafe_hello_world.length > 0) {
		output.push(
			...unsafe_hello_world.map(({ binding, enable_timer }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("unsafe_hello_world"),
					value: enable_timer ? `Timer enabled` : `Timer disabled`,
					mode: getMode({ isSimulatedLocally: true }),
				};
			})
		);
	}

	if (flagship.length > 0) {
		output.push(
			...flagship.map(({ binding, app_id, remote }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("flagship"),
					value: app_id,
					mode: getMode({
						isSimulatedLocally: context.remoteBindingsDisabled || !remote,
					}),
				};
			})
		);
	}

	if (realtimekit.length > 0) {
		output.push(
			...realtimekit.map(({ binding, app_id, remote }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("realtimekit"),
					value: app_id,
					mode: getMode({
						isSimulatedLocally:
							remote && !context.remoteBindingsDisabled ? false : undefined,
					}),
				};
			})
		);
	}

	if (otlp.length > 0) {
		output.push(
			...otlp.map(({ binding, remote }) => {
				const isRemote = resolveBindingRemote("otlp", remote, {
					remoteBindingsDisabled: context.remoteBindingsDisabled,
				});

				return {
					name: binding,
					type: getBindingTypeFriendlyName("otlp"),
					value: undefined,
					// There is no local simulator, so without a remote session it's unsupported.
					mode: getMode({ isSimulatedLocally: isRemote ? false : undefined }),
				};
			})
		);
	}

	if (services.length > 0) {
		output.push(
			...services.map(({ binding, service, entrypoint, remote, dev }) => {
				let value = service;
				let mode = undefined;

				if (entrypoint) {
					value += `#${entrypoint}`;
				}

				if (dev !== undefined && context.local) {
					mode = getMode({ isSimulatedLocally: true });
				} else if (remote) {
					mode = getMode({ isSimulatedLocally: false });
				} else if (context.local && context.registry !== null) {
					const isSelfBinding = service === context.name;

					if (isSelfBinding) {
						hasConnectionStatus = true;
						mode = getMode({ isSimulatedLocally: true, connected: true });
					} else {
						const registryDefinition = context.registry?.[service];
						hasConnectionStatus = true;

						if (registryDefinition && registryDefinition.debugPortAddress) {
							mode = getMode({ isSimulatedLocally: true, connected: true });
						} else {
							mode = getMode({ isSimulatedLocally: true, connected: false });
						}
					}
				}

				return {
					name: binding,
					type: getBindingTypeFriendlyName("service"),
					value,
					mode,
				};
			})
		);
	}

	if (analytics_engine_datasets.length > 0) {
		output.push(
			...analytics_engine_datasets.map(({ binding, dataset, remote }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("analytics_engine"),
					value: dataset ?? binding,
					mode: getMode({
						isSimulatedLocally: context.remoteBindingsDisabled || !remote,
					}),
				};
			})
		);
	}

	if (text_blobs.length > 0) {
		output.push(
			...text_blobs.map(({ binding, source }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("text_blob"),
				value:
					"contents" in source
						? truncate(source.contents)
						: "path" in source
							? truncate(source.path)
							: undefined,
				mode: getMode({ isSimulatedLocally: true }),
			}))
		);
	}

	if (browser.length > 0) {
		output.push(
			...browser.map(({ binding, remote }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("browser"),
				value: undefined,
				mode: getMode({
					isSimulatedLocally: context.remoteBindingsDisabled || !remote,
				}),
			}))
		);
	}

	if (analytics.length > 0) {
		output.push(
			...analytics.map(({ binding, remote }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("analytics"),
				value: undefined,
				mode: getMode({
					isSimulatedLocally:
						(remote === true || remote === undefined) &&
						!context.remoteBindingsDisabled
							? false
							: undefined,
				}),
			}))
		);
	}

	if (images.length > 0) {
		output.push(
			...images.map(({ binding, remote }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("images"),
				value: undefined,
				mode: getMode({
					isSimulatedLocally: context.remoteBindingsDisabled || !remote,
				}),
			}))
		);
	}

	if (stream.length > 0) {
		output.push(
			...stream.map(({ binding, remote }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("stream"),
				value: undefined,
				mode: getMode({
					isSimulatedLocally:
						(remote === true || remote === undefined) &&
						!context.remoteBindingsDisabled
							? false
							: undefined,
				}),
			}))
		);
	}

	if (media.length > 0) {
		output.push(
			...media.map(({ binding, remote }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("media"),
				value: undefined,
				mode: getMode({
					isSimulatedLocally:
						(remote === true || remote === undefined) &&
						!context.remoteBindingsDisabled
							? false
							: undefined,
				}),
			}))
		);
	}

	if (ai.length > 0) {
		output.push(
			...ai.map(({ binding, staging, remote }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("ai"),
				value: staging ? `staging` : undefined,
				mode: getMode({
					isSimulatedLocally:
						(remote === true || remote === undefined) &&
						!context.remoteBindingsDisabled
							? false
							: undefined,
				}),
			}))
		);
	}

	if (pipelines.length > 0) {
		output.push(
			...pipelines.map(
				({ binding, stream: pipelineStream, pipeline, remote }) => ({
					name: binding,
					type: getBindingTypeFriendlyName("pipeline"),
					value: pipelineStream || pipeline,
					mode: getMode({
						isSimulatedLocally: context.remoteBindingsDisabled || !remote,
					}),
				})
			)
		);
	}

	if (k2.length > 0) {
		output.push(
			...k2.map(({ binding, stream: k2Stream }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("k2"),
				value: k2Stream,
				mode: getMode({
					// K2 always writes to the real stream; `remote: false` is rejected during validation.
					isSimulatedLocally: context.remoteBindingsDisabled
						? undefined
						: false,
				}),
			}))
		);
	}

	if (ratelimits.length > 0) {
		output.push(
			...ratelimits.map(({ name, simple, scope }) => ({
				name,
				type: getBindingTypeFriendlyName("ratelimit"),
				value: `${simple.limit} requests/${simple.period}s${scope ? `, ${scope}` : ""}`,
				mode: getMode({ isSimulatedLocally: true }),
			}))
		);
	}

	if (assets.length > 0) {
		output.push(
			...assets.map(({ binding }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("assets"),
				value: undefined,
				mode: getMode({ isSimulatedLocally: true }),
			}))
		);
	}

	if (version_metadata.length > 0) {
		output.push(
			...version_metadata.map(({ binding }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("version_metadata"),
				value: undefined,
				mode: getMode({ isSimulatedLocally: true }),
			}))
		);
	}
	if (unsafe_bindings.length > 0) {
		output.push(
			...unsafe_bindings.map((binding) => {
				const dev = "dev" in binding ? binding.dev : undefined;
				// Strip the "unsafe_" prefix to get the original binding type for display
				const originalType = binding.type.slice("unsafe_".length);
				return {
					name: binding.name,
					type: dev
						? dev.plugin.name
						: getBindingTypeFriendlyName(binding.type),
					value: originalType,
					mode: getMode({
						isSimulatedLocally: !!dev,
					}),
				};
			})
		);
	}

	if (vars.length > 0) {
		output.push(
			...vars.map((variable) => {
				const { binding, type: varType, value: varValue } = variable;
				let parsedValue;
				/* eslint-disable-next-line @typescript-eslint/no-deprecated --
				 *    hidden is a deprecated property, but still needs to be supported for backwards compatibility
				 *    so we need to handle appropriately here
				 *
				 *    see packages/workers-utils/src/types.ts for details on the hidden property
				 */
				if (varType === "plain_text" && variable.hidden !== true) {
					parsedValue = `"${truncate(varValue)}"`;
				} else if (varType === "json") {
					parsedValue = truncate(JSON.stringify(varValue));
				} else {
					parsedValue = `"(hidden)"`;
				}
				return {
					name: binding,
					type: getBindingTypeFriendlyName(varType),
					value: parsedValue,
					mode: getMode({ isSimulatedLocally: true }),
				};
			})
		);
	}

	if (wasm_modules.length > 0) {
		output.push(
			...wasm_modules.map(({ binding, source }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("wasm_module"),
				value: "contents" in source ? "<Wasm>" : truncate(source.path),
				mode: getMode({ isSimulatedLocally: true }),
			}))
		);
	}

	if (dispatch_namespaces.length > 0) {
		output.push(
			...dispatch_namespaces.map(({ binding, namespace, outbound, remote }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("dispatch_namespace"),
					value:
						typeof namespace === "symbol"
							? namespace
							: outbound
								? `${namespace} (outbound -> ${outbound.service})`
								: namespace,
					mode: getMode({
						isSimulatedLocally:
							remote && !context.remoteBindingsDisabled ? false : undefined,
					}),
				};
			})
		);
	}

	if (mtls_certificates.length > 0) {
		output.push(
			...mtls_certificates.map(({ binding, certificate_id, remote }) => {
				return {
					name: binding,
					type: getBindingTypeFriendlyName("mtls_certificate"),
					value: certificate_id,
					mode: getMode({
						isSimulatedLocally:
							remote && !context.remoteBindingsDisabled ? false : undefined,
					}),
				};
			})
		);
	}

	if (worker_loaders.length > 0) {
		output.push(
			...worker_loaders.map(({ binding }) => ({
				name: binding,
				type: getBindingTypeFriendlyName("worker_loader"),
				value: undefined,
				mode: getMode({ isSimulatedLocally: true }),
			}))
		);
	}

	if (output.length === 0) {
		if (context.warnIfNoBindings) {
			if (context.name && isMultiWorker) {
				log(`No bindings found for ${chalk.blue(context.name)}`);
			} else {
				log("No bindings found.");
			}
		}
	} else {
		let title: string;
		if (context.provisioning) {
			title = "The following bindings need to be provisioned:";
		} else if (context.name && isMultiWorker) {
			title = `${chalk.blue(context.name)} has access to the following bindings:`;
		} else {
			title = "Your Worker has access to the following bindings:";
		}

		const headings = {
			binding: "Binding",
			resource: "Resource",
			mode: "Mode",
		} as const;

		const maxValueLength = Math.max(
			...output.map((b) =>
				typeof b.value === "symbol"
					? "inherited".length
					: (b.value?.length ?? 0)
			)
		);
		const maxNameLength = Math.max(...output.map((b) => b.name.length));
		const maxTypeLength = Math.max(
			...output.map((b) => b.type.length),
			headings.resource.length
		);
		const maxModeLength = Math.max(
			...output.map((b) =>
				b.mode ? stripVTControlCharacters(b.mode).length : headings.mode.length
			)
		);

		const hasMode = output.some((b) => b.mode);
		const bindingPrefix = `env.`;
		const bindingLength =
			bindingPrefix.length +
			maxNameLength +
			" (".length +
			maxValueLength +
			")".length;

		const columnGapSpaces = 6;
		const columnGapSpacesWrapped = 4;

		const shouldWrap =
			bindingLength +
				columnGapSpaces +
				maxTypeLength +
				columnGapSpaces +
				maxModeLength >=
			process.stdout.columns;

		log(title);
		const columnGap = shouldWrap
			? " ".repeat(columnGapSpacesWrapped)
			: " ".repeat(columnGapSpaces);

		log(
			`${padEndAnsi(dim(headings.binding), shouldWrap ? bindingPrefix.length + maxNameLength : bindingLength)}${columnGap}${padEndAnsi(dim(headings.resource), maxTypeLength)}${columnGap}${hasMode ? dim(headings.mode) : ""}`
		);

		for (const binding of output) {
			const bindingValue = dim(
				typeof binding.value === "symbol"
					? chalk.italic("inherited")
					: (binding.value ?? "")
			);
			const bindingString = padEndAnsi(
				`${white(`env.${binding.name}`)}${binding.value && !shouldWrap ? ` (${bindingValue})` : ""}`,
				shouldWrap ? bindingPrefix.length + maxNameLength : bindingLength
			);

			const suffix = shouldWrap
				? binding.value
					? `\n  ${bindingValue}`
					: ""
				: "";

			log(
				`${bindingString}${columnGap}${brandColor(binding.type.padEnd(maxTypeLength))}${columnGap}${hasMode ? binding.mode : ""}${suffix}`
			);
		}
		log("");
	}
	let title: string;
	if (context.name && isMultiWorker) {
		title = `${chalk.blue(context.name)} is sending Tail events to the following Workers:`;
	} else {
		title = "Your Worker is sending Tail events to the following Workers:";
	}

	const allTailConsumers = [
		...(tailConsumers ?? []).map((c) => ({
			service: c.service,
			streaming: false,
		})),
		...(streamingTailConsumers ?? []).map((c) => ({
			service: c.service,
			streaming: true,
		})),
	];
	if (allTailConsumers.length > 0) {
		log(
			`${title}\n${allTailConsumers
				.map(({ service, streaming }) => {
					const displayName = `${service}${streaming ? ` (streaming)` : ""}`;
					if (context.local && context.registry !== null) {
						const registryDefinition = context.registry?.[service];
						hasConnectionStatus = true;

						if (registryDefinition) {
							return `- ${displayName} ${chalk.green("[connected]")}`;
						} else {
							return `- ${displayName} ${chalk.red("[not connected]")}`;
						}
					} else {
						return `- ${displayName}`;
					}
				})
				.join("\n")}`
		);
	}

	if (containers.length > 0 && !context.provisioning) {
		if (context.containersDisabled) {
			log(
				context.name && isMultiWorker
					? `Containers from ${chalk.blue(context.name)} are disabled locally.`
					: "Containers are disabled locally."
			);
		} else {
			let containersTitle = "The following containers are available:";
			if (context.name && isMultiWorker) {
				containersTitle = `The following containers are available from ${chalk.blue(context.name)}:`;
			}

			log(
				`${containersTitle}\n${containers
					.map((container) =>
						container.scheduling_policy === "durable_object"
							? `- ${container.class_name ?? container.name} (durable_object)`
							: `- ${container.name} (${container.image})`
					)
					.join("\n")}`
			);
		}
		log("");
	}

	if (context.unsafeMetadata) {
		log("The following unsafe metadata will be attached to your Worker:");
		log(JSON.stringify(context.unsafeMetadata, null, 2));
	}

	if (hasConnectionStatus && !isConnectedStatusExplained) {
		log(
			dim(
				`\nService bindings, Durable Object bindings, and Tail consumers connect to other Wrangler or Vite dev processes running locally, with their connection status indicated by ${chalk.green("[connected]")} or ${chalk.red("[not connected]")}. For more details, refer to https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/#local-development\n`
			)
		);
		isConnectedStatusExplained = true;
	}
}

// Exactly the same as String.padEnd, but doesn't miscount ANSI control characters
function padEndAnsi(str: string, length: number) {
	return (
		str + " ".repeat(Math.max(0, length - stripVTControlCharacters(str).length))
	);
}

/**
 * Creates a function for adding a suffix to the value of a binding in the console.
 *
 * The suffix is only for local dev so it can be used to determine whether a binding is
 * simulated locally or connected to a remote resource.
 */
function createGetMode({
	isProvisioning = false,
	isLocalDev = false,
}: {
	isProvisioning?: boolean;
	isLocalDev?: boolean;
}) {
	return function bindingMode({
		isSimulatedLocally,
		connected,
	}: {
		// Is this binding running locally?
		isSimulatedLocally?: boolean;
		// If this is an external service/tail/etc... binding, is it connected?
		//   true = connected via the dev registry
		//   false = trying to connect via the dev registry, but the target is not found
		//   undefined =  dev registry is disabled or the binding is in remote mode (which always implies connection)
		connected?: boolean;
	} = {}): string | undefined {
		if (isProvisioning || !isLocalDev) {
			return undefined;
		}
		if (isSimulatedLocally === undefined) {
			return dim("not supported");
		}

		return `${isSimulatedLocally ? chalk.blue("local") : chalk.yellow("remote")}${connected === undefined ? "" : connected ? chalk.green(" [connected]") : chalk.red(" [not connected]")}`;
	};
}

/**
 * Describes a federated credential binding for a bindings table: its provider
 * and what it acts as there, or the Cloud Run service it calls.
 *
 * @param credential - The binding's provider and fields, from config or the API
 * @returns The provider, then the role, account or federation rule it names
 */
export function describeFederatedCredential(credential: {
	provider?: string;
	role_arn?: string;
	service_account?: string;
	workload_identity_provider?: string;
	target_url?: string;
	federation_rule_id?: string;
	service_account_id?: string;
	client_id?: string;
}): string {
	return `${credential.provider ?? ""}, ${federatedCredentialTarget(credential) ?? ""}`;
}

function federatedCredentialTarget(
	credential: Parameters<typeof describeFederatedCredential>[0]
): string | undefined {
	switch (credential.provider) {
		case "aws":
			return credential.role_arn;
		case "gcp":
			return (
				credential.target_url ??
				credential.service_account ??
				credential.workload_identity_provider
			);
		case "anthropic":
			return credential.federation_rule_id;
		case "openai":
			return credential.service_account_id;
		case "azure":
			return credential.client_id;
	}
}
