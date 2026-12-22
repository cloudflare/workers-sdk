import assert from "node:assert";
import { readFileSync } from "node:fs";
import path from "node:path";
import { INHERIT_SYMBOL, UserError } from "@cloudflare/workers-utils";
import {
	extractBindingsOfType,
	isUnsafeBindingType,
} from "@cloudflare/workers-utils/config";
import { FormData } from "undici";
import { handleUnsafeCapnp } from "./capnp";
import type {
	AssetConfigMetadata,
	Binding,
	CfCapnp,
	CfModuleType,
	CfSendEmailBindings,
	CfWorkerInit,
	WorkerMetadata,
	WorkerUploadMetadataBinding,
} from "@cloudflare/workers-utils";

export const moduleTypeMimeType: {
	[type in CfModuleType]: string | undefined;
} = {
	esm: "application/javascript+module",
	commonjs: "application/javascript",
	"compiled-wasm": "application/wasm",
	buffer: "application/octet-stream",
	text: "text/plain",
	python: "text/x-python",
	"python-requirement": "text/x-python-requirement",
};

function toMimeType(type: CfModuleType): string {
	const mimeType = moduleTypeMimeType[type];
	if (mimeType === undefined) {
		throw new TypeError("Unsupported module: " + type);
	}

	return mimeType;
}

export function fromMimeType(mimeType: string): CfModuleType {
	const moduleType = Object.keys(moduleTypeMimeType).find(
		(type) => moduleTypeMimeType[type as CfModuleType] === mimeType
	) as CfModuleType | undefined;
	if (moduleType === undefined) {
		throw new TypeError("Unsupported mime type: " + mimeType);
	}

	return moduleType;
}

/**
 * Creates a `FormData` upload from Worker data and bindings
 */
export function createWorkerUploadForm(
	worker: Omit<CfWorkerInit, "bindings" | "rawBindings">,
	bindings: Record<string, Binding> | undefined,
	options?: {
		dryRun?: true;
		unsafe?: { metadata?: Record<string, unknown>; capnp?: CfCapnp };
	}
): FormData {
	const formData = new FormData();
	const {
		main,
		sourceMaps,
		migrations,
		code_update_strategy,
		exports: configuredExports,
		compatibility_date,
		compatibility_flags,
		keepVars,
		keepSecrets,
		keepBindings,
		logpush,
		placement,
		tail_consumers,
		streaming_tail_consumers,
		limits,
		annotations,
		keep_assets,
		assets,
		observability,
		cache,
		package_dependencies,
	} = worker;

	const assetConfig: AssetConfigMetadata = {
		html_handling: assets?.assetConfig?.html_handling,
		not_found_handling: assets?.assetConfig?.not_found_handling,
		base_path: assets?.assetConfig?.base_path,
		run_worker_first: assets?.run_worker_first,
		_redirects: assets?._redirects,
		_headers: assets?._headers,
	};

	// short circuit if static assets upload only
	if (assets && !assets.routerConfig.has_user_worker) {
		formData.set(
			"metadata",
			JSON.stringify({
				assets: {
					jwt: assets.jwt,
					config: assetConfig,
				},
				...(annotations && { annotations }),
				...(compatibility_date && { compatibility_date }),
				...(compatibility_flags && { compatibility_flags }),
			})
		);
		return formData;
	}
	let { modules } = worker;

	const metadataBindings: WorkerUploadMetadataBinding[] = [];

	const plain_text = extractBindingsOfType("plain_text", bindings);
	const json_bindings = extractBindingsOfType("json", bindings);
	const secret_text = extractBindingsOfType("secret_text", bindings);
	const kv_namespaces = extractBindingsOfType("kv_namespace", bindings);
	const send_email = extractBindingsOfType("send_email", bindings);
	const durable_objects = extractBindingsOfType(
		"durable_object_namespace",
		bindings
	);
	const workflows = extractBindingsOfType("workflow", bindings);
	const queues = extractBindingsOfType("queue", bindings);
	const r2_buckets = extractBindingsOfType("r2_bucket", bindings);
	const d1_databases = extractBindingsOfType("d1", bindings);
	const vectorize = extractBindingsOfType("vectorize", bindings);
	const ai_search_namespaces = extractBindingsOfType(
		"ai_search_namespace",
		bindings
	);
	const ai_search = extractBindingsOfType("ai_search", bindings);
	const agent_memory = extractBindingsOfType("agent_memory", bindings);
	const hyperdrive = extractBindingsOfType("hyperdrive", bindings);
	const secrets_store_secrets = extractBindingsOfType(
		"secrets_store_secret",
		bindings
	);
	const artifacts = extractBindingsOfType("artifacts", bindings);
	const unsafe_hello_world = extractBindingsOfType(
		"unsafe_hello_world",
		bindings
	);
	const flagship = extractBindingsOfType("flagship", bindings);
	const realtimekit = extractBindingsOfType("realtimekit", bindings);
	const ratelimits = extractBindingsOfType("ratelimit", bindings);
	const vpc_services = extractBindingsOfType("vpc_service", bindings);
	const vpc_networks = extractBindingsOfType("vpc_network", bindings);
	const oidc_tokens = extractBindingsOfType("oidc_token", bindings);
	const federated_credentials = extractBindingsOfType(
		"federated_credential",
		bindings
	);
	const services = extractBindingsOfType("service", bindings);
	const analytics_engine_datasets = extractBindingsOfType(
		"analytics_engine",
		bindings
	);
	const dispatch_namespaces = extractBindingsOfType(
		"dispatch_namespace",
		bindings
	);
	const mtls_certificates = extractBindingsOfType("mtls_certificate", bindings);
	const pipelines = extractBindingsOfType("pipeline", bindings);
	const k2 = extractBindingsOfType("k2", bindings);
	const worker_loaders = extractBindingsOfType("worker_loader", bindings);
	const logfwdr = extractBindingsOfType("logfwdr", bindings);
	const wasm_modules = extractBindingsOfType("wasm_module", bindings);
	const browser = extractBindingsOfType("browser", bindings)[0];
	const analytics = extractBindingsOfType("analytics", bindings)[0];
	const ai = extractBindingsOfType("ai", bindings)[0];
	const images = extractBindingsOfType("images", bindings)[0];
	const stream = extractBindingsOfType("stream", bindings)[0];
	const media = extractBindingsOfType("media", bindings)[0];
	const otlp = extractBindingsOfType("otlp", bindings)[0];
	const version_metadata = extractBindingsOfType(
		"version_metadata",
		bindings
	)[0];
	const assetsBinding = extractBindingsOfType("assets", bindings)[0];
	const text_blobs = extractBindingsOfType("text_blob", bindings);
	const data_blobs = extractBindingsOfType("data_blob", bindings);
	const inherit_bindings = extractBindingsOfType("inherit", bindings);

	inherit_bindings.forEach(({ binding }) => {
		metadataBindings.push({ name: binding, type: "inherit" });
	});

	plain_text.forEach(({ binding, value }) => {
		metadataBindings.push({ name: binding, type: "plain_text", text: value });
	});
	json_bindings.forEach(({ binding, value }) => {
		metadataBindings.push({ name: binding, type: "json", json: value });
	});
	secret_text.forEach(({ binding, value }) => {
		metadataBindings.push({ name: binding, type: "secret_text", text: value });
	});

	kv_namespaces.forEach(({ id, binding, raw }) => {
		// If we're doing a dry run there's no way to know whether or not a KV namespace
		// is inheritable or requires provisioning (since that would require hitting the API).
		// As such, _assume_ any undefined IDs are inheritable when doing a dry run.
		// When this Worker is actually deployed, some may be provisioned at the point of deploy
		if (options?.dryRun) {
			id ??= INHERIT_SYMBOL;
		}

		if (id === undefined) {
			throw new UserError(`${binding} bindings must have an "id" field`, {
				telemetryMessage: "kv namespace binding missing id",
			});
		}

		if (id === INHERIT_SYMBOL) {
			metadataBindings.push({
				name: binding,
				type: "inherit",
			});
		} else {
			metadataBindings.push({
				name: binding,
				type: "kv_namespace",
				namespace_id: id,
				raw,
			});
		}
	});

	send_email.forEach((emailBinding: CfSendEmailBindings) => {
		const shared = {
			name: emailBinding.name,
			type: "send_email" as const,
			allowed_sender_addresses: emailBinding.allowed_sender_addresses,
		};
		if (emailBinding.destination_address !== undefined) {
			metadataBindings.push({
				...shared,
				destination_address: emailBinding.destination_address,
			});
		} else if (emailBinding.allowed_destination_addresses !== undefined) {
			metadataBindings.push({
				...shared,
				allowed_destination_addresses:
					emailBinding.allowed_destination_addresses,
			});
		} else {
			metadataBindings.push(shared);
		}
	});

	durable_objects.forEach(({ name, class_name, script_name, environment }) => {
		metadataBindings.push({
			name,
			type: "durable_object_namespace",
			class_name: class_name,
			...(script_name && { script_name }),
			...(environment && { environment }),
		});
	});

	workflows.forEach(({ binding, name, class_name, script_name, raw }) => {
		metadataBindings.push({
			type: "workflow",
			name: binding,
			workflow_name: name,
			class_name,
			script_name,
			raw,
		});
	});

	queues.forEach(({ binding, queue_name, delivery_delay, raw }) => {
		if (options?.dryRun) {
			queue_name ??= INHERIT_SYMBOL;
		}
		if (queue_name === undefined) {
			throw new UserError(
				`${binding} bindings must have a "queue" field. Add a "queue" field to the producer in your Worker configuration specifying the name of the Queue to bind to.`,
				{
					telemetryMessage: "queue binding missing name",
				}
			);
		}

		if (queue_name === INHERIT_SYMBOL) {
			metadataBindings.push({ name: binding, type: "inherit" });
		} else {
			metadataBindings.push({
				type: "queue",
				name: binding,
				queue_name,
				delivery_delay,
				raw,
			});
		}
	});

	r2_buckets.forEach(({ binding, bucket_name, jurisdiction, raw }) => {
		if (options?.dryRun) {
			bucket_name ??= INHERIT_SYMBOL;
		}
		if (bucket_name === undefined) {
			throw new UserError(
				`${binding} bindings must have a "bucket_name" field. Add a "bucket_name" field to the binding in your Worker configuration specifying the name of the R2 bucket to bind to.`,
				{ telemetryMessage: "r2 bucket binding missing bucket_name" }
			);
		}

		if (bucket_name === INHERIT_SYMBOL) {
			metadataBindings.push({
				name: binding,
				type: "inherit",
			});
		} else {
			metadataBindings.push({
				name: binding,
				type: "r2_bucket",
				bucket_name,
				jurisdiction,
				raw,
			});
		}
	});

	d1_databases.forEach(
		({ binding, database_id, database_internal_env, raw }) => {
			if (options?.dryRun) {
				database_id ??= INHERIT_SYMBOL;
			}
			if (database_id === undefined) {
				throw new UserError(
					`${binding} bindings must have a "database_id" field. Add a "database_id" field to the binding in your Worker configuration specifying the ID of the D1 database to bind to.`,
					{ telemetryMessage: "d1 database binding missing database_id" }
				);
			}

			if (database_id === INHERIT_SYMBOL) {
				metadataBindings.push({
					name: binding,
					type: "inherit",
				});
			} else {
				metadataBindings.push({
					name: binding,
					type: "d1",
					database_id,
					internalEnv: database_internal_env,
					raw,
				});
			}
		}
	);

	vectorize.forEach(({ binding, index_name, raw }) => {
		metadataBindings.push({
			name: binding,
			type: "vectorize",
			index_name: index_name,
			raw,
		});
	});

	ai_search_namespaces.forEach(({ binding, namespace }) => {
		if (options?.dryRun) {
			namespace ??= INHERIT_SYMBOL;
		}
		if (namespace === undefined) {
			throw new UserError(
				`${binding} bindings must have a "namespace" field. Add a "namespace" field to the binding in your Worker configuration specifying the AI Search namespace to bind to.`,
				{
					telemetryMessage: "ai search namespace binding missing namespace",
				}
			);
		}

		if (namespace === INHERIT_SYMBOL) {
			metadataBindings.push({
				name: binding,
				type: "inherit",
			});
		} else {
			metadataBindings.push({
				name: binding,
				type: "ai_search_namespace",
				namespace,
			});
		}
	});

	ai_search.forEach(({ binding, instance_name }) => {
		metadataBindings.push({
			name: binding,
			type: "ai_search",
			instance_name,
		});
	});

	agent_memory.forEach(({ binding, namespace }) => {
		if (options?.dryRun) {
			namespace ??= INHERIT_SYMBOL;
		}
		if (namespace === undefined) {
			throw new UserError(
				`${binding} bindings must have a "namespace" field. Add a "namespace" field to the binding in your Worker configuration specifying the namespace to bind to.`,
				{
					telemetryMessage: false,
				}
			);
		}

		if (namespace === INHERIT_SYMBOL) {
			metadataBindings.push({
				name: binding,
				type: "inherit",
			});
		} else {
			metadataBindings.push({
				name: binding,
				type: "agent_memory",
				namespace,
			});
		}
	});

	hyperdrive.forEach(({ binding, id }) => {
		metadataBindings.push({
			name: binding,
			type: "hyperdrive",
			id: id,
		});
	});

	secrets_store_secrets.forEach(({ binding, store_id, secret_name }) => {
		metadataBindings.push({
			name: binding,
			type: "secrets_store_secret",
			store_id,
			secret_name,
		});
	});

	artifacts.forEach(({ binding, namespace }) => {
		metadataBindings.push({
			name: binding,
			type: "artifacts",
			namespace,
		});
	});

	unsafe_hello_world.forEach(({ binding, enable_timer }) => {
		metadataBindings.push({
			name: binding,
			type: "unsafe_hello_world",
			enable_timer,
		});
	});

	flagship.forEach(({ binding, app_id }) => {
		if (options?.dryRun) {
			app_id ??= INHERIT_SYMBOL;
		}
		if (app_id === undefined) {
			throw new UserError(
				`${binding} bindings must have an "app_id" field. Add an "app_id" field to the binding in your Worker configuration specifying the Flagship app to bind to.`,
				{
					telemetryMessage: "flagship binding missing app id",
				}
			);
		}

		metadataBindings.push(
			app_id === INHERIT_SYMBOL
				? { name: binding, type: "inherit" }
				: { name: binding, type: "flagship", app_id }
		);
	});

	realtimekit.forEach(({ binding, app_id }) => {
		metadataBindings.push({ name: binding, type: "realtimekit", app_id });
	});

	ratelimits.forEach(({ name, namespace_id, simple, scope }) => {
		metadataBindings.push({
			name,
			type: "ratelimit",
			namespace_id,
			simple,
			...(scope ? { scope } : {}),
		});
	});

	vpc_services.forEach(({ binding, service_id }) => {
		metadataBindings.push({
			name: binding,
			type: "vpc_service",
			service_id,
		});
	});

	vpc_networks.forEach(({ binding, tunnel_id, network_id }) => {
		metadataBindings.push({
			name: binding,
			type: "vpc_network",
			...(tunnel_id !== undefined ? { tunnel_id } : { network_id }),
		});
	});

	services.forEach(
		({
			binding,
			service,
			environment,
			entrypoint,
			props,
			cross_account_grant,
		}) => {
			metadataBindings.push({
				name: binding,
				type: "service",
				service,
				cross_account_grant,
				...(environment && { environment }),
				...(entrypoint && { entrypoint }),
				...(props && { props }),
			});
		}
	);

	analytics_engine_datasets.forEach(({ binding, dataset }) => {
		metadataBindings.push({
			name: binding,
			type: "analytics_engine",
			dataset,
		});
	});

	dispatch_namespaces.forEach(({ binding, namespace, outbound }) => {
		if (options?.dryRun) {
			namespace ??= INHERIT_SYMBOL;
		}
		if (namespace === undefined) {
			throw new UserError(
				`${binding} bindings must have a "namespace" field. Add a "namespace" field to the binding in your Worker configuration specifying the dispatch namespace to bind to.`,
				{
					telemetryMessage: "dispatch namespace binding missing namespace",
				}
			);
		}

		if (namespace === INHERIT_SYMBOL) {
			metadataBindings.push({ name: binding, type: "inherit" });
		} else {
			metadataBindings.push({
				name: binding,
				type: "dispatch_namespace",
				namespace,
				...(outbound && {
					outbound: {
						worker: {
							service: outbound.service,
							environment: outbound.environment,
						},
						params: outbound.parameters?.map((p) => ({ name: p })),
					},
				}),
			});
		}
	});

	mtls_certificates.forEach(({ binding, certificate_id }) => {
		metadataBindings.push({
			name: binding,
			type: "mtls_certificate",
			certificate_id,
		});
	});

	pipelines.forEach(({ binding, stream: pipelineStream, pipeline }) => {
		if (pipelineStream) {
			metadataBindings.push({
				name: binding,
				type: "pipelines",
				stream: pipelineStream,
			});
		} else if (pipeline) {
			metadataBindings.push({
				name: binding,
				type: "pipelines",
				pipeline,
			});
		} else {
			throw new Error("Pipeline binding must specify a stream or pipeline");
		}
	});

	k2.forEach(({ binding, stream: k2Stream }) => {
		metadataBindings.push({ name: binding, type: "k2", stream: k2Stream });
	});

	worker_loaders.forEach(({ binding }) => {
		metadataBindings.push({
			name: binding,
			type: "worker_loader",
		});
	});

	oidc_tokens.forEach(({ binding, audience, alg }) => {
		metadataBindings.push({
			name: binding,
			type: "oidc_token",
			audience,
			...(alg !== undefined && { alg }),
		});
	});

	// Flat, as the API reads it: the provider and that provider's fields. The API
	// refuses any other, so this leaves out `remote`, which only applies to local
	// development, and the `raw` that a remote proxy session sets on every binding.
	for (const {
		binding,
		type: _type,
		remote: _remote,
		raw: _raw,
		...credential
	} of federated_credentials as ((typeof federated_credentials)[number] & {
		raw?: boolean;
	})[]) {
		metadataBindings.push({
			name: binding,
			type: "federated_credential",
			...credential,
		});
	}

	logfwdr.forEach(({ name, destination }) => {
		metadataBindings.push({
			name: name,
			type: "logfwdr",
			destination,
		});
	});

	wasm_modules.forEach(({ binding: name, source }) => {
		metadataBindings.push({
			name,
			type: "wasm_module",
			part: name,
		});

		formData.set(
			name,
			new File(
				[
					"contents" in source
						? source.contents
						: readFileSync(source.path as string),
				],
				"path" in source ? (source.path ?? name) : name,
				{ type: "application/wasm" }
			)
		);
	});

	if (browser !== undefined) {
		metadataBindings.push({
			name: browser.binding,
			type: "browser",
			raw: browser.raw,
		});
	}

	if (analytics !== undefined) {
		metadataBindings.push({
			name: analytics.binding,
			type: "analytics",
		});
	}

	if (ai !== undefined) {
		metadataBindings.push({
			name: ai.binding,
			staging: ai.staging,
			type: "ai",
			raw: ai.raw,
		});
	}

	if (images !== undefined) {
		metadataBindings.push({
			name: images.binding,
			type: "images",
			raw: images.raw,
		});
	}

	if (stream !== undefined) {
		metadataBindings.push({
			name: stream.binding,
			type: "stream",
		});
	}

	if (media !== undefined) {
		metadataBindings.push({
			name: media.binding,
			type: "media",
		});
	}

	if (otlp !== undefined) {
		metadataBindings.push({
			name: otlp.binding,
			type: "otlp",
		});
	}

	if (version_metadata !== undefined) {
		metadataBindings.push({
			name: version_metadata.binding,
			type: "version_metadata",
		});
	}

	if (assetsBinding !== undefined) {
		metadataBindings.push({
			name: assetsBinding.binding,
			type: "assets",
		});
	}

	text_blobs.forEach(({ binding: name, source }) => {
		metadataBindings.push({
			name,
			type: "text_blob",
			part: name,
		});

		if (name !== "__STATIC_CONTENT_MANIFEST") {
			if ("contents" in source) {
				formData.set(
					name,
					new File([source.contents], source.path ?? name, {
						type: "text/plain",
					})
				);
			} else {
				formData.set(
					name,
					new File([readFileSync(source.path)], source.path, {
						type: "text/plain",
					})
				);
			}
		}
	});

	data_blobs.forEach(({ binding: name, source }) => {
		metadataBindings.push({
			name,
			type: "data_blob",
			part: name,
		});

		formData.set(
			name,
			new File(
				[
					"contents" in source
						? source.contents
						: readFileSync(source.path as string),
				],
				"path" in source ? (source.path ?? name) : name,
				{ type: "application/octet-stream" }
			)
		);
	});

	// Handle generic unsafe_* bindings (excluding unsafe_hello_world which is handled above)
	for (const [bindingName, config] of Object.entries(bindings ?? {})) {
		if (
			isUnsafeBindingType(config.type) &&
			config.type !== "unsafe_hello_world"
		) {
			const { type, ...data } = config;
			metadataBindings.push({
				name: bindingName,
				type: type.slice("unsafe_".length),
				...data,
			} as WorkerUploadMetadataBinding);
		}
	}

	const manifestModuleName = "__STATIC_CONTENT_MANIFEST";
	const hasManifest = modules?.some(({ name }) => name === manifestModuleName);
	if (hasManifest && main.type === "esm") {
		assert(modules !== undefined);
		// Each modules-format worker has a virtual file system for module
		// resolution. For example, uploading modules with names `1.mjs`,
		// `a/2.mjs` and `a/b/3.mjs`, creates virtual directories `a` and `a/b`.
		// `1.mjs` is in the virtual root directory.
		//
		// The above code adds the `__STATIC_CONTENT_MANIFEST` module to the root
		// directory. This means `import manifest from "__STATIC_CONTENT_MANIFEST"`
		// will only work if the importing module is also in the root. If the
		// importing module was `a/b/3.mjs` for example, the import would need to
		// be `import manifest from "../../__STATIC_CONTENT_MANIFEST"`.
		//
		// When Wrangler bundles all user code, this isn't a problem, as code is
		// only ever uploaded to the root. However, once `--no-bundle` or
		// `find_additional_modules` is enabled, the user controls the directory
		// structure.
		//
		// To fix this, if we've got a modules-format worker, we add stub modules
		// in each subdirectory that re-export the manifest module from the root.
		// This allows the manifest to be imported as `__STATIC_CONTENT_MANIFEST`
		// in every directory, whilst avoiding duplication of the manifest.

		// Collect unique subdirectories
		const subDirs = new Set(
			modules.map((module) => path.posix.dirname(module.name))
		);
		for (const subDir of subDirs) {
			// Ignore `.` as it's not a subdirectory, and we don't want to
			// register the manifest module in the root twice.
			if (subDir === ".") {
				continue;
			}
			const relativePath = path.posix.relative(subDir, manifestModuleName);
			const filePath = path.posix.join(subDir, manifestModuleName);
			modules.push({
				name: filePath,
				filePath,
				content: `export { default } from ${JSON.stringify(relativePath)};`,
				type: "esm",
			});
		}
	}

	if (main.type === "commonjs") {
		// This is a service-worker format worker.
		for (const module of Object.values([...(modules || [])])) {
			if (module.name === "__STATIC_CONTENT_MANIFEST") {
				// Add the manifest to the form data.
				formData.set(
					module.name,
					new File([module.content], module.name, {
						type: "text/plain",
					})
				);
				// And then remove it from the modules collection
				modules = modules?.filter((m) => m !== module);
			} else if (
				module.type === "compiled-wasm" ||
				module.type === "text" ||
				module.type === "buffer"
			) {
				// Convert all wasm/text/data modules into `wasm_module`/`text_blob`/`data_blob` bindings.
				// The "name" of the module is a file path. We use it
				// to instead be a "part" of the body, and a reference
				// that we can use inside our source. This identifier has to be a valid
				// JS identifier, so we replace all non alphanumeric characters
				// with an underscore.
				const name = module.name.replace(/[^a-zA-Z0-9_$]/g, "_");
				metadataBindings.push({
					name,
					type:
						module.type === "compiled-wasm"
							? "wasm_module"
							: module.type === "text"
								? "text_blob"
								: "data_blob",
					part: name,
				});

				// Add the module to the form data.
				formData.set(
					name,
					new File([module.content], module.name, {
						type:
							module.type === "compiled-wasm"
								? "application/wasm"
								: module.type === "text"
									? "text/plain"
									: "application/octet-stream",
					})
				);
				// And then remove it from the modules collection
				modules = modules?.filter((m) => m !== module);
			}
		}
	}

	let capnpSchemaOutputFile: string | undefined;
	if (options?.unsafe?.capnp) {
		const capnpOutput = handleUnsafeCapnp(options.unsafe.capnp);
		capnpSchemaOutputFile = `./capnp-${Date.now()}.compiled`;
		formData.set(
			capnpSchemaOutputFile,
			new File([capnpOutput], capnpSchemaOutputFile, {
				type: "application/octet-stream",
			})
		);
	}

	let keep_bindings: WorkerMetadata["keep_bindings"] = undefined;
	if (keepVars) {
		keep_bindings ??= [];
		keep_bindings.push("plain_text", "json");
	}
	if (keepSecrets) {
		keep_bindings ??= [];
		keep_bindings.push("secret_text", "secret_key");
	}
	if (keepBindings) {
		keep_bindings ??= [];
		keep_bindings.push(...keepBindings);
	}

	const metadata: WorkerMetadata = {
		...(main.type !== "commonjs"
			? { main_module: main.name }
			: { body_part: main.name }),
		bindings: metadataBindings,
		// Both directions of the container/Durable Object link are sent as
		// configured: the API resolves a container's Durable Object from either this
		// `class_name` or an `exports` entry naming the container by `name`.
		containers:
			worker.containers === undefined
				? undefined
				: worker.containers.map((c) => ({
						...(c.name !== undefined && { name: c.name }),
						...(c.class_name !== undefined && { class_name: c.class_name }),
						...(c.images !== undefined && { images: c.images }),
					})),

		...(compatibility_date && { compatibility_date }),
		...(compatibility_flags && {
			compatibility_flags,
		}),
		...(migrations && { migrations }),
		...(code_update_strategy && { code_update_strategy }),
		...(configuredExports &&
			Object.keys(configuredExports).length > 0 && {
				exports: configuredExports,
			}),
		capnp_schema: capnpSchemaOutputFile,
		...(keep_bindings && { keep_bindings }),
		...(logpush !== undefined && { logpush }),
		...(placement && { placement }),
		...(tail_consumers && { tail_consumers }),
		...(streaming_tail_consumers && { streaming_tail_consumers }),
		...(limits && { limits }),
		...(annotations && { annotations }),
		...(keep_assets !== undefined && { keep_assets }),
		...(assets && {
			assets: {
				jwt: assets.jwt,
				config: assetConfig,
			},
		}),
		...(observability && { observability }),
		...(cache && { cache_options: cache }),
		...(package_dependencies?.length && { package_dependencies }),
	};

	if (options?.unsafe?.metadata !== undefined) {
		for (const key of Object.keys(options.unsafe.metadata)) {
			metadata[key] = options.unsafe.metadata[key];
		}
	}
	formData.set("metadata", JSON.stringify(metadata));

	if (main.type === "commonjs" && modules && modules.length > 0) {
		throw new TypeError(
			"More than one module can only be specified when type = 'esm'"
		);
	}

	for (const module of [main].concat(modules || [])) {
		formData.set(
			module.name,
			new File([module.content], module.name, {
				type: toMimeType(module.type ?? main.type ?? "esm"),
			})
		);
	}

	for (const sourceMap of sourceMaps || []) {
		formData.set(
			sourceMap.name,
			new File([sourceMap.content], sourceMap.name, {
				type: "application/source-map",
			})
		);
	}

	return formData;
}
