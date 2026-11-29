import {
	DURABLE_OBJECT_EXPORTS_DOCS_URL,
	createFollowUp,
	followUpToComment,
} from "../follow-ups";
import { WORKFLOW_SETTINGS, isLocalWorkflow } from "./exports";
import {
	call,
	getRecord,
	getRecords,
	getStrings,
	hasOwn,
	objectFromRecord,
	optionsFromRecord,
	toOutputValue,
	type UnknownRecord,
} from "./helpers";
import type { MigrationFollowUp, OutputObject, OutputValue } from "./types";

/** Written in place of a legacy pipeline name, which isn't a stream ID. */
const LEGACY_PIPELINE_STREAM_ID_PLACEHOLDER = "STREAM_ID";

function addBinding(
	bindings: Map<string, OutputValue>,
	name: unknown,
	value: OutputValue,
	sourcePath: string,
	report: (followUp: MigrationFollowUp) => void
): void {
	if (typeof name !== "string" || name.length === 0) {
		report(
			createFollowUp(
				"invalid-binding",
				`A binding at \`${sourcePath}\` has no valid binding name and was not migrated.`,
				{ sourcePath }
			)
		);
		return;
	}

	if (bindings.has(name)) {
		report(
			createFollowUp(
				"binding-name-collision",
				`Multiple Wrangler bindings use the name \`${name}\`. Resolve the collision manually.`,
				{ sourcePath }
			)
		);
		return;
	}

	bindings.set(name, value);
}

function reportUnsupportedOptions(
	record: UnknownRecord,
	keys: readonly string[],
	sourcePath: string,
	report: (followUp: MigrationFollowUp) => void
): void {
	const present = keys.filter((key) => hasOwn(record, key));
	if (present.length === 0) {
		return;
	}

	report(
		createFollowUp(
			"unsupported-binding-options",
			`The options ${present.map((key) => `\`${key}\``).join(", ")} at \`${sourcePath}\` require manual migration.`,
			{ sourcePath }
		)
	);
}

export function convertBindings(
	source: UnknownRecord,
	sourcePrefix: string,
	imports: Set<string>,
	report: (followUp: MigrationFollowUp, options?: { inline?: boolean }) => void
): OutputObject | undefined {
	const bindings = new Map<string, OutputValue>();
	const pathFor = (field: string, index?: number) =>
		[sourcePrefix, field, index]
			.filter((part) => part !== undefined && part !== "")
			.join(".");

	const vars = getRecord(source, "vars");
	if (vars) {
		for (const [name, value] of Object.entries(vars)) {
			imports.add("bindings");
			addBinding(
				bindings,
				name,
				typeof value === "string"
					? call("bindings.text", value)
					: call("bindings.json", toOutputValue(value) ?? null),
				pathFor("vars"),
				report
			);
		}
	}

	const secrets = getRecord(source, "secrets");
	if (secrets) {
		for (const name of getStrings(secrets, "required")) {
			imports.add("bindings");
			addBinding(
				bindings,
				name,
				call("bindings.secret"),
				pathFor("secrets.required"),
				report
			);
		}
	}

	function convertArrayBindings(
		field: string,
		nameKey: string,
		callee: string,
		mappings: ReadonlyArray<readonly [string, string]>,
		options: { remote?: boolean; unsupported?: string[] } = {}
	): void {
		for (const [index, entry] of getRecords(source, field).entries()) {
			imports.add("bindings");
			const sourcePath = pathFor(field, index);
			addBinding(
				bindings,
				entry[nameKey],
				call(callee, optionsFromRecord(entry, mappings, options.remote)),
				sourcePath,
				report
			);
			reportUnsupportedOptions(
				entry,
				options.unsupported ?? [],
				sourcePath,
				report
			);
		}
	}

	convertArrayBindings(
		"agent_memory",
		"binding",
		"bindings.agentMemory",
		[["namespace", "namespace"]],
		{ remote: true }
	);
	convertArrayBindings(
		"ai_search",
		"binding",
		"bindings.aiSearch",
		[["instance_name", "name"]],
		{ remote: true }
	);
	convertArrayBindings(
		"ai_search_namespaces",
		"binding",
		"bindings.aiSearchNamespace",
		[["namespace", "namespace"]],
		{ remote: true }
	);
	convertArrayBindings(
		"analytics_engine_datasets",
		"binding",
		"bindings.analyticsEngineDataset",
		[["dataset", "name"]],
		{ remote: true }
	);
	convertArrayBindings(
		"artifacts",
		"binding",
		"bindings.artifacts",
		[["namespace", "namespace"]],
		{ remote: true }
	);
	convertArrayBindings(
		"d1_databases",
		"binding",
		"bindings.d1",
		[
			["database_name", "name"],
			["database_id", "id"],
		],
		{
			remote: true,
			unsupported: [
				"database_internal_env",
				"migrations_dir",
				"migrations_pattern",
				"migrations_table",
				"preview_database_id",
			],
		}
	);
	convertArrayBindings(
		"flagship",
		"binding",
		"bindings.flagship",
		[["app_id", "id"]],
		{ remote: true }
	);
	convertArrayBindings(
		"realtimekit",
		"binding",
		"bindings.realtimeKit",
		[["app_id", "id"]],
		{ remote: true }
	);
	for (const [index, entry] of getRecords(source, "hyperdrive").entries()) {
		const options = optionsFromRecord(entry, [["id", "id"]]);
		const sourcePath = pathFor("hyperdrive", index);
		const localConnectionString = entry.localConnectionString;
		if (typeof localConnectionString === "string") {
			options.properties.push({
				key: "dev",
				value: objectFromRecord({ connectionString: localConnectionString }),
			});
		} else {
			reportUnsupportedOptions(
				entry,
				["localConnectionString"],
				sourcePath,
				report
			);
		}

		imports.add("bindings");
		addBinding(
			bindings,
			entry.binding,
			call("bindings.hyperdrive", options),
			sourcePath,
			report
		);
	}
	convertArrayBindings("k2", "binding", "bindings.k2", [["stream", "id"]], {
		remote: true,
	});
	convertArrayBindings(
		"kv_namespaces",
		"binding",
		"bindings.kv",
		[["id", "id"]],
		{ remote: true, unsupported: ["preview_id"] }
	);
	convertArrayBindings(
		"mtls_certificates",
		"binding",
		"bindings.mtlsCertificate",
		[["certificate_id", "id"]],
		{ remote: true }
	);
	for (const [index, entry] of getRecords(source, "pipelines").entries()) {
		const sourcePath = pathFor("pipelines", index);
		// The deprecated `pipeline` field names a legacy pipeline, which
		// `@cloudflare/config` doesn't support. It isn't a stream ID, so write a
		// placeholder for the user to replace instead of copying it.
		const isLegacy = entry.stream === undefined && entry.pipeline !== undefined;
		const options = optionsFromRecord(
			{
				...entry,
				streamId: isLegacy
					? LEGACY_PIPELINE_STREAM_ID_PLACEHOLDER
					: entry.stream,
			},
			[["streamId", "streamId"]],
			true
		);
		if (isLegacy) {
			const followUp = createFollowUp(
				"legacy-pipeline-binding",
				`The Pipelines binding at \`${sourcePath}\` used the deprecated \`pipeline\` field, which names a legacy pipeline. Set \`streamId\` to the ID of the stream to write to.`,
				{ sourcePath }
			);
			report(followUp, { inline: true });
			const streamId = options.properties.find(
				(property) => property.key === "streamId"
			);
			if (streamId) {
				streamId.comments = [followUpToComment(followUp)];
			}
		}
		imports.add("bindings");
		addBinding(
			bindings,
			entry.binding,
			call("bindings.pipeline", options),
			sourcePath,
			report
		);
	}
	for (const [index, entry] of getRecords(source, "r2_buckets").entries()) {
		const options = optionsFromRecord(entry, [
			["bucket_name", "name"],
			["jurisdiction", "jurisdiction"],
		]);
		const sourcePath = pathFor("r2_buckets", index);
		const dev: UnknownRecord = {};
		if (typeof entry.remote === "boolean") {
			dev.remote = entry.remote;
		}

		const localDev = getRecord(entry, "local_dev");
		const credentials =
			localDev && getRecord(localDev, "experimental_s3_credentials");
		const hasValidCredentials =
			credentials !== undefined &&
			typeof credentials.accessKeyId === "string" &&
			typeof credentials.secretAccessKey === "string";
		if (hasValidCredentials) {
			dev.experimentalS3Credentials = {
				accessKeyId: credentials.accessKeyId,
				secretAccessKey: credentials.secretAccessKey,
			};
		}

		const hasUnsupportedLocalDevOptions =
			localDev !== undefined &&
			Object.keys(localDev).some(
				(key) => key !== "experimental_s3_credentials"
			);
		if (
			hasOwn(entry, "local_dev") &&
			(!localDev ||
				hasUnsupportedLocalDevOptions ||
				(hasOwn(localDev, "experimental_s3_credentials") &&
					!hasValidCredentials))
		) {
			reportUnsupportedOptions(entry, ["local_dev"], sourcePath, report);
		}

		if (Object.keys(dev).length > 0) {
			options.properties.push({ key: "dev", value: objectFromRecord(dev) });
		}

		imports.add("bindings");
		addBinding(
			bindings,
			entry.binding,
			call("bindings.r2", options),
			sourcePath,
			report
		);
		if (
			hasOwn(entry, "preview_bucket_name") &&
			entry.preview_bucket_name !== entry.bucket_name
		) {
			reportUnsupportedOptions(
				entry,
				["preview_bucket_name"],
				sourcePath,
				report
			);
		}
	}
	convertArrayBindings(
		"secrets_store_secrets",
		"binding",
		"bindings.secretsStoreSecret",
		[
			["store_id", "storeId"],
			["secret_name", "secretName"],
		]
	);
	for (const [index, entry] of getRecords(source, "vectorize").entries()) {
		imports.add("bindings");
		addBinding(
			bindings,
			entry.binding,
			call(
				entry.index_version === "v2"
					? "bindings.vectorizeV2"
					: "bindings.vectorize",
				optionsFromRecord(entry, [["index_name", "name"]], true)
			),
			pathFor("vectorize", index),
			report
		);
	}
	convertArrayBindings("oidc_tokens", "binding", "bindings.oidcToken", [
		["audience", "audience"],
		["alg", "alg"],
	]);
	convertArrayBindings(
		"vpc_services",
		"binding",
		"bindings.vpcService",
		[["service_id", "id"]],
		{ remote: true }
	);
	convertArrayBindings(
		"vpc_networks",
		"binding",
		"bindings.vpcNetwork",
		[
			["tunnel_id", "tunnelId"],
			["network_id", "networkId"],
		],
		{ remote: true }
	);

	for (const [index, entry] of getRecords(
		source,
		"dispatch_namespaces"
	).entries()) {
		const options = optionsFromRecord(
			entry,
			[["namespace", "namespace"]],
			true
		);
		const outbound = getRecord(entry, "outbound");
		if (outbound) {
			const outboundTarget = { ...outbound };
			if (
				typeof outbound.service === "string" &&
				typeof outbound.environment === "string"
			) {
				outboundTarget.service = `${outbound.service}-${outbound.environment}`;
			}

			const outboundOptions = optionsFromRecord(outboundTarget, [
				["service", "worker"],
				["parameters", "parameters"],
			]);
			options.properties.push({
				key: "outbound",
				value: outboundOptions,
			});

			if (hasOwn(outbound, "environment")) {
				report(
					createFollowUp(
						"service-environment",
						"A dispatch namespace uses a legacy service environment. Verify its target Worker name.",
						{ sourcePath: pathFor("dispatch_namespaces", index) }
					)
				);
			}
		}

		imports.add("bindings");

		addBinding(
			bindings,
			entry.binding,
			call("bindings.dispatchNamespace", options),
			pathFor("dispatch_namespaces", index),
			report
		);
	}

	for (const [index, entry] of getRecords(source, "send_email").entries()) {
		imports.add("bindings");
		addBinding(
			bindings,
			entry.name,
			call(
				"bindings.sendEmail",
				optionsFromRecord(
					entry,
					[
						["destination_address", "destinationAddress"],
						["allowed_destination_addresses", "allowedDestinationAddresses"],
						["allowed_sender_addresses", "allowedSenderAddresses"],
					],
					true
				)
			),
			pathFor("send_email", index),
			report
		);
	}

	const queues = getRecord(source, "queues");
	if (queues) {
		for (const [index, entry] of getRecords(queues, "producers").entries()) {
			imports.add("bindings");
			addBinding(
				bindings,
				entry.binding,
				call(
					"bindings.queue",
					optionsFromRecord(
						entry,
						[
							["queue", "name"],
							["delivery_delay", "deliveryDelay"],
						],
						true
					)
				),
				pathFor("queues.producers", index),
				report
			);
		}
	}

	for (const [index, entry] of getRecords(source, "services").entries()) {
		let worker = entry.service;
		if (typeof entry.environment === "string" && typeof worker === "string") {
			worker = `${worker}-${entry.environment}`;
			report(
				createFollowUp(
					"service-environment",
					"A service binding used a legacy service environment. Verify the generated Worker name.",
					{ sourcePath: pathFor("services", index) }
				)
			);
		}

		const service = { ...entry, service: worker };
		imports.add("bindings");

		addBinding(
			bindings,
			entry.binding,
			call(
				"bindings.worker",
				optionsFromRecord(
					service,
					[
						["service", "worker"],
						["entrypoint", "exportName"],
						["props", "props"],
					],
					true
				)
			),
			pathFor("services", index),
			report
		);
	}

	const durableObjects = getRecord(source, "durable_objects");
	if (durableObjects) {
		reportUnsupportedOptions(
			durableObjects,
			["code_update_strategy"],
			pathFor("durable_objects"),
			report
		);
		for (const [index, entry] of getRecords(
			durableObjects,
			"bindings"
		).entries()) {
			let worker =
				typeof entry.script_name === "string"
					? entry.script_name
					: typeof source.name === "string"
						? source.name
						: "TODO";
			if (typeof entry.environment === "string") {
				worker = `${worker}-${entry.environment}`;
			}

			const sourcePath = pathFor(`durable_objects.bindings[${index}]`);
			imports.add("bindings");

			addBinding(
				bindings,
				entry.name,
				call(
					"bindings.durableObject",
					optionsFromRecord(
						{
							export_name: entry.class_name,
							worker,
						},
						[
							["worker", "worker"],
							["export_name", "exportName"],
						]
					)
				),
				sourcePath,
				report
			);
			if (
				typeof entry.class_name !== "string" ||
				entry.class_name.length === 0
			) {
				report(
					createFollowUp(
						"durable-object-missing-class",
						`The Durable Object binding at \`${sourcePath}\` has no \`class_name\`. Set it to the class exported by the Worker.`,
						{ docsUrl: DURABLE_OBJECT_EXPORTS_DOCS_URL, sourcePath }
					)
				);
			}
		}
	}

	const workflows = getRecords(source, "workflows");
	if (workflows.length > 0) {
		for (const [index, entry] of workflows.entries()) {
			const sourcePath = pathFor("workflows", index);
			if (
				typeof entry.class_name !== "string" ||
				entry.class_name.length === 0
			) {
				report(
					createFollowUp(
						"workflow-missing-class",
						`The Workflow binding at \`${sourcePath}\` has no \`class_name\` and was not migrated.`,
						{ sourcePath }
					)
				);
				continue;
			}

			// A Workflow defined by another Worker keeps its settings on that
			// Worker's export; this Worker only binds to it. A Workflow this Worker
			// defines, including one whose `script_name` names this Worker, also gets
			// an `exports.workflow` entry (see convertExports).
			const external = !isLocalWorkflow(entry, source);
			const worker = external
				? String(entry.script_name)
				: typeof source.name === "string"
					? source.name
					: "TODO";

			imports.add("bindings");
			addBinding(
				bindings,
				entry.binding,
				call(
					"bindings.workflow",
					optionsFromRecord(
						{ name: entry.name, worker, export_name: entry.class_name },
						[
							["name", "name"],
							["worker", "worker"],
							["export_name", "exportName"],
						]
					)
				),
				sourcePath,
				report
			);
			if (external) {
				reportUnsupportedOptions(entry, WORKFLOW_SETTINGS, sourcePath, report);
			}
		}
	}

	function convertSingletonBinding(
		field: string,
		nameKey: string,
		callee: string,
		unsupported: string[] = []
	): void {
		const entry = getRecord(source, field);
		if (!entry) {
			return;
		}

		imports.add("bindings");

		addBinding(
			bindings,
			entry[nameKey],
			call(callee, optionsFromRecord(entry, [], true)),
			pathFor(field),
			report
		);
		reportUnsupportedOptions(entry, unsupported, pathFor(field), report);
	}

	convertSingletonBinding("ai", "binding", "bindings.ai", ["staging"]);
	convertSingletonBinding("analytics", "binding", "bindings.analyticsSql");
	convertSingletonBinding("browser", "binding", "bindings.browser");
	// `images.url_transformations` is migrated to the top-level `images` field,
	// so an `images` block without a `binding` has no binding to migrate.
	const images = getRecord(source, "images");
	if (
		!images ||
		hasOwn(images, "binding") ||
		!hasOwn(images, "url_transformations")
	) {
		convertSingletonBinding("images", "binding", "bindings.images");
	}
	convertSingletonBinding("media", "binding", "bindings.media");
	convertSingletonBinding("stream", "binding", "bindings.stream");

	const versionMetadata = getRecord(source, "version_metadata");
	if (versionMetadata) {
		imports.add("bindings");
		addBinding(
			bindings,
			versionMetadata.binding,
			call("bindings.versionMetadata"),
			pathFor("version_metadata"),
			report
		);
	}

	for (const [index, entry] of getRecords(source, "ratelimits").entries()) {
		imports.add("bindings");
		addBinding(
			bindings,
			entry.name,
			call(
				"bindings.rateLimit",
				optionsFromRecord(entry, [
					["namespace_id", "namespace"],
					["simple", "simple"],
				])
			),
			pathFor("ratelimits", index),
			report
		);
	}

	for (const [index, entry] of getRecords(source, "worker_loaders").entries()) {
		imports.add("bindings");
		addBinding(
			bindings,
			entry.binding,
			call("bindings.workerLoader"),
			pathFor("worker_loaders", index),
			report
		);
	}

	const logfwdr = getRecord(source, "logfwdr");
	if (logfwdr) {
		for (const [index, entry] of getRecords(logfwdr, "bindings").entries()) {
			imports.add("bindings");
			addBinding(
				bindings,
				entry.name,
				call(
					"bindings.logfwdr",
					optionsFromRecord(entry, [["destination", "destination"]])
				),
				pathFor("logfwdr.bindings", index),
				report
			);
		}
	}

	const unsafe = getRecord(source, "unsafe");
	if (unsafe) {
		for (const [index, entry] of getRecords(unsafe, "bindings").entries()) {
			const type = entry.type;
			const output = objectFromRecord({
				...entry,
				type: `unsafe:${String(type)}`,
			});
			output.properties = output.properties.filter(({ key }) => key !== "name");
			addBinding(
				bindings,
				entry.name,
				output,
				pathFor("unsafe.bindings", index),
				report
			);
		}
	}

	const assets = getRecord(source, "assets");
	if (assets && typeof assets.binding === "string") {
		imports.add("bindings");
		addBinding(
			bindings,
			assets.binding,
			call("bindings.assets"),
			pathFor("assets.binding"),
			report
		);
	}

	if (bindings.size === 0) {
		return undefined;
	}

	return {
		kind: "object",
		properties: [...bindings].map(([key, value]) => ({
			key,
			value,
		})),
	};
}
