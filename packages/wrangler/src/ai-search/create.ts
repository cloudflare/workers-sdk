import path from "node:path";
import { parseJSON, readFileSync, UserError } from "@cloudflare/workers-utils";
import { isNonInteractiveOrCI } from "@cloudflare/workers-utils";
import { fetchPagedListResult } from "../cfetch";
import { createCommand } from "../core/create-command";
import { confirm, prompt, select } from "../dialogs";
import { logger } from "../logger";
import { createR2Bucket, listR2Buckets } from "../r2/helpers/bucket";
import { requireAuth } from "../user";
import {
	createInstance,
	createNamespace,
	DEFAULT_NAMESPACE,
	listTokens,
} from "./client";
import type {
	AiSearchCustomMetadata,
	AiSearchCustomMetadataDataType,
	AiSearchNamespace,
	AiSearchParseType,
} from "./types";

const CREATE_NEW_BUCKET = "__create_new__";
const CREATE_NEW_NAMESPACE = "__create_new__";

const CUSTOM_METADATA_DATA_TYPES = [
	"text",
	"number",
	"boolean",
	"datetime",
] as const satisfies readonly AiSearchCustomMetadataDataType[];

const PARSE_TYPES = [
	"sitemap",
	"discover",
] as const satisfies readonly AiSearchParseType[];

// Reserved field names rejected by the AI Search backend; validated client-side
// for fast feedback. Keep in sync with apps/config-api validation rules.
const CUSTOM_METADATA_RESERVED_FIELD_NAMES = new Set([
	"timestamp",
	"folder",
	"filename",
]);

const CUSTOM_METADATA_MAX_ENTRIES = 20;

function isCustomMetadataDataType(
	value: string
): value is AiSearchCustomMetadataDataType {
	return (CUSTOM_METADATA_DATA_TYPES as readonly string[]).includes(value);
}

function validateCustomMetadataFieldName(
	fieldName: string,
	existing: AiSearchCustomMetadata[]
): true | string {
	if (fieldName.length === 0) {
		return "Field name is required.";
	}
	if (CUSTOM_METADATA_RESERVED_FIELD_NAMES.has(fieldName.toLowerCase())) {
		return `"${fieldName}" is a reserved field name. Reserved: ${[...CUSTOM_METADATA_RESERVED_FIELD_NAMES].join(", ")}.`;
	}
	const lower = fieldName.toLowerCase();
	if (existing.some((m) => m.field_name.toLowerCase() === lower)) {
		return `Field name "${fieldName}" is already defined.`;
	}
	return true;
}

function parseCustomMetadataFlag(
	values: ReadonlyArray<string | number>
): AiSearchCustomMetadata[] {
	const result: AiSearchCustomMetadata[] = [];
	const errors: string[] = [];
	for (const value of values) {
		const raw = String(value);
		const idx = raw.indexOf(":");
		if (idx === -1) {
			errors.push(
				`Invalid --custom-metadata value "${raw}". ` +
					`Expected format: field_name:data_type ` +
					`(data_type one of ${CUSTOM_METADATA_DATA_TYPES.join(", ")}).`
			);
			continue;
		}
		const fieldName = raw.slice(0, idx).trim();
		const dataType = raw.slice(idx + 1).trim();
		const fieldValidation = validateCustomMetadataFieldName(fieldName, result);
		if (fieldValidation !== true) {
			errors.push(
				`Invalid --custom-metadata value "${raw}": ${fieldValidation}`
			);
			continue;
		}
		if (!isCustomMetadataDataType(dataType)) {
			errors.push(
				`Invalid --custom-metadata value "${raw}": data_type must be one of ${CUSTOM_METADATA_DATA_TYPES.join(", ")}.`
			);
			continue;
		}
		result.push({ field_name: fieldName, data_type: dataType });
	}
	if (result.length > CUSTOM_METADATA_MAX_ENTRIES) {
		errors.push(
			`At most ${CUSTOM_METADATA_MAX_ENTRIES} custom metadata fields are allowed (got ${result.length}).`
		);
	}
	if (errors.length > 0) {
		throw new UserError(
			errors.length === 1
				? errors[0]
				: `Found ${errors.length} errors in --custom-metadata values:\n` +
						errors.map((e) => `  - ${e}`).join("\n"),
			{
				telemetryMessage: false,
			}
		);
	}
	return result;
}

/**
 * Reads a JSON file describing custom metadata fields and returns the parsed
 * list. Only accepts a bare array of `{ field_name, data_type }` objects, e.g.
 * `[{ "field_name": "title", "data_type": "text" }]`.
 */
function parseCustomMetadataSchemaFile(
	filePath: string
): AiSearchCustomMetadata[] {
	const resolvedPath = path.resolve(filePath);
	const parsed = parseJSON(readFileSync(resolvedPath), resolvedPath) as unknown;

	if (!Array.isArray(parsed)) {
		throw new UserError(
			`Invalid custom metadata schema in "${resolvedPath}". ` +
				`Expected an array of { field_name, data_type } objects.`,
			{
				telemetryMessage: false,
			}
		);
	}

	const result: AiSearchCustomMetadata[] = [];
	const errors: string[] = [];
	parsed.forEach((entry, index) => {
		if (entry === null || typeof entry !== "object") {
			errors.push(
				`Invalid custom metadata entry at index ${index} in "${resolvedPath}": ` +
					`expected an object with "field_name" and "data_type".`
			);
			return;
		}
		const { field_name: fieldNameRaw, data_type: dataTypeRaw } = entry as {
			field_name?: unknown;
			data_type?: unknown;
		};
		if (typeof fieldNameRaw !== "string") {
			errors.push(
				`Invalid custom metadata entry at index ${index} in "${resolvedPath}": ` +
					`"field_name" must be a string.`
			);
			return;
		}
		if (typeof dataTypeRaw !== "string") {
			errors.push(
				`Invalid custom metadata entry at index ${index} in "${resolvedPath}": ` +
					`"data_type" must be a string.`
			);
			return;
		}
		const fieldName = fieldNameRaw.trim();
		const fieldValidation = validateCustomMetadataFieldName(fieldName, result);
		if (fieldValidation !== true) {
			errors.push(
				`Invalid custom metadata entry at index ${index} in "${resolvedPath}": ${fieldValidation}`
			);
			return;
		}
		if (!isCustomMetadataDataType(dataTypeRaw)) {
			errors.push(
				`Invalid custom metadata entry at index ${index} in "${resolvedPath}": ` +
					`"data_type" must be one of ${CUSTOM_METADATA_DATA_TYPES.join(", ")}.`
			);
			return;
		}
		result.push({ field_name: fieldName, data_type: dataTypeRaw });
	});

	if (result.length > CUSTOM_METADATA_MAX_ENTRIES) {
		errors.push(
			`At most ${CUSTOM_METADATA_MAX_ENTRIES} custom metadata fields are allowed (got ${result.length}) in "${resolvedPath}".`
		);
	}
	if (errors.length > 0) {
		throw new UserError(
			errors.length === 1
				? errors[0]
				: `Found ${errors.length} errors in custom metadata schema "${resolvedPath}":\n` +
						errors.map((e) => `  - ${e}`).join("\n"),
			{
				telemetryMessage: false,
			}
		);
	}
	return result;
}

export const aiSearchCreateCommand = createCommand({
	metadata: {
		description: "Create a new AI Search instance",
		status: "open beta",
		owner: "Product: AI Search",
	},
	behaviour: {
		printBanner: (args) => !args.json,
	},
	args: {
		name: {
			type: "string",
			demandOption: true,
			description:
				"The name of the AI Search instance to create (must be unique within its namespace).",
		},
		namespace: {
			type: "string",
			alias: "n",
			description: "The namespace to create the instance in.",
		},
		source: {
			type: "string",
			description: "Data source identifier (R2 bucket name or web URL).",
		},
		type: {
			type: "string",
			choices: ["builtin", "r2", "web-crawler"],
			description: "The source type for the instance.",
		},
		"parse-type": {
			type: "string",
			choices: PARSE_TYPES,
			description:
				"How website URLs are discovered (--type web-crawler only). " +
				"'sitemap' reads XML sitemaps; 'discover' follows links recursively. " +
				"Defaults to 'sitemap'.",
		},
		"source-jurisdiction": {
			type: "string",
			requiresArg: true,
			description:
				"The R2 jurisdiction of the source bucket (e.g. eu, fedramp). " +
				"Only valid with --type r2; omit for no specific jurisdiction.",
		},
		"embedding-model": {
			type: "string",
			description: "Embedding model to use.",
		},
		"generation-model": {
			type: "string",
			description: "LLM model for chat completions.",
		},
		"chunk-size": {
			type: "number",
			description: "Chunk size for document splitting (min: 64).",
		},
		"chunk-overlap": {
			type: "number",
			description: "Overlap between document chunks.",
		},
		"max-num-results": {
			type: "number",
			description: "Maximum search results per query.",
		},
		reranking: {
			type: "boolean",
			description: "Enable reranking of search results.",
		},
		"reranking-model": {
			type: "string",
			description: "Model to use for reranking.",
		},
		"hybrid-search": {
			type: "boolean",
			description: "Enable hybrid (keyword + vector) search.",
		},
		cache: {
			type: "boolean",
			description: "Enable response caching.",
		},
		"score-threshold": {
			type: "number",
			description: "Minimum relevance score threshold (0-1).",
		},
		prefix: {
			type: "string",
			description: "R2 key prefix to scope indexing.",
		},
		"include-items": {
			type: "array",
			string: true,
			description: "Glob patterns for items to include.",
		},
		"exclude-items": {
			type: "array",
			string: true,
			description: "Glob patterns for items to exclude.",
		},
		"custom-metadata": {
			type: "array",
			string: true,
			description:
				"Custom metadata fields, formatted as 'field_name:data_type'. " +
				`data_type must be one of: ${CUSTOM_METADATA_DATA_TYPES.join(", ")}. ` +
				"Repeat the flag for multiple fields (e.g. --custom-metadata title:text --custom-metadata views:number).",
			conflicts: ["custom-metadata-schema"],
		},
		"custom-metadata-schema": {
			type: "string",
			requiresArg: true,
			description:
				"Path to a JSON file describing custom metadata fields. " +
				'The file must contain an array of { "field_name", "data_type" } objects. ' +
				"Mutually exclusive with --custom-metadata.",
			conflicts: ["custom-metadata"],
		},
		json: {
			type: "boolean",
			default: false,
			description: "Return output as clean JSON",
		},
	},
	positionalArgs: ["name"],
	async handler(args, { config }) {
		// Get accountId early — needed for listing R2 buckets and zones
		const accountId = await requireAuth(config);

		// Check for AI Search API tokens before proceeding
		const existingTokens = await listTokens(config, accountId);
		if (existingTokens.length === 0) {
			if (isNonInteractiveOrCI()) {
				throw new UserError(
					`No AI Search API token found. Create one at:\n` +
						`  https://dash.cloudflare.com/${accountId}/ai/ai-search/tokens\n` +
						`Then re-run this command.`,
					{ telemetryMessage: "ai search create missing api token" }
				);
			}
			logger.log(
				`No AI Search API token found. Create one at:\n` +
					`  https://dash.cloudflare.com/${accountId}/ai/ai-search/tokens`
			);
			let hasToken = false;
			while (!hasToken) {
				const ready = await confirm("Have you created a token?");
				if (!ready) {
					throw new UserError("AI Search instance creation cancelled.", {
						telemetryMessage: "ai search create cancelled",
					});
				}
				const tokens = await listTokens(config, accountId);
				if (tokens.length > 0) {
					hasToken = true;
				} else {
					logger.log(
						"No token found yet. Please create one before continuing."
					);
				}
			}
		}

		// Interactive wizard: prompt for missing required fields
		const instanceName = args.name;

		// 0. Namespace — either explicitly passed, picked interactively, or "default"
		let instanceNamespace = args.namespace;
		if (instanceNamespace === undefined) {
			if (isNonInteractiveOrCI() || args.json) {
				instanceNamespace = DEFAULT_NAMESPACE;
			} else {
				const namespaces = await fetchPagedListResult<AiSearchNamespace>(
					config,
					`/accounts/${accountId}/ai-search/namespaces`
				);
				// The list endpoint does not return the "default" namespace, so
				// surface it explicitly so users can target it from the picker.
				const hasDefault = namespaces.some(
					(ns) => ns.name === DEFAULT_NAMESPACE
				);
				const namespaceChoices = [
					...(hasDefault
						? []
						: [{ title: DEFAULT_NAMESPACE, value: DEFAULT_NAMESPACE }]),
					...namespaces.map((ns) => ({
						title: ns.name,
						description: ns.description,
						value: ns.name,
					})),
					{
						title: "Create new namespace",
						description: "Provision a brand-new namespace for this instance",
						value: CREATE_NEW_NAMESPACE,
					},
				];
				// Start with "default" highlighted if present in the list.
				const defaultIndex = namespaceChoices.findIndex(
					(choice) => choice.value === DEFAULT_NAMESPACE
				);
				const selectedNamespace = await select("Select a namespace:", {
					choices: namespaceChoices,
					defaultOption: defaultIndex >= 0 ? defaultIndex : 0,
				});

				if (selectedNamespace === CREATE_NEW_NAMESPACE) {
					const newNamespaceName = await prompt(
						"Enter a name for the new namespace:",
						{
							validate: (value: string) =>
								value.length > 0 || "Namespace name is required.",
						}
					);
					logger.log(`Creating namespace "${newNamespaceName}"...`);
					await createNamespace(config, accountId, {
						name: newNamespaceName,
					});
					logger.log(`Successfully created namespace "${newNamespaceName}".`);
					instanceNamespace = newNamespaceName;
				} else {
					instanceNamespace = selectedNamespace;
				}
			}
		}

		// 1. Source type
		let instanceType = args.type;
		if (!instanceType) {
			if (isNonInteractiveOrCI()) {
				throw new UserError(
					"Missing required flag in non-interactive mode: --type\n" +
						"  Pass --type builtin, --type r2, or --type web-crawler.",
					{ telemetryMessage: "ai search create missing type" }
				);
			}
			instanceType = await select("Select the source type:", {
				choices: [
					{
						title: "Builtin",
						description:
							"Cloudflare-managed storage (no external bucket required)",
						value: "builtin" as const,
					},
					{
						title: "R2",
						description: "Index files from an R2 bucket",
						value: "r2" as const,
					},
					{
						title: "Web",
						description: "Index content from a website",
						value: "web-crawler" as const,
					},
				],
				defaultOption: 0,
			});
		}

		// Builtin storage is fully managed by Cloudflare — it does not accept
		// a source identifier or any source_params.
		if (instanceType === "builtin") {
			const unsupportedFlags: string[] = [];
			if (args.source !== undefined) {
				unsupportedFlags.push("--source");
			}
			if (args.prefix !== undefined) {
				unsupportedFlags.push("--prefix");
			}
			if (args.includeItems !== undefined) {
				unsupportedFlags.push("--include-items");
			}
			if (args.excludeItems !== undefined) {
				unsupportedFlags.push("--exclude-items");
			}
			if (unsupportedFlags.length > 0) {
				throw new UserError(
					`The following flags are not supported with --type builtin: ${unsupportedFlags.join(", ")}`,
					{
						telemetryMessage: false,
					}
				);
			}
		}

		// --source-jurisdiction only applies to R2 source buckets.
		if (instanceType !== "r2" && args.sourceJurisdiction !== undefined) {
			throw new UserError(
				`--source-jurisdiction is only supported with --type r2 (got --type ${instanceType}).`,
				{
					telemetryMessage:
						"ai search create source-jurisdiction unsupported type",
				}
			);
		}

		// --parse-type only applies to web-crawler sources. The API stores it for
		// other types but never reads it, so reject rather than silently no-op.
		if (instanceType !== "web-crawler" && args.parseType !== undefined) {
			throw new UserError(
				`--parse-type is only supported with --type web-crawler (got --type ${instanceType}).`,
				{
					telemetryMessage: "ai search create parse-type unsupported type",
				}
			);
		}

		// 2. Parse type — how a web-crawler source discovers URLs. Resolved before
		// source selection so that it is honored even when --source is supplied.
		let webParseType: AiSearchParseType | undefined;
		if (instanceType === "web-crawler") {
			if (args.parseType !== undefined) {
				webParseType = args.parseType;
			} else if (!isNonInteractiveOrCI() && !args.json) {
				webParseType = await select("Select the web source type:", {
					choices: [
						{
							title: "Sitemap",
							description: "Crawl and index pages from a sitemap",
							value: "sitemap" as const,
						},
						{
							title: "Discover",
							description: "Follow links recursively to discover pages",
							value: "discover" as const,
						},
					],
					defaultOption: 0,
				});
			}
			// Non-interactive without the flag: omit it and let the API default to
			// "sitemap", preserving behaviour for existing scripted invocations.
		}

		// 3. Source selection — depends on the type
		let instanceSource = args.source;
		// R2 jurisdiction of the source bucket. May be supplied via flag or
		// entered interactively; passed through to the API as-is (server-side
		// validated) so future jurisdictions work without a Wrangler upgrade.
		let sourceJurisdiction = args.sourceJurisdiction;

		if (instanceType === "r2" && !instanceSource) {
			if (isNonInteractiveOrCI()) {
				throw new UserError(
					"Missing required flag in non-interactive mode: --source\n" +
						"  Pass --source <r2-bucket-name>.",
					{ telemetryMessage: "ai search create missing r2 source" }
				);
			}
			// 3.0 R2 jurisdiction: ask where the source bucket lives so we list
			// (and optionally create) buckets in the matching jurisdiction.
			if (sourceJurisdiction === undefined) {
				sourceJurisdiction = await prompt(
					"R2 jurisdiction (optional, e.g. eu, fedramp; leave blank for none):"
				);
			}
			const effectiveJurisdiction = sourceJurisdiction?.trim() || undefined;
			// 3.1 R2: list buckets and let user pick, with "Create new" option
			const buckets = await listR2Buckets(
				config,
				accountId,
				effectiveJurisdiction
			);
			const bucketChoices = [
				...buckets.map((b) => ({
					title: b.name,
					value: b.name,
				})),
				{
					title: "Create new bucket",
					description: "Create a new R2 bucket for this instance",
					value: CREATE_NEW_BUCKET,
				},
			];

			const selectedBucket = await select("Select an R2 bucket:", {
				choices: bucketChoices,
				defaultOption: 0,
			});

			if (selectedBucket === CREATE_NEW_BUCKET) {
				const newBucketName = await prompt(
					"Enter a name for the new R2 bucket:",
					{
						validate: (value: string) =>
							value.length > 0 || "Bucket name is required.",
					}
				);
				logger.log(`Creating R2 bucket "${newBucketName}"...`);
				await createR2Bucket(
					config,
					accountId,
					newBucketName,
					undefined,
					effectiveJurisdiction
				);
				logger.log(`Successfully created R2 bucket "${newBucketName}".`);
				instanceSource = newBucketName;
			} else {
				instanceSource = selectedBucket;
			}
		} else if (instanceType === "web-crawler" && !instanceSource) {
			if (isNonInteractiveOrCI()) {
				throw new UserError(
					"Missing required flag in non-interactive mode: --source\n" +
						"  Pass --source <url> (e.g. --source https://example.com).",
					{ telemetryMessage: "ai search create missing web crawler source" }
				);
			}
			// 3.2 Web: list the account's zones so the user can pick one as the source
			const zones = await fetchPagedListResult<{
				id: string;
				name: string;
			}>(
				config,
				"/zones",
				{},
				new URLSearchParams({ "account.id": accountId })
			);

			if (zones.length === 0) {
				// Fallback to manual URL entry if no zones found
				instanceSource = await prompt("Enter the website URL to index:", {
					validate: (value: string) => {
						if (value.length === 0) {
							return "Source is required.";
						}
						try {
							new URL(value);
							return true;
						} catch {
							return "Please enter a valid URL (e.g. https://example.com).";
						}
					},
				});
			} else {
				const selectedZone = await select("Select a zone:", {
					choices: zones.map((z) => ({
						title: z.name,
						description: z.id,
						value: z.name,
					})),
					defaultOption: 0,
				});
				instanceSource = `https://${selectedZone}`;
			}
		}
		// 4. Custom metadata (optional). Honors --custom-metadata or
		// --custom-metadata-schema; otherwise prompts interactively when
		// running attached to a TTY.
		if (
			args.customMetadata &&
			args.customMetadata.length > 0 &&
			args.customMetadataSchema
		) {
			throw new UserError(
				"--custom-metadata and --custom-metadata-schema are mutually exclusive. " +
					"Pick one.",
				{
					telemetryMessage: false,
				}
			);
		}
		let customMetadata: AiSearchCustomMetadata[] = [];
		if (args.customMetadata && args.customMetadata.length > 0) {
			customMetadata = parseCustomMetadataFlag(args.customMetadata);
		} else if (args.customMetadataSchema) {
			customMetadata = parseCustomMetadataSchemaFile(args.customMetadataSchema);
		} else if (!isNonInteractiveOrCI() && !args.json) {
			const configure = await confirm(
				"Configure custom metadata fields? (optional)",
				{ defaultValue: false }
			);
			if (configure) {
				let addAnother = true;
				while (addAnother) {
					const fieldName = await prompt("Field name:", {
						validate: (value: string) =>
							validateCustomMetadataFieldName(value.trim(), customMetadata),
					});
					const dataType = await select("Data type:", {
						choices: CUSTOM_METADATA_DATA_TYPES.map((t) => ({
							title: t,
							value: t,
						})),
						defaultOption: 0,
					});
					customMetadata.push({
						field_name: fieldName.trim(),
						data_type: dataType,
					});
					if (customMetadata.length >= CUSTOM_METADATA_MAX_ENTRIES) {
						logger.log(
							`Reached the maximum of ${CUSTOM_METADATA_MAX_ENTRIES} custom metadata fields.`
						);
						addAnother = false;
					} else {
						addAnother = await confirm("Add another field?", {
							defaultValue: false,
						});
					}
				}
			}
		}

		// For builtin storage, omit `type` from the request payload — the API
		// treats an absent `type` as builtin.
		const body: Record<string, unknown> = {
			id: instanceName,
		};
		if (instanceType !== "builtin") {
			body.type = instanceType;
		}
		if (instanceSource !== undefined) {
			body.source = instanceSource;
		}

		if (args.embeddingModel !== undefined) {
			body.embedding_model = args.embeddingModel;
		}
		if (args.generationModel !== undefined) {
			body.ai_search_model = args.generationModel;
		}
		if (args.chunkSize !== undefined) {
			body.chunk_size = args.chunkSize;
		}
		if (args.chunkOverlap !== undefined) {
			body.chunk_overlap = args.chunkOverlap;
		}
		if (args.maxNumResults !== undefined) {
			body.max_num_results = args.maxNumResults;
		}
		if (args.reranking !== undefined) {
			body.reranking = args.reranking;
		}
		if (args.rerankingModel !== undefined) {
			body.reranking_model = args.rerankingModel;
		}
		if (args.hybridSearch !== undefined) {
			body.hybrid_search_enabled = args.hybridSearch;
		}
		if (args.cache !== undefined) {
			body.cache = args.cache;
		}
		if (args.scoreThreshold !== undefined) {
			body.score_threshold = args.scoreThreshold;
		}
		if (customMetadata.length > 0) {
			body.custom_metadata = customMetadata;
		}

		const sourceParams: Record<string, unknown> = {};
		if (args.prefix) {
			sourceParams.prefix = args.prefix;
		}
		if (args.includeItems) {
			sourceParams.include_items = args.includeItems;
		}
		if (args.excludeItems) {
			sourceParams.exclude_items = args.excludeItems;
		}
		const sourceJurisdictionValue = sourceJurisdiction?.trim() || undefined;
		if (instanceType === "r2" && sourceJurisdictionValue) {
			sourceParams.r2_jurisdiction = sourceJurisdictionValue;
		}
		if (webParseType) {
			sourceParams.web_crawler = {
				parse_type: webParseType,
			};
		}
		if (Object.keys(sourceParams).length > 0) {
			body.source_params = sourceParams;
		}

		if (!args.json) {
			logger.log(
				`Creating AI Search instance "${instanceName}" in namespace "${instanceNamespace}"...`
			);
		}
		const instance = await createInstance(
			config,
			accountId,
			instanceNamespace,
			body
		);

		if (args.json) {
			logger.log(JSON.stringify(instance, null, 2));
		} else {
			const jurisdiction =
				instance.source_params?.r2_jurisdiction ?? sourceJurisdictionValue;
			const sourceDisplay =
				instance.source != null
					? jurisdiction
						? `${instance.source} (${jurisdiction})`
						: instance.source
					: "-";
			let summary =
				`Successfully created AI Search instance "${instance.id}"\n` +
				`  Name:       ${instance.id}\n` +
				`  Namespace:  ${instance.namespace ?? instanceNamespace}\n` +
				`  Type:       ${instance.type ?? "builtin"}\n` +
				`  Source:     ${sourceDisplay}\n` +
				`  Model:      ${instance.ai_search_model ?? "default"}\n` +
				`  Embedding:  ${instance.embedding_model ?? "default"}`;
			if (instance.custom_metadata && instance.custom_metadata.length > 0) {
				const fields = instance.custom_metadata
					.map((m) => `${m.field_name}:${m.data_type}`)
					.join(", ");
				summary += `\n  Metadata:   ${fields}`;
			}
			logger.log(summary);
		}
	},
});
