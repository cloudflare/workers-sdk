import {
	DURABLE_OBJECT_EXPORTS_DOCS_URL,
	PREVIEW_DURABLE_OBJECTS_DOCS_URL,
	createFollowUp,
	followUpToComment,
} from "../follow-ups";
import {
	WORKFLOW_SETTINGS,
	getExportedWorkflowNames,
	isLocalWorkflow,
} from "./exports";
import {
	call,
	getRecord,
	getRecords,
	getStrings,
	hasOwn,
	isRecord,
	objectFromRecord,
	optionsFromRecord,
	toOutputValue,
	type UnknownRecord,
} from "./helpers";
import type { MigrationFollowUp, OutputObject, OutputValue } from "./types";

/** The Wrangler and `cf` option names of each federated credential provider. */
const FEDERATED_CREDENTIAL_OPTIONS: Record<
	string,
	ReadonlyArray<readonly [string, string]>
> = {
	aws: [
		["role_arn", "roleArn"],
		["region", "region"],
	],
	gcp: [
		["workload_identity_provider", "workloadIdentityProvider"],
		["service_account", "serviceAccount"],
		["scopes", "scopes"],
		["subject", "subject"],
		["target_url", "targetUrl"],
	],
	anthropic: [
		["organization_id", "organizationId"],
		["federation_rule_id", "federationRuleId"],
		["service_account_id", "serviceAccountId"],
		["workspace_id", "workspaceId"],
	],
	openai: [
		["identity_provider_id", "identityProviderId"],
		["service_account_id", "serviceAccountId"],
	],
};

/** Written in place of a legacy pipeline name, which isn't a stream ID. */
const LEGACY_PIPELINE_STREAM_ID_PLACEHOLDER = "STREAM_ID";

/** The compatibility date from which `ctx.exports` is on by default. */
const CTX_EXPORTS_COMPATIBILITY_DATE = "2025-11-17";

type Report = (
	followUp: MigrationFollowUp,
	options?: { inline?: boolean }
) => void;

/** @returns Whether the binding was added. */
function addBinding(
	bindings: Map<string, OutputValue>,
	name: unknown,
	value: OutputValue,
	sourcePath: string,
	report: (followUp: MigrationFollowUp) => void
): boolean {
	if (typeof name !== "string" || name.length === 0) {
		report(
			createFollowUp(
				"invalid-binding",
				`A binding at \`${sourcePath}\` has no valid binding name and was not migrated.`,
				{ sourcePath }
			)
		);
		return false;
	}

	if (bindings.has(name)) {
		report(
			createFollowUp(
				"binding-name-collision",
				`Multiple Wrangler bindings use the name \`${name}\`. Resolve the collision manually.`,
				{ sourcePath }
			)
		);
		return false;
	}

	bindings.set(name, value);
	return true;
}

/**
 * Explains what the Worker needs before `exports` works.
 *
 * @returns A sentence for the follow-up, or `undefined` when `ctx.exports` is
 * already on.
 */
function getCtxExportsRequirement(source: UnknownRecord): string | undefined {
	const flags = getStrings(source, "compatibility_flags");
	const enabled =
		flags.includes("enable_ctx_exports") ||
		(typeof source.compatibility_date === "string" &&
			source.compatibility_date >= CTX_EXPORTS_COMPATIBILITY_DATE);
	const requirement = `a \`compatibilityDate\` of \`${CTX_EXPORTS_COMPATIBILITY_DATE}\` or later, or the \`enable_ctx_exports\` compatibility flag`;
	// workerd rejects a Worker that sets both flags, so adding
	// `enable_ctx_exports` doesn't undo `disable_ctx_exports`.
	if (flags.includes("disable_ctx_exports")) {
		return `\`exports\` is off because of the \`disable_ctx_exports\` compatibility flag. Remove it${enabled ? "" : `, then set ${requirement}`}.`;
	}

	return enabled ? undefined : `\`exports\` needs ${requirement}.`;
}

/** A binding to an export of the Worker that declares it. */
interface SelfBinding {
	/** The binding's name in `worker.env`. */
	binding: string;
	/** The export the binding targets: a class name, or `default`. */
	exportName: string;
	/** The generated binding options. Their `worker` option gets the comment. */
	options: OutputObject;
	sourcePath: string;
	/**
	 * Whether calls through `exports` stay inside a Preview, as they do for
	 * Durable Objects and Worker entrypoints.
	 */
	previewIsolated: boolean;
	/**
	 * Set for a Preview Durable Object binding that had no `script_name`. Each
	 * Wrangler Preview had its own namespace, but the migrated binding names the
	 * Worker, so it targets the deployed Worker's namespace. Its objects run the
	 * deployed code and use the deployed data.
	 */
	targetsDeployedNamespace?: boolean;
}

/**
 * Reports a binding to the Worker's own export, which `exports` from
 * `cloudflare:workers` reaches with types. A binding targets the Worker it
 * names, so in a Preview it reaches the deployed Worker. The follow-up blocks
 * the migration only when that changes what the binding reaches.
 */
function reportSelfBinding(
	selfBinding: SelfBinding,
	source: UnknownRecord,
	report: Report
): void {
	const { binding, exportName, options, sourcePath } = selfBinding;
	const workerOption = options.properties.find(({ key }) => key === "worker");
	const replacement = `\`exports.${exportName}\` from \`cloudflare:workers\` (or \`ctx.exports.${exportName}\`)`;
	const removal = `remove \`${binding}\` from \`worker.env\``;
	const sentences = selfBinding.targetsDeployedNamespace
		? [
				`\`${binding}\` had no \`script_name\`, so each Wrangler Preview had its own \`${exportName}\` namespace.`,
				`The migrated binding names \`${String(workerOption?.value)}\`, so Previews now call the deployed Worker's \`${exportName}\` objects, which run the deployed code and use the deployed data.`,
				`To give each Preview its own namespace again, use ${replacement} instead, then ${removal}.`,
			]
		: [
				`\`${binding}\` binds to ${exportName === "default" ? "this Worker's default export" : `\`${exportName}\`, which this Worker exports`}.`,
				`Use ${replacement} instead: it's typed${selfBinding.previewIsolated ? ", and in a Preview it stays inside the Preview" : ""}.`,
				...(options.properties.some(({ key }) => key === "props")
					? [`To pass \`props\`, call \`exports.${exportName}({ props })\`.`]
					: []),
				`Then ${removal}.`,
			];
	const requirement = getCtxExportsRequirement(source);
	if (requirement) {
		sentences.push(requirement);
	}

	const followUp = createFollowUp(
		selfBinding.targetsDeployedNamespace
			? "preview-durable-object-namespace"
			: "self-binding",
		sentences.join(" "),
		{
			blocking: selfBinding.targetsDeployedNamespace ?? false,
			docsUrl: selfBinding.targetsDeployedNamespace
				? PREVIEW_DURABLE_OBJECTS_DOCS_URL
				: DURABLE_OBJECT_EXPORTS_DOCS_URL,
			sourcePath,
		}
	);
	report(followUp, { inline: true });
	if (workerOption) {
		workerOption.comments = [
			...(workerOption.comments ?? []),
			followUpToComment(followUp),
		];
	}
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

const CODE_UPDATE_MODE_FLAG = "--durable-objects-code-update-mode";
const CODE_UPDATE_MAX_DELAY_FLAG = "--durable-objects-code-update-max-delay";

/**
 * Builds the `cf deploy` flags that apply a Wrangler Durable Object code update strategy.
 * Like Wrangler, `immediate` ignores any `max_delay`, and a `deferred` strategy without one
 * leaves the delay to the default.
 *
 * @param strategy The `durable_objects.code_update_strategy` value from the Wrangler config.
 *
 * @returns The flags, or `undefined` when the value isn't a valid strategy.
 */
function codeUpdateStrategyFlags(strategy: unknown): string | undefined {
	if (!isRecord(strategy)) {
		return undefined;
	}
	if (strategy.mode === "immediate") {
		return `${CODE_UPDATE_MODE_FLAG} immediate`;
	}
	if (strategy.mode !== "deferred") {
		return undefined;
	}
	if (strategy.max_delay === undefined) {
		return `${CODE_UPDATE_MODE_FLAG} deferred`;
	}
	if (
		typeof strategy.max_delay === "number" &&
		Number.isFinite(strategy.max_delay)
	) {
		return `${CODE_UPDATE_MODE_FLAG} deferred ${CODE_UPDATE_MAX_DELAY_FLAG} ${strategy.max_delay}`;
	}
	return undefined;
}

/**
 * Reports a Durable Object code update strategy, which `cloudflare.config.ts` can't express,
 * with the `cf deploy` command that applies it instead. Wrangler only accepts a strategy at
 * the top level and in environments, and environments become modes.
 *
 * @param strategy The `durable_objects.code_update_strategy` value from the Wrangler config.
 * @param sourcePrefix The branch the strategy belongs to: `""` or `env.<name>`.
 * @param report Records the follow-up.
 */
function reportCodeUpdateStrategy(
	strategy: unknown,
	sourcePrefix: string,
	report: (followUp: MigrationFollowUp) => void
): void {
	const sourcePath = [sourcePrefix, "durable_objects.code_update_strategy"]
		.filter(Boolean)
		.join(".");
	const environmentName = sourcePrefix.startsWith("env.")
		? sourcePrefix.slice("env.".length)
		: undefined;
	// A name that would need quoting stays out of the command: no quoting is both safe and
	// portable, as sh expands `$(...)` inside double quotes and Windows cmd keeps single quotes.
	const isPlainName =
		environmentName !== undefined && /^[\w.-]+$/.test(environmentName);
	const modeFlag = isPlainName ? ` --mode ${environmentName}` : "";
	const modeHint =
		environmentName !== undefined && !isPlainName
			? ", adding `--mode` to select this environment"
			: "";
	const flags = codeUpdateStrategyFlags(strategy);

	report(
		createFollowUp(
			"durable-object-code-update-strategy",
			flags === undefined
				? `\`${sourcePath}\` is not a valid code update strategy and can't be set in \`cloudflare.config.ts\`. Pass \`${CODE_UPDATE_MODE_FLAG}\` and \`${CODE_UPDATE_MAX_DELAY_FLAG}\` to \`cf deploy${modeFlag}\` instead${modeHint}.`
				: `\`${sourcePath}\` can't be set in \`cloudflare.config.ts\`. To keep it, deploy with \`cf deploy${modeFlag} ${flags}\`${modeHint}.`,
			{ sourcePath }
		)
	);
}

export function convertBindings(
	source: UnknownRecord,
	sourcePrefix: string,
	imports: Set<string>,
	report: Report
): OutputObject | undefined {
	const bindings = new Map<string, OutputValue>();
	const workerName = typeof source.name === "string" ? source.name : "TODO";
	const isPreview =
		sourcePrefix === "previews" || sourcePrefix.endsWith(".previews");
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

	for (const [name, value] of Object.entries(
		getRecord(source, "json_vars") ?? {}
	)) {
		const sourcePath = `${pathFor("json_vars")}.${name}`;
		if (typeof value !== "string") {
			report(
				createFollowUp(
					"invalid-binding",
					`\`${sourcePath}\` is not a string and was not migrated. Use \`vars\` for non-string JSON values.`,
					{ sourcePath }
				)
			);
			continue;
		}
		imports.add("bindings");
		addBinding(
			bindings,
			name,
			call("bindings.json", value),
			sourcePath,
			report
		);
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
	convertArrayBindings(
		"vectorize",
		"binding",
		"bindings.vectorize",
		[["index_name", "name"]],
		{ remote: true }
	);
	convertArrayBindings(
		"oidc_tokens",
		"binding",
		"bindings.oidcToken",
		[
			["audience", "audience"],
			["alg", "alg"],
		],
		{ remote: true }
	);

	for (const [index, entry] of getRecords(
		source,
		"federated_credentials"
	).entries()) {
		const sourcePath = pathFor("federated_credentials", index);
		const mappings =
			typeof entry.provider === "string" &&
			Object.hasOwn(FEDERATED_CREDENTIAL_OPTIONS, entry.provider)
				? FEDERATED_CREDENTIAL_OPTIONS[entry.provider]
				: undefined;
		if (mappings === undefined) {
			report(
				createFollowUp(
					"invalid-binding",
					`The federated credential binding at \`${sourcePath}\` has no supported \`provider\` and was not migrated.`,
					{ sourcePath }
				)
			);
			continue;
		}
		imports.add("bindings");
		addBinding(
			bindings,
			entry.binding,
			call(
				"bindings.federatedCredential",
				optionsFromRecord(
					entry,
					[["provider", "provider"], ...mappings, ["audience", "audience"]],
					true
				)
			),
			sourcePath,
			report
		);
	}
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
		const sourcePath = pathFor("services", index);
		const options = optionsFromRecord(
			service,
			[
				["service", "worker"],
				["entrypoint", "exportName"],
				["props", "props"],
			],
			true
		);
		imports.add("bindings");

		if (
			addBinding(
				bindings,
				entry.binding,
				call("bindings.worker", options),
				sourcePath,
				report
			) &&
			typeof worker === "string" &&
			worker === source.name
		) {
			reportSelfBinding(
				{
					binding: String(entry.binding),
					exportName:
						typeof entry.entrypoint === "string" ? entry.entrypoint : "default",
					options,
					previewIsolated: true,
					sourcePath,
				},
				source,
				report
			);
		}
	}

	const durableObjects = getRecord(source, "durable_objects");
	if (durableObjects) {
		if (isPreview) {
			reportUnsupportedOptions(
				durableObjects,
				["code_update_strategy"],
				pathFor("durable_objects"),
				report
			);
		} else if (hasOwn(durableObjects, "code_update_strategy")) {
			reportCodeUpdateStrategy(
				durableObjects.code_update_strategy,
				sourcePrefix,
				report
			);
		}
		for (const [index, entry] of getRecords(
			durableObjects,
			"bindings"
		).entries()) {
			let worker =
				typeof entry.script_name === "string" ? entry.script_name : workerName;
			if (typeof entry.environment === "string") {
				worker = `${worker}-${entry.environment}`;
			}

			const sourcePath = pathFor(`durable_objects.bindings[${index}]`);
			const options = optionsFromRecord(
				{
					export_name: entry.class_name,
					worker,
				},
				[
					["worker", "worker"],
					["export_name", "exportName"],
				]
			);
			imports.add("bindings");

			const added = addBinding(
				bindings,
				entry.name,
				call("bindings.durableObject", options),
				sourcePath,
				report
			);
			if (typeof entry.class_name === "string" && entry.class_name.length > 0) {
				if (added && worker === workerName) {
					reportSelfBinding(
						{
							binding: String(entry.name),
							exportName: entry.class_name,
							options,
							previewIsolated: true,
							targetsDeployedNamespace:
								isPreview && typeof entry.script_name !== "string",
							sourcePath,
						},
						source,
						report
					);
				}
			} else {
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
		const exportedWorkflowNames = getExportedWorkflowNames(source);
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
			const worker = external ? String(entry.script_name) : workerName;
			const options = optionsFromRecord(
				{ name: entry.name, worker, export_name: entry.class_name },
				[
					["name", "name"],
					["worker", "worker"],
					["export_name", "exportName"],
				]
			);

			imports.add("bindings");
			const added = addBinding(
				bindings,
				entry.binding,
				call("bindings.workflow", options),
				sourcePath,
				report
			);
			if (external) {
				reportUnsupportedOptions(entry, WORKFLOW_SETTINGS, sourcePath, report);
			} else if (
				added &&
				exportedWorkflowNames.get(entry.class_name) === entry.name
			) {
				reportSelfBinding(
					{
						binding: String(entry.binding),
						exportName: entry.class_name,
						options,
						previewIsolated: false,
						sourcePath,
					},
					source,
					report
				);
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
	convertSingletonBinding("otlp", "binding", "bindings.otlp");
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
					["scope", "scope"],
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
