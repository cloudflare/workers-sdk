import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { isValidWorkflowName } from "@cloudflare/workflows-shared/src/lib/validators";
import { dedent } from "ts-dedent";
import {
	getCloudflareApiEnvironmentFromEnv,
	getCloudflareComplianceRegion,
	getCloudflareContainerRegistries,
	getCloudflareContainerRegistry,
	getContainerImageRegistryConfigs,
	getCloudflareEnv,
	splitContainerImageRegistry,
} from "../environment-variables/misc-variables";
import { UserError } from "../errors";
import { isDirectory } from "../fs-helpers";
import { isRedirectedRawConfig } from "./config-helpers";
import { getContainerNameToClassNameMap } from "./containers";
import { Diagnostics } from "./diagnostics";
import {
	getDurableObjectExports,
	isLiveDurableObjectExport,
} from "./durable-object-exports";
import {
	ARTIFACTS_EVENT_TYPES,
	DURABLE_OBJECT_CONTAINER_IMAGE_JURISDICTIONS,
	FEDERATED_CREDENTIAL_FIELDS,
	WORKFLOW_JURISDICTIONS,
} from "./environment";
import { partitionExports } from "./exports";
import {
	all,
	appendEnvName,
	deprecated,
	experimental,
	getBindingNames,
	hasProperty,
	inheritable,
	isBoolean,
	isMutuallyExclusiveWith,
	isOneOf,
	isOptionalProperty,
	isRequiredProperty,
	isString,
	isStringArray,
	isValidDateTimeStringFormat,
	isValidName,
	notInheritable,
	validateAdditionalProperties,
	validateAtLeastOnePropertyRequired,
	validateOptionalProperty,
	validateOptionalTypedArray,
	validateRequiredProperty,
	validateTypedArray,
	validateUniqueNameProperty,
} from "./validation-helpers";
import { configFileName, formatConfigSnippet } from ".";
import type { ComplianceConfig } from "../compliance";
import type { Binding } from "../types";
import type { Config, DevConfig, RawConfig, RawDevConfig } from "./config";
import type {
	Access,
	Assets,
	CacheOptions,
	ContainerApp,
	CustomDomainRoute,
	ContainerObservability,
	DispatchNamespaceOutbound,
	DurableObjectExport,
	Environment,
	FederatedCredentialProvider,
	Observability,
	RawEnvironment,
	Rule,
	StreamingTailConsumer,
	TailConsumer,
} from "./environment";
import type { TypeofType, ValidatorFn } from "./validation-helpers";

/**
 * R2 bucket names must:
 * - contain lower case letters, numbers, and `-`
 * - start and end with with a lower case letter or number
 * - be between 6 and 63 characters long
 *
 * See https://developers.cloudflare.com/r2/buckets/create-buckets/#bucket-level-operations
 */
export function isValidR2BucketName(name: string | undefined): name is string {
	return (
		typeof name === "string" && /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name)
	);
}

export const bucketFormatMessage = `Bucket names must begin and end with an alphanumeric character, only contain lowercase letters, numbers, and hyphens, and be between 3 and 63 characters long.`;

/**
 * Config field names for bindings (e.g., "kv_namespaces", "d1_databases").
 * These are the keys used in Wrangler's config file
 */
export type ConfigBindingFieldName =
	| "data_blobs"
	| "durable_objects"
	| "kv_namespaces"
	| "send_email"
	| "queues"
	| "d1_databases"
	| "vectorize"
	| "ai_search_namespaces"
	| "ai_search"
	| "agent_memory"
	| "hyperdrive"
	| "r2_buckets"
	| "logfwdr"
	| "services"
	| "analytics_engine_datasets"
	| "text_blobs"
	| "browser"
	| "analytics"
	| "ai"
	| "images"
	| "stream"
	| "media"
	| "otlp"
	| "version_metadata"
	| "unsafe"
	| "vars"
	| "json_vars"
	| "wasm_modules"
	| "dispatch_namespaces"
	| "mtls_certificates"
	| "workflows"
	| "pipelines"
	| "k2"
	| "secrets_store_secrets"
	| "artifacts"
	| "ratelimits"
	| "assets"
	| "unsafe_hello_world"
	| "flagship"
	| "realtimekit"
	| "worker_loaders"
	| "vpc_services"
	| "vpc_networks"
	| "oidc_tokens"
	| "federated_credentials";

export const friendlyBindingNames: Record<ConfigBindingFieldName, string> = {
	data_blobs: "Data Blob",
	durable_objects: "Durable Object",
	kv_namespaces: "KV Namespace",
	send_email: "Send Email",
	queues: "Queue",
	d1_databases: "D1 Database",
	vectorize: "Vectorize Index",
	ai_search_namespaces: "AI Search Namespace",
	ai_search: "AI Search Instance",
	agent_memory: "Agent Memory",
	hyperdrive: "Hyperdrive Config",
	r2_buckets: "R2 Bucket",
	logfwdr: "logfwdr",
	services: "Worker",
	analytics_engine_datasets: "Analytics Engine Dataset",
	text_blobs: "Text Blob",
	browser: "Browser Run",
	analytics: "Analytics SQL",
	ai: "AI",
	images: "Images",
	stream: "Stream",
	media: "Media",
	otlp: "OTLP",
	version_metadata: "Worker Version Metadata",
	unsafe: "Unsafe Metadata",
	vars: "Environment Variable",
	json_vars: "JSON Environment Variable",
	wasm_modules: "Wasm Module",
	dispatch_namespaces: "Dispatch Namespace",
	mtls_certificates: "mTLS Certificate",
	workflows: "Workflow",
	pipelines: "Pipeline",
	k2: "K2 Stream",
	secrets_store_secrets: "Secrets Store Secret",
	artifacts: "Artifacts",
	ratelimits: "Rate Limit",
	assets: "Assets",
	unsafe_hello_world: "Hello World",
	flagship: "Flagship",
	realtimekit: "RealtimeKit",
	worker_loaders: "Worker Loader",
	vpc_services: "VPC Service",
	vpc_networks: "VPC Network",
	oidc_tokens: "OIDC Token",
	federated_credentials: "Federated Credential",
} as const;

/**
 * Friendly names for binding types (keyed by Binding["type"] discriminator).
 * These are mostly (but not always) non-plural versions of friendlyBindingNames
 */
const bindingTypeFriendlyNames: Record<Binding["type"], string> = {
	plain_text: "Environment Variable",
	secret_text: "Secret",
	json: "Environment Variable",
	kv_namespace: "KV Namespace",
	send_email: "Send Email",
	wasm_module: "Wasm Module",
	text_blob: "Text Blob",
	browser: "Browser Run",
	analytics: "Analytics SQL",
	ai: "AI",
	images: "Images",
	stream: "Stream",
	version_metadata: "Worker Version Metadata",
	data_blob: "Data Blob",
	durable_object_namespace: "Durable Object",
	workflow: "Workflow",
	queue: "Queue",
	r2_bucket: "R2 Bucket",
	d1: "D1 Database",
	vectorize: "Vectorize Index",
	ai_search_namespace: "AI Search Namespace",
	ai_search: "AI Search Instance",
	agent_memory: "Agent Memory",
	hyperdrive: "Hyperdrive Config",
	service: "Worker",
	fetcher: "Service Binding",
	analytics_engine: "Analytics Engine Dataset",
	dispatch_namespace: "Dispatch Namespace",
	mtls_certificate: "mTLS Certificate",
	pipeline: "Pipeline",
	k2: "K2 Stream",
	secrets_store_secret: "Secrets Store Secret",
	artifacts: "Artifacts",
	logfwdr: "logfwdr",
	unsafe_hello_world: "Hello World",
	flagship: "Flagship",
	realtimekit: "RealtimeKit",
	ratelimit: "Rate Limit",
	worker_loader: "Worker Loader",
	vpc_service: "VPC Service",
	vpc_network: "VPC Network",
	oidc_token: "OIDC Token",
	federated_credential: "Federated Credential",
	media: "Media",
	otlp: "OTLP",
	assets: "Assets",
	inherit: "Inherited",
} as const;

/**
 * Get a friendly name for a binding type, handling unsafe bindings
 */
export function getBindingTypeFriendlyName(
	bindingType: Binding["type"]
): string {
	if (bindingType in bindingTypeFriendlyNames) {
		return bindingTypeFriendlyNames[bindingType];
	}

	if (bindingType.startsWith("unsafe_")) {
		return "Unsafe Metadata";
	}

	return bindingType;
}

export type NormalizeAndValidateConfigArgs = {
	name?: string;
	env?: string;
	// This is not relevant in dev. It's only purpose is loosening Worker name validation when deploying to a dispatch namespace
	"dispatch-namespace"?: string;
	remote?: boolean;
	localProtocol?: string;
	upstreamProtocol?: string;
	script?: string;
	enableContainers?: boolean;
	generateTypes?: boolean;
};

const ENGLISH = new Intl.ListFormat("en-US");

const ALLOWED_INSTANCE_TYPES = [
	"lite",
	"basic",
	"standard-1",
	"standard-2",
	"standard-3",
	"standard-4",
	"dev", // legacy
	"standard", // legacy
];

export function isPagesConfig(rawConfig: RawConfig): boolean {
	return rawConfig.pages_build_output_dir !== undefined;
}

/**
 * Validate the given `rawConfig` object that was loaded from `configPath`.
 *
 * The configuration is normalized, which includes using default values for missing field,
 * and copying over inheritable fields into named environments.
 *
 * Any errors or warnings from the validation are available in the returned `diagnostics` object.
 *
 * @param rawConfig The config loaded from `configPath`
 * @param configPath The path to the config file
 * @param userConfigPath
 * @param args
 * @param preserveOriginalMain
 * @returns The normalized `config` and `diagnostics` message
 */
export function normalizeAndValidateConfig(
	rawConfig: RawConfig,
	configPath: string | undefined,
	userConfigPath: string | undefined,
	args: NormalizeAndValidateConfigArgs,
	preserveOriginalMain = false
): {
	config: Config;
	diagnostics: Diagnostics;
} {
	const diagnostics = new Diagnostics(
		`Processing ${
			configPath ? path.relative(process.cwd(), configPath) : "wrangler"
		} configuration:`
	);

	const isRedirectedConfig = isRedirectedRawConfig(
		rawConfig,
		configPath,
		userConfigPath
	);

	if ("legacy_env" in rawConfig) {
		// Older versions of tools such as the Vite plugin can generate redirected
		// configurations that still include the removed `legacy_env` field.
		// `legacy_env = true` was the historical default (so removing it does not
		// change how the Worker is deployed), we silently strip it here rather than
		// erroring. For user-authored configurations we still surface the error so
		// that they know to remove the field.
		if (!isRedirectedConfig) {
			diagnostics.errors.push(
				dedent`
					The "legacy_env" field is no longer supported, so please remove it from your configuration file.
					Service environments have been removed, and each environment is now deployed as its own Worker named "<name>-<environment>". This matches the behaviour of "legacy_env = true", which was the default, so removing the field will not change how your Worker is deployed.
					Refer to https://developers.cloudflare.com/workers/wrangler/environments/ for more information.
				`
			);
		}
		// Remove the field so it is not also reported as an unexpected top-level field.
		delete (rawConfig as Record<string, unknown>).legacy_env;
	}

	deprecated(
		diagnostics,
		rawConfig,
		// @ts-expect-error Removed from the config type
		"type",
		`The "type" field was removed in Wrangler v4 and is no longer needed, so please remove it. Wrangler bundles JavaScript, TypeScript, JSX, and modules out of the box. For a custom build step, use \`build.command\` instead.`,
		true,
		"Removed",
		"warning"
	);

	validateOptionalProperty(
		diagnostics,
		"",
		"send_metrics",
		rawConfig.send_metrics,
		"boolean"
	);

	if (
		validateOptionalProperty(
			diagnostics,
			"",
			"dependencies_instrumentation",
			rawConfig.dependencies_instrumentation,
			"object"
		)
	) {
		if (typeof rawConfig.dependencies_instrumentation === "object") {
			validateOptionalProperty(
				diagnostics,
				"dependencies_instrumentation",
				"enabled",
				rawConfig.dependencies_instrumentation.enabled,
				"boolean"
			);

			validateOptionalTypedArray(
				diagnostics,
				"dependencies_instrumentation.exclude_packages",
				rawConfig.dependencies_instrumentation.exclude_packages,
				"string"
			);

			validateAdditionalProperties(
				diagnostics,
				"dependencies_instrumentation",
				Object.keys(
					rawConfig.dependencies_instrumentation as Record<string, unknown>
				),
				["enabled", "exclude_packages"]
			);
		}
	}

	validateOptionalProperty(
		diagnostics,
		"",
		"keep_vars",
		rawConfig.keep_vars,
		"boolean"
	);

	validateOptionalTypedArray(
		diagnostics,
		"addresses",
		rawConfig.addresses,
		"string"
	);

	validateOptionalProperty(
		diagnostics,
		"",
		"pages_build_output_dir",
		rawConfig.pages_build_output_dir,
		"string"
	);

	// Support explicit JSON schema setting
	validateOptionalProperty(
		diagnostics,
		"",
		"$schema",
		rawConfig.$schema,
		"string"
	);

	const isDispatchNamespace =
		typeof args["dispatch-namespace"] === "string" &&
		args["dispatch-namespace"].trim() !== "";

	const topLevelEnv = normalizeAndValidateEnvironment(
		diagnostics,
		configPath,
		rawConfig,
		isDispatchNamespace,
		preserveOriginalMain
	);

	const definedEnvironments = Object.keys(rawConfig.env ?? {});

	if (isRedirectedConfig && definedEnvironments.length > 0) {
		diagnostics.errors.push(
			dedent`
				Redirected configurations cannot include environments but the following have been found:\n${definedEnvironments
					.map((env) => `	- ${env}`)
					.join("\n")}


				Such configurations are generated by tools, meaning that one of the tools
				your application is using is generating the incorrect configuration.
				Report this issue to the tool's author so that this can be fixed there.
				`
		);
	}

	// The environment can come from the CLI args (i.e. `--env`) or from the `CLOUDFLARE_ENV` environment variable.
	const envName = args.env ?? getCloudflareEnv();
	assert(envName === undefined || typeof envName === "string");

	let activeEnv = topLevelEnv;

	if (envName) {
		if (isRedirectedConfig) {
			// Check that if we are loading a redirected config, any specified environment must match the target environment
			// from the original user config.
			// Note: we don't error for pages commands where the environment is always set (to either "preview" or "production")
			if (
				!isPagesConfig(rawConfig) &&
				rawConfig.targetEnvironment &&
				rawConfig.targetEnvironment !== envName
			) {
				const via =
					args.env !== undefined
						? "via the `--env/-e` CLI argument"
						: "via the CLOUDFLARE_ENV environment variable";
				// We are throwing here rather than just adding to the diagnostics because this is a hard error
				// and we'd like to collect Sentry data on when and how often this is happening.
				throw new Error(dedent`
					You have specified the environment "${envName}" ${via}.
					This does not match the target environment "${rawConfig.targetEnvironment}" that was used when building the application.
					Perhaps you need to re-run the custom build of the project with "${envName}" as the selected environment?
				`);
			}
		} else {
			const envDiagnostics = new Diagnostics(
				`"env.${envName}" environment configuration`
			);
			const rawEnv = rawConfig.env?.[envName];

			/**
			 * If an environment name was specified, and we found corresponding configuration
			 * for it in the config file, we will use that corresponding environment. If the
			 * environment name was specified, but no configuration for it was found, we will:
			 *
			 * - default to the top-level environment for Pages. For Pages, Wrangler does not
			 * require both of supported named environments ("preview" or "production") to be
			 * explicitly defined in the config file. If either`[env.production]` or
			 * `[env.preview]` is left unspecified, we will use the top-level environment when
			 * targeting that named Pages environment.
			 *
			 * - create a fake active environment with the specified `envName` for Workers.
			 * This is done to cover any legacy environment cases, where the `envName` is used.
			 */
			if (rawEnv !== undefined) {
				activeEnv = normalizeAndValidateEnvironment(
					envDiagnostics,
					configPath,
					rawEnv,
					isDispatchNamespace,
					preserveOriginalMain,
					envName,
					topLevelEnv,
					rawConfig
				);
				diagnostics.addChild(envDiagnostics);
			} else if (!isPagesConfig(rawConfig)) {
				activeEnv = normalizeAndValidateEnvironment(
					envDiagnostics,
					configPath,
					topLevelEnv, // in this case reuse the topLevelEnv to ensure that nonInherited fields are not removed
					isDispatchNamespace,
					preserveOriginalMain,
					envName,
					topLevelEnv,
					rawConfig
				);
				const envNames = rawConfig.env
					? `The available configured environment names are: ${JSON.stringify(
							Object.keys(rawConfig.env)
						)}\n`
					: "";
				const message =
					`No environment found in configuration with name "${envName}".\n` +
					`Before using \`--env=${envName}\` there should be an equivalent environment section in the configuration.\n` +
					`${envNames}\n` +
					`Consider adding an environment configuration section to the ${configFileName(configPath)} file:\n` +
					"```\n[env." +
					envName +
					"]\n```\n";

				if (envNames.length > 0) {
					diagnostics.errors.push(message);
				} else {
					// Only warn (rather than error) if there are not actually any environments configured in the Wrangler configuration file.
					diagnostics.warnings.push(message);
				}
			}
		}
	}

	// Process the top-level default environment configuration.
	const config: Config = {
		configPath,
		userConfigPath,
		topLevelName: isRedirectedConfig ? rawConfig.topLevelName : rawConfig.name,
		definedEnvironments: isRedirectedConfig
			? rawConfig.definedEnvironments
			: definedEnvironments,
		targetEnvironment: isRedirectedConfig
			? rawConfig.targetEnvironment
			: envName,
		pages_build_output_dir: normalizeAndValidatePagesBuildOutputDir(
			configPath,
			rawConfig.pages_build_output_dir
		),
		send_metrics: rawConfig.send_metrics,
		dependencies_instrumentation: rawConfig.dependencies_instrumentation,
		keep_vars: rawConfig.keep_vars,
		addresses: rawConfig.addresses,
		...activeEnv,
		dev: normalizeAndValidateDev(diagnostics, rawConfig.dev ?? {}, args),
		site: normalizeAndValidateSite(
			diagnostics,
			configPath,
			rawConfig,
			activeEnv.main
		),
		alias: normalizeAndValidateAliases(diagnostics, configPath, rawConfig),
		wasm_modules: normalizeAndValidateModulePaths(
			diagnostics,
			configPath,
			"wasm_modules",
			rawConfig.wasm_modules
		),
		text_blobs: normalizeAndValidateModulePaths(
			diagnostics,
			configPath,
			"text_blobs",
			rawConfig.text_blobs
		),
		data_blobs: normalizeAndValidateModulePaths(
			diagnostics,
			configPath,
			"data_blobs",
			rawConfig.data_blobs
		),
	};

	validateBindingsHaveUniqueNames(diagnostics, config);

	validateAdditionalProperties(
		diagnostics,
		"top-level",
		Object.keys(rawConfig),
		[...Object.keys(config), "env", "$schema"]
	);

	applyPythonConfig(config, args);

	return { config, diagnostics };
}

/**
 * Modifies the provided config to support python workers, if the entrypoint is a .py file
 */
function applyPythonConfig(
	config: Config,
	args: NormalizeAndValidateConfigArgs
) {
	const mainModule = args.script ?? config.main;
	if (typeof mainModule === "string" && mainModule.endsWith(".py")) {
		// Workers with a python entrypoint should have bundling turned off, since all of Wrangler's bundling is JS/TS specific
		config.no_bundle = true;

		// Workers with a python entrypoint need module rules for "*.py". Add one automatically as a DX nicety
		if (!config.rules.some((rule) => rule.type === "PythonModule")) {
			config.rules.push({ type: "PythonModule", globs: ["**/*.py"] });
		}
		if (!config.compatibility_flags.includes("python_workers")) {
			throw new UserError(
				"The `python_workers` compatibility flag is required to use Python.",
				{ telemetryMessage: false }
			);
		}
	}
}

/**
 * Validate the `build` configuration and return the normalized values.
 */
function normalizeAndValidateBuild(
	diagnostics: Diagnostics,
	rawEnv: RawEnvironment,
	rawBuild: Config["build"],
	configPath: string | undefined
): Config["build"] {
	const { command, cwd, watch_dir = "./src", ...rest } = rawBuild;
	validateAdditionalProperties(diagnostics, "build", Object.keys(rest), []);

	validateOptionalProperty(diagnostics, "build", "command", command, "string");
	validateOptionalProperty(diagnostics, "build", "cwd", cwd, "string");
	if (Array.isArray(watch_dir)) {
		validateTypedArray(diagnostics, "build.watch_dir", watch_dir, "string");
	} else {
		validateOptionalProperty(
			diagnostics,
			"build",
			"watch_dir",
			watch_dir,
			"string"
		);
	}

	return {
		command,
		watch_dir:
			// - `watch_dir` only matters when `command` is defined, so we apply
			// a default only when `command` is defined
			// - `configPath` will always be defined since `build` can only
			// be configured in the Wrangler configuration file, but who knows, that may
			// change in the future, so we do a check anyway
			command && configPath
				? Array.isArray(watch_dir)
					? watch_dir.map((dir) =>
							path.relative(
								process.cwd(),
								path.join(path.dirname(configPath), `${dir}`)
							)
						)
					: path.relative(
							process.cwd(),
							path.join(path.dirname(configPath), `${watch_dir}`)
						)
				: watch_dir,
		cwd,
	};
}

/**
 * Validate the `main` field and return the normalized values.
 */
function normalizeAndValidateMainField(
	configPath: string | undefined,
	rawMain: string | undefined
): string | undefined {
	const configDir = path.dirname(configPath ?? "wrangler.toml");
	if (rawMain !== undefined) {
		if (typeof rawMain === "string") {
			const directory = path.resolve(configDir);
			return path.resolve(directory, rawMain);
		} else {
			return rawMain;
		}
	} else {
		return;
	}
}

/**
 * Validate the `base_dir` field and return the normalized values.
 */
function normalizeAndValidateBaseDirField(
	configPath: string | undefined,
	rawDir: string | undefined
): string | undefined {
	const configDir = path.dirname(configPath ?? "wrangler.toml");
	if (rawDir !== undefined) {
		if (typeof rawDir === "string") {
			const directory = path.resolve(configDir);
			return path.resolve(directory, rawDir);
		} else {
			return rawDir;
		}
	} else {
		return;
	}
}

/**
 * Validate the `pages_build_output_dir` field and return the normalized values.
 */
function normalizeAndValidatePagesBuildOutputDir(
	configPath: string | undefined,
	rawPagesDir: string | undefined
): string | undefined {
	const configDir = path.dirname(configPath ?? "wrangler.toml");
	if (rawPagesDir !== undefined) {
		if (typeof rawPagesDir === "string") {
			const directory = path.resolve(configDir);
			return path.resolve(directory, rawPagesDir);
		} else {
			return rawPagesDir;
		}
	} else {
		return;
	}
}

/**
 * Validate the `dev` configuration and return the normalized values.
 */
function normalizeAndValidateDev(
	diagnostics: Diagnostics,
	rawDev: RawDevConfig,
	args: NormalizeAndValidateConfigArgs
): DevConfig {
	assert(typeof args === "object" && args !== null && !Array.isArray(args));
	const {
		localProtocol: localProtocolArg,
		upstreamProtocol: upstreamProtocolArg,
		remote: remoteArg,
		enableContainers: enableContainersArg,
		generateTypes: generateTypesArg,
	} = args;
	assert(
		localProtocolArg === undefined ||
			localProtocolArg === "http" ||
			localProtocolArg === "https"
	);
	assert(
		upstreamProtocolArg === undefined ||
			upstreamProtocolArg === "http" ||
			upstreamProtocolArg === "https"
	);
	assert(remoteArg === undefined || typeof remoteArg === "boolean");
	assert(
		enableContainersArg === undefined ||
			typeof enableContainersArg === "boolean"
	);
	assert(
		generateTypesArg === undefined || typeof generateTypesArg === "boolean"
	);
	const {
		// On Windows, when specifying `localhost` as the socket hostname, `workerd`
		// will only listen on the IPv4 loopback `127.0.0.1`, not the IPv6 `::1`:
		// https://github.com/cloudflare/workerd/issues/1408
		// On Node 17+, `fetch()` will only try to fetch the IPv6 address.
		// For now, on Windows, we default to listening on IPv4 only and using
		// `127.0.0.1` when sending control requests to `workerd` (e.g. with the
		// `ProxyController`).
		ip = process.platform === "win32" ? "127.0.0.1" : "localhost",
		port,
		inspector_port,
		inspector_ip,
		local_protocol = localProtocolArg ?? "http",
		// In remote mode upstream_protocol must be https, otherwise it defaults to local_protocol.
		upstream_protocol = (upstreamProtocolArg ?? remoteArg)
			? "https"
			: local_protocol,
		host,
		enable_containers = enableContainersArg ?? true,
		container_engine,
		generate_types = generateTypesArg ?? false,
		...rest
	} = rawDev;
	validateAdditionalProperties(diagnostics, "dev", Object.keys(rest), []);

	validateOptionalProperty(diagnostics, "dev", "ip", ip, "string");
	validateOptionalProperty(diagnostics, "dev", "port", port, "number");
	validateOptionalProperty(
		diagnostics,
		"dev",
		"inspector_port",
		inspector_port,
		"number"
	);
	validateOptionalProperty(
		diagnostics,
		"dev",
		"inspector_ip",
		inspector_ip,
		"string"
	);
	validateOptionalProperty(
		diagnostics,
		"dev",
		"local_protocol",
		local_protocol,
		"string",
		["http", "https"]
	);
	validateOptionalProperty(
		diagnostics,
		"dev",
		"upstream_protocol",
		upstream_protocol,
		"string",
		["http", "https"]
	);
	validateOptionalProperty(diagnostics, "dev", "host", host, "string");
	validateOptionalProperty(
		diagnostics,
		"dev",
		"enable_containers",
		enable_containers,
		"boolean"
	);

	validateOptionalProperty(
		diagnostics,
		"dev",
		"container_engine",
		container_engine,
		"string"
	);

	validateOptionalProperty(
		diagnostics,
		"dev",
		"generate_types",
		generate_types,
		"boolean"
	);

	return {
		ip,
		port,
		inspector_port,
		inspector_ip,
		local_protocol,
		upstream_protocol,
		host,
		enable_containers,
		container_engine,
		generate_types,
	};
}

function normalizeAndValidateAssets(
	diagnostics: Diagnostics,
	topLevelEnv: Environment | undefined,
	rawEnv: RawEnvironment
): Config["assets"] {
	return inheritable(
		diagnostics,
		topLevelEnv,
		rawEnv,
		"assets",
		validateAssetsConfig,
		undefined
	);
}

/**
 * `images` is not inherited by named environments. As `url_transformations` is easy to lose
 * when an environment declares `images` only for its binding, warn about that case too.
 */
function normalizeAndValidateImages(
	diagnostics: Diagnostics,
	topLevelEnv: Environment | undefined,
	rawConfig: RawConfig | undefined,
	rawEnv: RawEnvironment,
	envName: string
): Config["images"] {
	const images = notInheritable(
		diagnostics,
		topLevelEnv,
		rawConfig,
		rawEnv,
		envName,
		"images",
		validateImagesBinding(envName),
		undefined
	);

	if (
		images !== undefined &&
		topLevelEnv?.images?.url_transformations !== undefined &&
		images.url_transformations === undefined
	) {
		diagnostics.warnings.push(
			`"images.url_transformations" exists at the top level, but not on "env.${envName}".\n` +
				`This is not what you probably want, since "images.url_transformations" is not inherited by environments.\n` +
				`Please add "images.url_transformations" to "env.${envName}".`
		);
	}

	return images;
}

/**
 * Validate the `site` configuration and return the normalized values.
 */
function normalizeAndValidateSite(
	diagnostics: Diagnostics,
	configPath: string | undefined,
	rawConfig: RawConfig,
	mainEntryPoint: string | undefined
): Config["site"] {
	if (rawConfig?.site !== undefined) {
		const { bucket, include = [], exclude = [], ...rest } = rawConfig.site;

		validateAdditionalProperties(diagnostics, "site", Object.keys(rest), [
			"entry-point",
		]);
		validateRequiredProperty(diagnostics, "site", "bucket", bucket, "string");
		validateTypedArray(diagnostics, "sites.include", include, "string");
		validateTypedArray(diagnostics, "sites.exclude", exclude, "string");

		// eslint-disable-next-line @typescript-eslint/no-deprecated -- this code handles the deprecated site.entry-point field
		const legacySiteEntryPoint = rawConfig.site["entry-point"];

		validateOptionalProperty(
			diagnostics,
			"site",
			"entry-point",
			legacySiteEntryPoint,
			"string"
		);

		deprecated(
			diagnostics,
			rawConfig,
			`site.entry-point`,
			`Delete the \`site.entry-point\` field, then add the top level \`main\` field to your configuration file:\n` +
				`\`\`\`\n` +
				`main = "${path.join(
					String(legacySiteEntryPoint) || "workers-site",
					path.extname(String(legacySiteEntryPoint) || "workers-site")
						? ""
						: "index.js"
				)}"\n` +
				`\`\`\``,
			false,
			undefined,
			"warning"
		);

		let siteEntryPoint = legacySiteEntryPoint;

		if (!mainEntryPoint && !siteEntryPoint) {
			// this means that we're defaulting to "workers-site"
			// so let's add the deprecation warning
			diagnostics.warnings.push(
				`Because you've defined a [site] configuration, we're defaulting to "workers-site" for the deprecated \`site.entry-point\`field.\n` +
					`Add the top level \`main\` field to your configuration file:\n` +
					`\`\`\`\n` +
					`main = "workers-site/index.js"\n` +
					`\`\`\``
			);
			siteEntryPoint = "workers-site";
		} else if (mainEntryPoint && siteEntryPoint) {
			diagnostics.errors.push(
				`Don't define both the \`main\` and \`site.entry-point\` fields in your configuration.\n` +
					`They serve the same purpose: to point to the entry-point of your worker.\n` +
					`Delete the deprecated \`site.entry-point\` field from your config.`
			);
		}

		if (configPath && siteEntryPoint) {
			// rewrite the path to be relative to the working directory
			siteEntryPoint = path.relative(
				process.cwd(),
				path.join(path.dirname(configPath), siteEntryPoint)
			);
		}

		return {
			bucket,
			"entry-point": siteEntryPoint,
			include,
			exclude,
		};
	}
	return undefined;
}

/**
 * Validate the `alias` configuration
 */
function normalizeAndValidateAliases(
	diagnostics: Diagnostics,
	configPath: string | undefined,
	rawConfig: RawConfig
): Config["alias"] {
	if (rawConfig?.alias === undefined) {
		return undefined;
	}
	if (
		["string", "boolean", "number"].includes(typeof rawConfig?.alias) ||
		typeof rawConfig?.alias !== "object"
	) {
		diagnostics.errors.push(
			`Expected alias to be an object, but got ${typeof rawConfig?.alias}`
		);
		return undefined;
	}

	let isValid = true;
	for (const [key, value] of Object.entries(rawConfig?.alias)) {
		if (typeof value !== "string") {
			diagnostics.errors.push(
				`Expected alias["${key}"] to be a string, but got ${typeof value}`
			);
			isValid = false;
		}
	}
	if (isValid) {
		return rawConfig.alias;
	}

	return;
}

/**
 * Map the paths of the `wasm_modules`, `text_blobs` or `data_blobs` configuration to be relative to the current working directory.
 */
function normalizeAndValidateModulePaths(
	diagnostics: Diagnostics,
	configPath: string | undefined,
	field: "wasm_modules" | "text_blobs" | "data_blobs",
	rawMapping: Record<string, string> | undefined
): Record<string, string> | undefined {
	if (rawMapping === undefined) {
		return undefined;
	}
	const mapping: Record<string, string> = {};
	// Rewrite paths to be relative to the cwd, rather than the config path.
	for (const [name, filePath] of Object.entries(rawMapping)) {
		if (isString(diagnostics, `${field}['${name}']`, filePath, undefined)) {
			if (configPath) {
				mapping[name] = configPath
					? path.relative(
							process.cwd(),
							path.join(path.dirname(configPath), filePath)
						)
					: filePath;
			}
		}
	}
	return mapping;
}

/**
 * Check whether a value has the shape of a route, which can be a string
 * or an object that looks like {pattern: string, zone_id: string }
 */
function isValidRouteValue(item: unknown): boolean {
	if (!item) {
		return false;
	}
	if (typeof item === "string") {
		return true;
	}
	if (typeof item === "object") {
		if (!hasProperty(item, "pattern") || typeof item.pattern !== "string") {
			return false;
		}

		const hasZoneId =
			hasProperty(item, "zone_id") && typeof item.zone_id === "string";
		const hasZoneName =
			hasProperty(item, "zone_name") && typeof item.zone_name === "string";
		const hasCustomDomainFlag =
			hasProperty(item, "custom_domain") &&
			typeof item.custom_domain === "boolean";
		const hasEnabled =
			hasProperty(item, "enabled") && typeof item.enabled === "boolean";
		const hasPreviewsEnabled =
			hasProperty(item, "previews_enabled") &&
			typeof item.previews_enabled === "boolean";

		const recognizedKeys = [
			hasZoneId,
			hasZoneName,
			hasCustomDomainFlag,
			hasEnabled,
			hasPreviewsEnabled,
		].filter(Boolean).length;
		const otherKeys = Object.keys(item).length - 1; // minus one to subtract "pattern"

		// All keys must be recognized
		if (recognizedKeys !== otherKeys) {
			return false;
		}

		// zone_id and zone_name are mutually exclusive
		if (hasZoneId && hasZoneName) {
			return false;
		}

		// enabled and previews_enabled are only valid on custom domain routes
		if ((hasEnabled || hasPreviewsEnabled) && !hasCustomDomainFlag) {
			return false;
		}

		// Must have at least one of: zone_id, zone_name, or custom_domain
		if (hasZoneId || hasZoneName || hasCustomDomainFlag) {
			return true;
		}
	}
	return false;
}

/**
 * If account_id has been passed as an empty string, normalise it to undefined.
 * This is to workaround older Wrangler v1-era templates that have account_id = '',
 * which isn't a valid value anyway
 */
function mutateEmptyStringAccountIDValue(
	diagnostics: Diagnostics,
	rawEnv: RawEnvironment
) {
	if (rawEnv.account_id === "") {
		diagnostics.warnings.push(
			`The "account_id" field in your configuration is an empty string and will be ignored.\n` +
				`Please remove the "account_id" field from your configuration.`
		);
		rawEnv.account_id = undefined;
	}
	return rawEnv;
}

/**
 * Normalize empty string to `undefined` by mutating rawEnv.route value.
 * As part of backward compatibility with Wrangler v1 converting empty string to `undefined`
 */
function mutateEmptyStringRouteValue(
	diagnostics: Diagnostics,
	rawEnv: RawEnvironment
): RawEnvironment {
	if (rawEnv["route"] === "") {
		diagnostics.warnings.push(
			`The "route" field in your configuration is an empty string and will be ignored.\n` +
				`Please remove the "route" field from your configuration.`
		);
		rawEnv["route"] = undefined;
	}

	return rawEnv;
}

/**
 * Validate that the field is a route.
 */
const isRoute: ValidatorFn = (diagnostics, field, value) => {
	if (value !== undefined && !isValidRouteValue(value)) {
		diagnostics.errors.push(
			`Expected "${field}" to be either a string, or an object with shape { pattern, custom_domain, zone_id | zone_name, enabled, previews_enabled }, but got ${JSON.stringify(
				value
			)}.`
		);
		return false;
	}
	return true;
};

/**
 * Validate that the field is an array of routes.
 */
const isRouteArray: ValidatorFn = (diagnostics, field, value) => {
	if (value === undefined) {
		return true;
	}
	if (!Array.isArray(value)) {
		diagnostics.errors.push(
			`Expected "${field}" to be an array but got ${JSON.stringify(value)}.`
		);
		return false;
	}
	const invalidRoutes = [];
	for (const item of value) {
		if (!isValidRouteValue(item)) {
			invalidRoutes.push(item);
		}
	}
	if (invalidRoutes.length > 0) {
		diagnostics.errors.push(
			`Expected "${field}" to be an array of either strings or objects with the shape { pattern, custom_domain, zone_id | zone_name, enabled, previews_enabled }, but these weren't valid: ${JSON.stringify(
				invalidRoutes,
				null,
				2
			)}.`
		);
	}
	return invalidRoutes.length === 0;
};

function normalizeAndValidateRoute(
	diagnostics: Diagnostics,
	topLevelEnv: Environment | undefined,
	rawEnv: RawEnvironment
): Config["route"] {
	return inheritable(
		diagnostics,
		topLevelEnv,
		mutateEmptyStringRouteValue(diagnostics, rawEnv),
		"route",
		isRoute,
		undefined
	);
}

function validateRoutes(
	diagnostics: Diagnostics,
	topLevelEnv: Environment | undefined,
	rawEnv: RawEnvironment,
	envName?: string
): Config["routes"] {
	const result = inheritable(
		diagnostics,
		topLevelEnv,
		rawEnv,
		"routes",
		all(isRouteArray, isMutuallyExclusiveWith(rawEnv, "route")),
		undefined
	);

	if (
		topLevelEnv !== undefined &&
		envName !== undefined &&
		rawEnv.routes === undefined
	) {
		const customDomainRoutes = topLevelEnv.routes?.filter(
			(r): r is CustomDomainRoute =>
				typeof r === "object" && r !== null && r.custom_domain === true
		);
		if (customDomainRoutes && customDomainRoutes.length > 0) {
			const customDomains = customDomainRoutes.map((r) => r.pattern).join(", ");
			diagnostics.warnings.push(
				`The "env.${envName}" environment inherits the top-level \`routes\` configuration, which includes the custom domain(s): ${customDomains}. Deploying this environment will reassign these custom domains away from the top-level Worker. Add \`"routes": []\` to "env.${envName}" to prevent inheritance, or copy the route configuration from the top level to hide this warning.`
			);
		}
	}

	return result;
}

function normalizeAndValidatePlacement(
	diagnostics: Diagnostics,
	topLevelEnv: Environment | undefined,
	rawEnv: RawEnvironment,
	diagnosticField = "placement"
): Config["placement"] {
	if (rawEnv.placement !== undefined) {
		if (
			typeof rawEnv.placement !== "object" ||
			rawEnv.placement === null ||
			Array.isArray(rawEnv.placement)
		) {
			diagnostics.errors.push(
				`The field "${diagnosticField}" should be an object but got ${JSON.stringify(rawEnv.placement)}.`
			);
			return inheritable(
				diagnostics,
				topLevelEnv,
				rawEnv,
				"placement",
				() => true,
				undefined
			);
		}
		const placement = rawEnv.placement as Record<string, unknown>;

		// Detect which format is being used
		const hasHint = "hint" in placement;
		const targetedFields = ["region", "host", "hostname"] as const;
		const presentTargetedFields = targetedFields.filter(
			(field) => field in placement
		);
		const hasTargetedFields = presentTargetedFields.length > 0;

		// Validate that formats aren't mixed
		if (hasHint && hasTargetedFields) {
			diagnostics.errors.push(
				`"${diagnosticField}" cannot have both "hint" (smart format) and "region"/"host"/"hostname" (targeted format) fields`
			);
			return inheritable(
				diagnostics,
				topLevelEnv,
				rawEnv,
				"placement",
				() => true,
				undefined
			);
		}

		// Validate old format (with hint)
		if (hasHint) {
			validateRequiredProperty(
				diagnostics,
				diagnosticField,
				"mode",
				placement.mode,
				"string",
				["off", "smart"]
			);

			const mode = placement.mode as string;
			const hint = placement.hint;

			// Hint must be a string (if provided)
			if (hint !== undefined && typeof hint !== "string") {
				diagnostics.errors.push(
					`"${diagnosticField}.hint" must be a string when "${diagnosticField}.mode" is "${mode}"`
				);
			}
			if (hint && mode !== "smart") {
				diagnostics.errors.push(
					`"${diagnosticField}.hint" can only be set when "${diagnosticField}.mode" is "smart"`
				);
			}
		}
		// Validate new format (with region/host/hostname)
		else if (hasTargetedFields) {
			// Mode is optional for new format, but if present must be "targeted"
			validateOptionalProperty(
				diagnostics,
				diagnosticField,
				"mode",
				placement.mode,
				"string",
				["targeted"]
			);

			for (const field of presentTargetedFields) {
				validateRequiredProperty(
					diagnostics,
					diagnosticField,
					field,
					placement[field],
					"string"
				);
				if (placement[field] === "") {
					diagnostics.errors.push(
						`"${diagnosticField}.${field}" must be a non-empty string.`
					);
				}
			}

			// Validate that region/host/hostname are mutually exclusive
			if (presentTargetedFields.length > 1) {
				diagnostics.errors.push(
					`"${diagnosticField}" fields ${presentTargetedFields.map((field) => `"${field}"`).join(", ")} are mutually exclusive. Only one can be specified.`
				);
			}
		}
		// Just mode, no hint or new format fields
		else {
			validateRequiredProperty(
				diagnostics,
				diagnosticField,
				"mode",
				placement.mode,
				"string",
				["off", "smart", "targeted"]
			);
			if (placement.mode === "targeted") {
				validateAtLeastOnePropertyRequired(diagnostics, diagnosticField, [
					{ key: "region", value: placement.region, type: "string" },
					{ key: "host", value: placement.host, type: "string" },
					{ key: "hostname", value: placement.hostname, type: "string" },
				]);
			}
		}
	}

	return inheritable(
		diagnostics,
		topLevelEnv,
		rawEnv,
		"placement",
		() => true,
		undefined
	);
}

function validateTailConsumer(
	diagnostics: Diagnostics,
	field: string,
	value: TailConsumer
) {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"${field}" should be an object but got ${JSON.stringify(value)}.`
		);
		return false;
	}

	let isValid = true;

	isValid =
		isValid &&
		validateRequiredProperty(
			diagnostics,
			field,
			"service",
			value.service,
			"string"
		);
	isValid =
		isValid &&
		validateOptionalProperty(
			diagnostics,
			field,
			"environment",
			value.environment,
			"string"
		);

	return isValid;
}

const validateTailConsumers: ValidatorFn = (diagnostics, field, value) => {
	if (!value) {
		return true;
	}
	if (!Array.isArray(value)) {
		diagnostics.errors.push(
			`Expected "${field}" to be an array but got ${JSON.stringify(value)}.`
		);
		return false;
	}

	let isValid = true;
	for (let i = 0; i < value.length; i++) {
		isValid =
			validateTailConsumer(diagnostics, `${field}[${i}]`, value[i]) && isValid;
	}

	return isValid;
};

/**
 * Streaming tail consumers should match:
 * {
 *   service: string,
 *   entrypoint?: string
 * }
 */
function validateStreamingTailConsumer(
	diagnostics: Diagnostics,
	field: string,
	value: StreamingTailConsumer
) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		diagnostics.errors.push(
			`"${field}" should be an object but got ${JSON.stringify(value)}.`
		);
		return false;
	}

	return validateRequiredProperty(
		diagnostics,
		field,
		"service",
		value.service,
		"string"
	);
}

const validateStreamingTailConsumers: ValidatorFn = (
	diagnostics,
	field,
	value
) => {
	if (!value) {
		return true;
	}
	if (!Array.isArray(value)) {
		diagnostics.errors.push(
			`Expected "${field}" to be an array but got ${JSON.stringify(value)}.`
		);
		return false;
	}

	let isValid = true;
	for (let i = 0; i < value.length; i++) {
		isValid =
			validateStreamingTailConsumer(diagnostics, `${field}[${i}]`, value[i]) &&
			isValid;
	}

	return isValid;
};

/**
 * Validate top-level environment configuration and return the normalized values.
 */
function normalizeAndValidateEnvironment(
	diagnostics: Diagnostics,
	configPath: string | undefined,
	topLevelEnv: RawConfig,
	isDispatchNamespace: boolean,
	preserveOriginalMain: boolean
): Environment;
/**
 * Validate the named environment configuration and return the normalized values.
 */
function normalizeAndValidateEnvironment(
	diagnostics: Diagnostics,
	configPath: string | undefined,
	rawEnv: RawEnvironment,
	isDispatchNamespace: boolean,
	preserveOriginalMain: boolean,
	envName: string,
	topLevelEnv: Environment,
	rawConfig: RawConfig
): Environment;
function normalizeAndValidateEnvironment(
	diagnostics: Diagnostics,
	configPath: string | undefined,
	rawEnv: RawEnvironment | RawConfig,
	isDispatchNamespace: boolean,
	preserveOriginalMain: boolean,
	envName = "top level",
	topLevelEnv?: Environment | undefined,
	rawConfig?: RawConfig | undefined
): Environment {
	deprecated(
		diagnostics,
		rawEnv,
		// @ts-expect-error Removed from the config type
		"node_compat",
		`The "node_compat" field is no longer supported as of Wrangler v4. Instead, use the \`nodejs_compat\` compatibility flag. This includes the functionality from legacy \`node_compat\` polyfills and natively implemented Node.js APIs. See https://developers.cloudflare.com/workers/runtime-apis/nodejs for more information.`,
		true,
		"Removed",
		"error"
	);

	deprecated(
		diagnostics,
		rawEnv,
		// @ts-expect-error Removed from the config type
		"zone_id",
		`The "zone_id" field was removed in Wrangler v4, so please remove it. Wrangler infers each route's zone from its pattern. If a route needs an explicit zone (such as an SSL for SaaS wildcard route), set \`zone_id\` on that route instead, as \`{ pattern, zone_id }\`.`,
		true,
		"Removed",
		"warning"
	);

	if (topLevelEnv === undefined || rawConfig?.unsafe === undefined) {
		experimental(diagnostics, rawEnv, "unsafe");
	}

	const route = normalizeAndValidateRoute(diagnostics, topLevelEnv, rawEnv);

	const account_id = inheritable(
		diagnostics,
		topLevelEnv,
		mutateEmptyStringAccountIDValue(diagnostics, rawEnv),
		"account_id",
		isString,
		undefined
	);

	const routes = validateRoutes(
		diagnostics,
		topLevelEnv,
		rawEnv,
		topLevelEnv === undefined ? undefined : envName
	);

	const workers_dev = inheritable(
		diagnostics,
		topLevelEnv,
		rawEnv,
		"workers_dev",
		isBoolean,
		undefined
	);

	const preview_urls = inheritable(
		diagnostics,
		topLevelEnv,
		rawEnv,
		"preview_urls",
		isBoolean,
		undefined
	);

	const build = normalizeAndValidateBuild(
		diagnostics,
		rawEnv,
		rawEnv.build ?? topLevelEnv?.build ?? {},
		configPath
	);

	const environment: Environment = {
		// Inherited fields
		account_id,
		compatibility_date: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"compatibility_date",
			validateCompatibilityDate,
			undefined
		),
		compatibility_flags: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"compatibility_flags",
			isStringArray,
			[]
		),
		jsx_factory: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"jsx_factory",
			isString,
			"React.createElement"
		),
		jsx_fragment: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"jsx_fragment",
			isString,
			"React.Fragment"
		),
		tsconfig: validateAndNormalizeTsconfig(
			diagnostics,
			topLevelEnv,
			rawEnv,
			configPath
		),
		rules: validateAndNormalizeRules(diagnostics, topLevelEnv, rawEnv, envName),
		name: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"name",
			isDispatchNamespace ? isString : isValidName,
			undefined,
			appendEnvName(envName)
		),
		main: preserveOriginalMain
			? inheritable(
					diagnostics,
					topLevelEnv,
					rawEnv,
					"main",
					isString,
					undefined
				)
			: normalizeAndValidateMainField(
					configPath,
					inheritable(
						diagnostics,
						topLevelEnv,
						rawEnv,
						"main",
						isString,
						undefined
					)
				),
		find_additional_modules: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"find_additional_modules",
			isBoolean,
			undefined
		),
		preserve_file_names: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"preserve_file_names",
			isBoolean,
			undefined
		),
		base_dir: normalizeAndValidateBaseDirField(
			configPath,
			inheritable(
				diagnostics,
				topLevelEnv,
				rawEnv,
				"base_dir",
				isString,
				undefined
			)
		),
		route,
		routes,
		triggers: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"triggers",
			validateTriggers,
			{ crons: undefined }
		),
		assets: normalizeAndValidateAssets(diagnostics, topLevelEnv, rawEnv),
		limits: normalizeAndValidateLimits(diagnostics, topLevelEnv, rawEnv),
		placement: normalizeAndValidatePlacement(diagnostics, topLevelEnv, rawEnv),
		build,
		workers_dev,
		preview_urls,
		// Not inherited fields
		vars: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"vars",
			validateVars(envName),
			{}
		),
		json_vars: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"json_vars",
			validateJsonVars(envName),
			undefined
		),
		secrets: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"secrets",
			validateSecrets(envName),
			undefined
		),
		define: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"define",
			validateDefines(envName),
			{}
		),
		durable_objects: (() => {
			const durableObjects = notInheritable(
				diagnostics,
				topLevelEnv,
				rawConfig,
				rawEnv,
				envName,
				"durable_objects",
				validateDurableObjectsProperty(envName, true),
				{ bindings: [] }
			);
			return {
				...durableObjects,
				bindings: durableObjects.bindings ?? [],
			};
		})(),
		workflows: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"workflows",
			all(
				validateBindingArray(envName, validateWorkflowBinding),
				validateUniqueNameProperty
			),
			[]
		),
		migrations: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"migrations",
			validateMigrations,
			[]
		),
		exports: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"exports",
			validateExports,
			{}
		),
		kv_namespaces: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"kv_namespaces",
			validateBindingArray(envName, validateKVBinding),
			[]
		),
		cloudchamber: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"cloudchamber",
			validateCloudchamberConfig,
			{}
		),
		containers: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"containers",
			// `name` is inheritable, so a named environment that doesn't redeclare it
			// still runs under the top level Worker name — fall back to it so the
			// generated container name isn't built from `undefined`.
			validateContainerApp(
				envName,
				rawEnv.name ?? rawConfig?.name,
				configPath,
				{
					complianceConfig: {
						compliance_region:
							rawEnv.compliance_region ?? topLevelEnv?.compliance_region,
					},
				}
			),
			undefined
		),
		send_email: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"send_email",
			validateBindingArray(envName, validateSendEmailBinding),
			[]
		),
		queues: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"queues",
			validateQueues(envName),
			{ producers: [], consumers: [] }
		),
		connect: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"connect",
			validateConnectHandlers(envName),
			[]
		),
		r2_buckets: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"r2_buckets",
			validateBindingArray(envName, validateR2Binding),
			[]
		),
		d1_databases: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"d1_databases",
			validateBindingArray(envName, validateD1Binding),
			[]
		),
		vectorize: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"vectorize",
			validateBindingArray(envName, validateVectorizeBinding),
			[]
		),
		ai_search_namespaces: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"ai_search_namespaces",
			validateBindingArray(envName, validateAISearchNamespaceBinding),
			[]
		),
		ai_search: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"ai_search",
			validateBindingArray(envName, validateAISearchBinding),
			[]
		),
		agent_memory: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"agent_memory",
			validateBindingArray(envName, validateAgentMemoryBinding),
			[]
		),
		hyperdrive: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"hyperdrive",
			validateBindingArray(envName, validateHyperdriveBinding),
			[]
		),
		services: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"services",
			validateBindingArray(envName, validateServiceBinding),
			[]
		),
		analytics_engine_datasets: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"analytics_engine_datasets",
			validateBindingArray(envName, validateAnalyticsEngineBinding),
			[]
		),
		dispatch_namespaces: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"dispatch_namespaces",
			validateBindingArray(envName, validateWorkerNamespaceBinding),
			[]
		),
		mtls_certificates: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"mtls_certificates",
			validateBindingArray(envName, validateMTlsCertificateBinding),
			[]
		),
		tail_consumers: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"tail_consumers",
			validateTailConsumers,
			undefined
		),
		streaming_tail_consumers: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"streaming_tail_consumers",
			validateStreamingTailConsumers,
			undefined
		),
		unsafe: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"unsafe",
			validateUnsafeSettings(envName),
			{}
		),
		browser: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"browser",
			validateNamedSimpleBinding(envName),
			undefined
		),
		analytics: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"analytics",
			validateNamedSimpleBinding(envName),
			undefined
		),
		ai: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"ai",
			validateAIBinding(envName),
			undefined
		),
		images: normalizeAndValidateImages(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName
		),
		stream: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"stream",
			validateNamedSimpleBinding(envName),
			undefined
		),
		media: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"media",
			validateNamedSimpleBinding(envName),
			undefined
		),
		otlp: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"otlp",
			validateNamedSimpleBinding(envName),
			undefined
		),
		pipelines: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"pipelines",
			validateBindingArray(envName, validatePipelineBinding),
			[]
		),
		k2: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"k2",
			validateBindingArray(envName, validateK2Binding),
			[]
		),
		secrets_store_secrets: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"secrets_store_secrets",
			validateBindingArray(envName, validateSecretsStoreSecretBinding),
			[]
		),
		artifacts: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"artifacts",
			validateBindingArray(envName, validateArtifactsBinding),
			[]
		),
		unsafe_hello_world: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"unsafe_hello_world",
			validateBindingArray(envName, validateHelloWorldBinding),
			[]
		),
		flagship: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"flagship",
			validateBindingArray(envName, validateFlagshipBinding),
			[]
		),
		realtimekit: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"realtimekit",
			validateBindingArray(envName, validateRealtimeKitBinding),
			[]
		),
		worker_loaders: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"worker_loaders",
			validateBindingArray(envName, validateWorkerLoaderBinding),
			[]
		),
		ratelimits: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"ratelimits",
			validateBindingArray(envName, validateRateLimitBinding),
			[]
		),
		vpc_services: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"vpc_services",
			validateBindingArray(envName, validateVpcServiceBinding),
			[]
		),
		vpc_networks: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"vpc_networks",
			validateBindingArray(envName, validateVpcNetworkBinding),
			[]
		),
		oidc_tokens: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"oidc_tokens",
			validateBindingArray(envName, validateOidcTokenBinding),
			[]
		),
		federated_credentials: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"federated_credentials",
			validateBindingArray(envName, validateFederatedCredentialBinding),
			[]
		),
		version_metadata: notInheritable(
			diagnostics,
			topLevelEnv,
			rawConfig,
			rawEnv,
			envName,
			"version_metadata",
			validateVersionMetadataBinding(envName),
			undefined
		),
		logfwdr: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"logfwdr",
			validateCflogfwdrObject(envName),
			{
				bindings: [],
			}
		),
		no_bundle: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"no_bundle",
			isBoolean,
			undefined
		),
		minify: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"minify",
			isBoolean,
			undefined
		),
		keep_names: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"keep_names",
			isBoolean,
			undefined
		),
		first_party_worker: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"first_party_worker",
			isBoolean,
			undefined
		),
		logpush: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"logpush",
			isBoolean,
			undefined
		),
		upload_source_maps: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"upload_source_maps",
			isBoolean,
			undefined
		),
		observability: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"observability",
			validateObservability,
			undefined
		),
		access: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"access",
			validateAccess,
			undefined
		),
		cache: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"cache",
			validateCache,
			undefined
		),
		compliance_region: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"compliance_region",
			isOneOf("public", "fedramp_high"),
			undefined
		),
		python_modules: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"python_modules",
			validatePythonModules,
			{ exclude: ["**/*.pyc"] }
		),
		previews: inheritable(
			diagnostics,
			topLevelEnv,
			rawEnv,
			"previews",
			validatePreviewsConfig(envName, configPath),
			undefined
		),
	};

	warnIfDurableObjectsHaveNoLifecycleConfig(
		diagnostics,
		environment.durable_objects,
		environment.migrations,
		environment.exports,
		configPath
	);

	errorIfMigrationsAndExportsBothSet(
		diagnostics,
		environment.migrations,
		environment.exports
	);

	validateWorkflowExportConflicts(diagnostics, environment.exports);

	// `exports` is inherited by named environments but `containers` is not, so the
	// idiomatic multi-environment layout declares `exports` once at the top level
	// and repeats `containers` in every environment. Both passes then see only one
	// half of the link and must not cross-check it: on a named environment pass
	// the top level holds the containers, and on the top level pass the named
	// environments do.
	const containersDeclaredElsewhere =
		rawConfig !== undefined
			? rawConfig.containers !== undefined
			: Object.values("env" in rawEnv ? (rawEnv.env ?? {}) : {}).some(
					(rawNamedEnv) => rawNamedEnv?.containers !== undefined
				);

	validateContainerExportLinks(
		diagnostics,
		environment.containers,
		environment.exports,
		containersDeclaredElsewhere
	);

	// top level 'rawEnv' includes inheritable keys and is validated elsewhere
	if (envName !== "top level") {
		validateAdditionalProperties(
			diagnostics,
			"env." + envName,
			Object.keys(rawEnv),
			Object.keys(environment)
		);
	}
	return environment;
}

function validateAndNormalizeTsconfig(
	diagnostics: Diagnostics,
	topLevelEnv: Environment | undefined,
	rawEnv: RawEnvironment,
	configPath: string | undefined
) {
	const tsconfig = inheritable(
		diagnostics,
		topLevelEnv,
		rawEnv,
		"tsconfig",
		isString,
		undefined
	);

	return configPath && tsconfig
		? path.relative(
				process.cwd(),
				path.join(path.dirname(configPath), tsconfig)
			)
		: tsconfig;
}

const validateAndNormalizeRules = (
	diagnostics: Diagnostics,
	topLevelEnv: Environment | undefined,
	rawEnv: RawEnvironment,
	envName: string
): Rule[] => {
	return inheritable(
		diagnostics,
		topLevelEnv,
		rawEnv,
		"rules",
		validateRules(envName),
		[]
	);
};

const ARTIFACTS_EVENT_TYPE_SET: ReadonlySet<string> = new Set(
	ARTIFACTS_EVENT_TYPES
);

const validateTriggers: ValidatorFn = (
	diagnostics,
	triggersFieldName,
	triggersValue
) => {
	if (triggersValue === undefined || triggersValue === null) {
		return true;
	}

	if (typeof triggersValue !== "object" || Array.isArray(triggersValue)) {
		diagnostics.errors.push(
			`Expected "${triggersFieldName}" to be of type object but got ${JSON.stringify(
				triggersValue
			)}.`
		);
		return false;
	}

	let isValid = true;

	if ("crons" in triggersValue && !Array.isArray(triggersValue.crons)) {
		diagnostics.errors.push(
			`Expected "${triggersFieldName}.crons" to be of type array, but got ${JSON.stringify(triggersValue)}.`
		);
		isValid = false;
	}

	if (
		hasProperty(triggersValue, "events") &&
		!Array.isArray(triggersValue.events)
	) {
		diagnostics.errors.push(
			`Expected "${triggersFieldName}.events" to be of type array, but got ${JSON.stringify(triggersValue)}.`
		);
		isValid = false;
	} else if (
		hasProperty(triggersValue, "events") &&
		Array.isArray(triggersValue.events)
	) {
		for (const [eventIndex, event] of triggersValue.events.entries()) {
			const eventFieldName = `${triggersFieldName}.events[${eventIndex}]`;
			if (typeof event !== "object" || event === null || Array.isArray(event)) {
				diagnostics.errors.push(
					`Expected "${eventFieldName}" to be of type object, but got ${JSON.stringify(event)}.`
				);
				isValid = false;
				continue;
			}

			if (
				!isRequiredProperty(event, "type", "string") ||
				!ARTIFACTS_EVENT_TYPE_SET.has(event.type)
			) {
				diagnostics.errors.push(
					`Expected "${eventFieldName}.type" to be a supported Artifacts event type, but got ${JSON.stringify(event.type)}.`
				);
				isValid = false;
			}

			if (hasProperty(event, "filter") && event.filter !== undefined) {
				if (
					typeof event.filter !== "object" ||
					event.filter === null ||
					Array.isArray(event.filter)
				) {
					diagnostics.errors.push(
						`Expected "${eventFieldName}.filter" to be of type object, but got ${JSON.stringify(event.filter)}.`
					);
					isValid = false;
				} else {
					for (const [filterName, filterValue] of Object.entries(
						event.filter
					)) {
						if (
							(filterName !== "namespace" && filterName !== "repo_name") ||
							typeof filterValue !== "string" ||
							filterValue.length === 0
						) {
							diagnostics.errors.push(
								`Expected "${eventFieldName}.filter" to contain only non-empty string "namespace" and "repo_name" fields, but got ${JSON.stringify(event.filter)}.`
							);
							isValid = false;
							break;
						}
					}
				}
			}

			if (!Array.isArray(event.targets) || event.targets.length === 0) {
				diagnostics.errors.push(
					`Expected "${eventFieldName}.targets" to be a non-empty array, but got ${JSON.stringify(event.targets)}.`
				);
				isValid = false;
			} else {
				for (const [targetIndex, target] of event.targets.entries()) {
					const targetFieldName = `${eventFieldName}.targets[${targetIndex}]`;
					if (
						typeof target !== "object" ||
						target === null ||
						Array.isArray(target) ||
						target.type !== "workflow" ||
						typeof target.workflow_name !== "string" ||
						target.workflow_name.length === 0
					) {
						diagnostics.errors.push(
							`Expected "${targetFieldName}" to be a workflow target with a non-empty "workflow_name", but got ${JSON.stringify(target)}.`
						);
						isValid = false;
						continue;
					}

					validateAdditionalProperties(
						diagnostics,
						targetFieldName,
						Object.keys(target),
						["type", "workflow_name"]
					);
				}
			}

			validateAdditionalProperties(
				diagnostics,
				eventFieldName,
				Object.keys(event),
				["type", "filter", "targets"]
			);
		}
	}

	isValid =
		validateAdditionalProperties(
			diagnostics,
			triggersFieldName,
			Object.keys(triggersValue),
			["crons", "events"]
		) && isValid;

	return isValid;
};

const validateRules =
	(envName: string): ValidatorFn =>
	(diagnostics, field, envValue, config) => {
		if (!envValue) {
			return true;
		}
		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;
		if (!Array.isArray(envValue)) {
			diagnostics.errors.push(
				`The field "${fieldPath}" should be an array but got ${JSON.stringify(
					envValue
				)}.`
			);
			return false;
		}

		let isValid = true;
		for (let i = 0; i < envValue.length; i++) {
			isValid =
				validateRule(diagnostics, `${fieldPath}[${i}]`, envValue[i], config) &&
				isValid;
		}
		return isValid;
	};

const validateRule: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"${field}" should be an object but got ${JSON.stringify(value)}.`
		);
		return false;
	}
	// Rules must have a type string and glob string array, and optionally a fallthrough boolean.
	let isValid = true;
	const rule = value as Rule;

	if (
		!isRequiredProperty(rule, "type", "string", [
			"ESModule",
			"CommonJS",
			"CompiledWasm",
			"Text",
			"Data",
		])
	) {
		diagnostics.errors.push(
			`bindings should have a string "type" field, which contains one of "ESModule", "CommonJS", "CompiledWasm", "Text", or "Data".`
		);
		isValid = false;
	}

	isValid =
		validateTypedArray(diagnostics, `${field}.globs`, rule.globs, "string") &&
		isValid;

	if (!isOptionalProperty(rule, "fallthrough", "boolean")) {
		diagnostics.errors.push(
			`the field "fallthrough", when present, should be a boolean.`
		);
		isValid = false;
	}

	return isValid;
};

const validateDefines =
	(envName: string): ValidatorFn =>
	(diagnostics, field, value, config) => {
		let isValid = true;
		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;

		if (typeof value === "object" && value !== null) {
			for (const varName in value) {
				// some casting here to appease typescript
				// even though the value might not match the type
				if (typeof (value as Record<string, string>)[varName] !== "string") {
					diagnostics.errors.push(
						`The field "${fieldPath}.${varName}" should be a string but got ${JSON.stringify(
							(value as Record<string, string>)[varName]
						)}.`
					);
					isValid = false;
				}
			}
		} else {
			if (value !== undefined) {
				diagnostics.errors.push(
					`The field "${fieldPath}" should be an object but got ${JSON.stringify(
						value
					)}.\n`
				);
				isValid = false;
			}
		}

		const configDefines = Object.keys(config?.define ?? {});

		// If there are no top level vars then there is nothing to do here.
		if (configDefines.length > 0) {
			if (typeof value === "object" && value !== null) {
				const configEnvDefines = config === undefined ? [] : Object.keys(value);
				const missingDefines = configDefines.filter(
					(varName) => !(varName in value)
				);

				if (missingDefines.length > 0) {
					diagnostics.warnings.push(
						`The following define entries exist at the top level, but not on "${fieldPath}".\n` +
							`This is probably not what you want, since "define" configuration is not inherited by environments.\n` +
							`Please add these entries to "env.${envName}.define":\n` +
							missingDefines.map((varName) => `- ${varName}`).join("\n")
					);
				}
				for (const varName of configEnvDefines) {
					if (!configDefines.includes(varName)) {
						diagnostics.warnings.push(
							`"${varName}" exists on "env.${envName}", but not on the top level.\n` +
								`This is not what you probably want, since "define" configuration within environments can only override existing top level "define" configuration\n` +
								`Please remove "${fieldPath}.${varName}", or add "define.${varName}".`
						);
					}
				}
			}
		}

		return isValid;
	};

const validateVars =
	(envName: string): ValidatorFn =>
	(diagnostics, field, value, config) => {
		let isValid = true;
		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;

		// Validate var values if vars is defined
		if (value !== undefined) {
			if (typeof value !== "object" || value === null) {
				diagnostics.errors.push(
					`The field "${fieldPath}" should be an object but got ${JSON.stringify(
						value
					)}.\n`
				);
				isValid = false;
			} else {
				// Check each var value for invalid types (e.g., Date objects)
				for (const [varName, varValue] of Object.entries(value)) {
					if (varValue instanceof Date) {
						diagnostics.errors.push(
							`The field "${fieldPath}.${varName}" is a TOML date, which is not supported. ` +
								`Please use a string instead, e.g. ${varName} = "2025-12-19".`
						);
						isValid = false;
					}
				}
			}
		}

		// Check for vars that exist at top level but not in the current environment
		const configVars = Object.keys(config?.vars ?? {});
		if (configVars.length > 0) {
			if (typeof value === "object" && value !== null) {
				const missingVars = configVars.filter((varName) => !(varName in value));

				if (missingVars.length > 0) {
					diagnostics.warnings.push(
						`The following vars exist at the top level, but not on "${fieldPath}".\n` +
							`This is probably not what you want, since "vars" configuration is not inherited by environments.\n` +
							`Please add these vars to "env.${envName}.vars":\n` +
							missingVars.map((varName) => `- ${varName}`).join("\n")
					);
				}
			}
		}
		return isValid;
	};

const validateJsonVars =
	(envName: string): ValidatorFn =>
	(diagnostics, field, value, config) => {
		if (value === undefined) {
			return true;
		}
		const fieldPath = config === undefined ? field : `env.${envName}.${field}`;
		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			diagnostics.errors.push(`The field "${fieldPath}" should be an object.`);
			return false;
		}
		let isValid = true;
		for (const [name, variable] of Object.entries(value)) {
			if (typeof variable !== "string") {
				diagnostics.errors.push(
					`The field "${fieldPath}.${name}" should be a string. Use "vars" for non-string JSON values.`
				);
				isValid = false;
			}
		}
		const missingVars = Object.keys(config?.json_vars ?? {}).filter(
			(name) => !Object.hasOwn(value, name)
		);
		if (missingVars.length) {
			diagnostics.warnings.push(
				`The following JSON vars exist at the top level, but not on "${fieldPath}".\n` +
					`This is probably not what you want, since "json_vars" configuration is not inherited by environments.\n` +
					`Please add these JSON vars to "env.${envName}.json_vars":\n` +
					missingVars.map((name) => `- ${name}`).join("\n")
			);
		}
		return isValid;
	};

const validateSecrets =
	(envName: string): ValidatorFn =>
	(diagnostics, field, value, config) => {
		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;

		if (value === undefined) {
			return true;
		}

		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			diagnostics.errors.push(
				`The field "${fieldPath}" should be an object but got ${JSON.stringify(value)}.`
			);
			return false;
		}

		let isValid = true;

		// Warn about unexpected properties
		validateAdditionalProperties(diagnostics, fieldPath, Object.keys(value), [
			"required",
		]);

		// Validate 'required' property if present
		isValid =
			validateOptionalTypedArray(
				diagnostics,
				`${fieldPath}.required`,
				(value as Record<string, unknown>).required,
				"string"
			) && isValid;

		return isValid;
	};

const validateBindingsProperty =
	(envName: string, validateBinding: ValidatorFn): ValidatorFn =>
	(diagnostics, field, value, config) => {
		let isValid = true;
		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;

		if (value !== undefined) {
			// Check the validity of the `value` as a bindings container.
			if (typeof value !== "object" || value === null || Array.isArray(value)) {
				diagnostics.errors.push(
					`The field "${fieldPath}" should be an object but got ${JSON.stringify(
						value
					)}.`
				);
				isValid = false;
			} else if (!hasProperty(value, "bindings")) {
				diagnostics.errors.push(
					`The field "${fieldPath}" is missing the required "bindings" property.`
				);
				isValid = false;
			} else if (!Array.isArray(value.bindings)) {
				diagnostics.errors.push(
					`The field "${fieldPath}.bindings" should be an array but got ${JSON.stringify(
						value.bindings
					)}.`
				);
				isValid = false;
			} else {
				for (let i = 0; i < value.bindings.length; i++) {
					const binding = value.bindings[i];
					const bindingDiagnostics = new Diagnostics(
						`"${fieldPath}.bindings[${i}]": ${JSON.stringify(binding)}`
					);
					isValid =
						validateBinding(
							bindingDiagnostics,
							`${fieldPath}.bindings[${i}]`,
							binding,
							config
						) && isValid;
					diagnostics.addChild(bindingDiagnostics);
				}
			}

			const configBindingNames = getBindingNames(
				config?.[field as keyof Environment]
			);
			if (isValid && configBindingNames.length > 0) {
				// If there are top level bindings then check that they all appear in the environment.
				const envBindingNames = new Set(getBindingNames(value));
				const missingBindings = configBindingNames.filter(
					(name) => !envBindingNames.has(name)
				);
				if (missingBindings.length > 0) {
					diagnostics.warnings.push(
						`The following bindings are at the top level, but not on "env.${envName}".\n` +
							`This is not what you probably want, since "${field}" configuration is not inherited by environments.\n` +
							`Please add a binding for each to "${fieldPath}.bindings":\n` +
							missingBindings.map((name) => `- ${name}`).join("\n")
					);
				}
			}
		}
		return isValid;
	};

const DURABLE_OBJECTS_CODE_UPDATE_MAX_DELAY_SECONDS = 24 * 60 * 60;
// Absorbs float64 error in the millisecond precision check. Near the 24-hour
// maximum the error reaches ~1e-8 ms, so a tighter bound would reject valid
// values such as 65536.001.
const MILLISECOND_PRECISION_TOLERANCE = 1e-6;

const validateDurableObjectsProperty =
	(
		envName: string,
		allowMissingBindings = false,
		allowCodeUpdateStrategy = true
	): ValidatorFn =>
	(diagnostics, field, value, config) => {
		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;

		if (value === undefined) {
			return true;
		}
		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			diagnostics.errors.push(
				`The field "${fieldPath}" should be an object but got ${JSON.stringify(value)}.`
			);
			return false;
		}

		validateAdditionalProperties(
			diagnostics,
			fieldPath,
			Object.keys(value),
			allowCodeUpdateStrategy
				? ["bindings", "code_update_strategy"]
				: ["bindings"]
		);

		const bindingsContainer =
			allowMissingBindings && !hasProperty(value, "bindings")
				? { ...value, bindings: [] }
				: value;
		let isValid = validateBindingsProperty(
			envName,
			validateDurableObjectBinding
		)(diagnostics, field, bindingsContainer, config);
		if (!allowCodeUpdateStrategy) {
			return isValid;
		}

		if (
			!hasProperty(value, "code_update_strategy") ||
			value.code_update_strategy === undefined
		) {
			return isValid;
		}

		const strategy = value.code_update_strategy;
		const strategyPath = `${fieldPath}.code_update_strategy`;
		if (
			typeof strategy !== "object" ||
			strategy === null ||
			Array.isArray(strategy)
		) {
			diagnostics.errors.push(
				`The field "${strategyPath}" should be an object but got ${JSON.stringify(strategy)}.`
			);
			return false;
		}

		validateAdditionalProperties(
			diagnostics,
			strategyPath,
			Object.keys(strategy),
			["mode", "max_delay"]
		);
		isValid =
			validateRequiredProperty(
				diagnostics,
				strategyPath,
				"mode",
				hasProperty(strategy, "mode") ? strategy.mode : undefined,
				"string",
				["immediate", "deferred"]
			) && isValid;

		const maxDelay = hasProperty(strategy, "max_delay")
			? strategy.max_delay
			: undefined;
		const maxDelayHasValidType = validateOptionalProperty(
			diagnostics,
			strategyPath,
			"max_delay",
			maxDelay,
			"number"
		);
		isValid = maxDelayHasValidType && isValid;
		if (
			maxDelayHasValidType &&
			typeof maxDelay === "number" &&
			(!Number.isFinite(maxDelay) ||
				maxDelay < 0 ||
				maxDelay > DURABLE_OBJECTS_CODE_UPDATE_MAX_DELAY_SECONDS)
		) {
			diagnostics.errors.push(
				`Expected "${strategyPath}.max_delay" to be between 0 and ${DURABLE_OBJECTS_CODE_UPDATE_MAX_DELAY_SECONDS} seconds but got ${JSON.stringify(maxDelay)}.`
			);
			isValid = false;
		}
		if (
			maxDelayHasValidType &&
			typeof maxDelay === "number" &&
			Number.isFinite(maxDelay) &&
			maxDelay >= 0 &&
			maxDelay <= DURABLE_OBJECTS_CODE_UPDATE_MAX_DELAY_SECONDS
		) {
			const milliseconds = maxDelay * 1000;
			const roundedMilliseconds = Math.round(milliseconds);
			if (
				(maxDelay > 0 && roundedMilliseconds === 0) ||
				Math.abs(milliseconds - roundedMilliseconds) >
					MILLISECOND_PRECISION_TOLERANCE
			) {
				diagnostics.errors.push(
					`Expected "${strategyPath}.max_delay" to use millisecond precision but got ${JSON.stringify(maxDelay)}.`
				);
				isValid = false;
			}
		}

		return isValid;
	};

const validateUnsafeSettings =
	(envName: string): ValidatorFn =>
	(diagnostics, field, value, config) => {
		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;

		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			diagnostics.errors.push(
				`The field "${fieldPath}" should be an object but got ${JSON.stringify(
					value
				)}.`
			);
			return false;
		}

		// unsafe.bindings
		if (hasProperty(value, "bindings") && value.bindings !== undefined) {
			const validateBindingsFn = validateBindingsProperty(
				envName,
				validateUnsafeBinding
			);
			const valid = validateBindingsFn(diagnostics, field, value, config);
			if (!valid) {
				return false;
			}
		}

		// unsafe.metadata
		if (
			hasProperty(value, "metadata") &&
			value.metadata !== undefined &&
			(typeof value.metadata !== "object" ||
				value.metadata === null ||
				Array.isArray(value.metadata))
		) {
			diagnostics.errors.push(
				`The field "${fieldPath}.metadata" should be an object but got ${JSON.stringify(
					value.metadata
				)}.`
			);
			return false;
		}

		// unsafe.capnp
		if (hasProperty(value, "capnp") && value.capnp !== undefined) {
			if (
				typeof value.capnp !== "object" ||
				value.capnp === null ||
				Array.isArray(value.capnp)
			) {
				diagnostics.errors.push(
					`The field "${fieldPath}.capnp" should be an object but got ${JSON.stringify(
						value.capnp
					)}.`
				);
				return false;
			}

			// validate whether they have a compiled_schema string. If they do, they should not use base_path or source_schemas
			if (hasProperty(value.capnp, "compiled_schema")) {
				if (
					hasProperty(value.capnp, "base_path") ||
					hasProperty(value.capnp, "source_schemas")
				) {
					diagnostics.errors.push(
						`The field "${fieldPath}.capnp" cannot contain both "compiled_schema" and one of "base_path" or "source_schemas".`
					);
					return false;
				}

				if (typeof value.capnp.compiled_schema !== "string") {
					diagnostics.errors.push(
						`The field "${fieldPath}.capnp.compiled_schema", when present, should be a string but got ${JSON.stringify(
							value.capnp.compiled_schema
						)}.`
					);
					return false;
				}
			} else {
				// they don't have a compiled_schema property, so they must have both base_path and source_schemas
				if (!isRequiredProperty(value.capnp, "base_path", "string")) {
					diagnostics.errors.push(
						`The field "${fieldPath}.capnp.base_path", when present, should be a string but got ${JSON.stringify(
							value.capnp.base_path
						)}`
					);
				}

				if (
					!validateTypedArray(
						diagnostics,
						`${fieldPath}.capnp.source_schemas`,
						value.capnp.source_schemas,
						"string"
					)
				) {
					return false;
				}
			}
		}

		validateAdditionalProperties(diagnostics, field, Object.keys(value), [
			"bindings",
			"metadata",
			"capnp",
		]);

		return true;
	};

/**
 * Check that the given field is a valid "durable_object" binding object.
 */
const validateDurableObjectBinding: ValidatorFn = (
	diagnostics,
	field,
	value
) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`Expected "${field}" to be an object but got ${JSON.stringify(value)}`
		);
		return false;
	}

	// Durable Object bindings must have a name and class_name, and optionally a script_name and an environment.
	let isValid = true;
	if (!isRequiredProperty(value, "name", "string")) {
		diagnostics.errors.push(`binding should have a string "name" field.`);
		isValid = false;
	}
	if (!isRequiredProperty(value, "class_name", "string")) {
		diagnostics.errors.push(`binding should have a string "class_name" field.`);
		isValid = false;
	}
	if (!isOptionalProperty(value, "script_name", "string")) {
		diagnostics.errors.push(
			`the field "script_name", when present, should be a string.`
		);
		isValid = false;
	}
	// environment requires a script_name
	if (!isOptionalProperty(value, "environment", "string")) {
		diagnostics.errors.push(
			`the field "environment", when present, should be a string.`
		);
		isValid = false;
	}

	if ("environment" in value && !("script_name" in value)) {
		diagnostics.errors.push(
			`binding should have a "script_name" field if "environment" is present.`
		);
		isValid = false;
	}

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"class_name",
		"environment",
		"name",
		"script_name",
	]);

	return isValid;
};

const workflowNameFormatMessage = `Workflow names must be 1-64 characters long, start with a letter, number, or underscore, and may only contain letters, numbers, underscores, or hyphens.`;

/**
 * Check the shape of a single `default_retention` value.
 */
function validateWorkflowRetentionValue(
	diagnostics: Diagnostics,
	field: string,
	kind: string,
	key: string,
	value: unknown
): boolean {
	const isValidNumber =
		typeof value === "number" && Number.isInteger(value) && value > 0;
	const isValidString = typeof value === "string" && value.length > 0;

	if (isValidNumber || isValidString) {
		return true;
	}

	diagnostics.errors.push(
		`"${field}" ${kind} "default_retention.${key}" field must be a positive integer of milliseconds or a duration string such as "3 days", but got ${JSON.stringify(
			value
		)}.`
	);
	return false;
}

// The validators below check the settings shared by `workflows` bindings and
// `workflow` exports. Messages start with `"<field>" <kind>`, where `kind` is
// "bindings" or "export", and some quote the whole binding or export (`value`).

/**
 * Check the optional `schedules` setting of a Workflow binding or export.
 */
function validateWorkflowSchedules(
	diagnostics: Diagnostics,
	field: string,
	kind: string,
	value: Record<string, unknown>
): boolean {
	const { schedules } = value;
	if (schedules === undefined) {
		return true;
	}
	if (typeof schedules === "string") {
		if (schedules.length === 0) {
			diagnostics.errors.push(
				`"${field}" ${kind} "schedules" field must not be an empty string.`
			);
			return false;
		}
		return true;
	}
	if (Array.isArray(schedules)) {
		if (schedules.length === 0) {
			diagnostics.errors.push(
				`"${field}" ${kind} "schedules" field must not be an empty array.`
			);
			return false;
		}
		if (!schedules.every((s: unknown) => typeof s === "string")) {
			diagnostics.errors.push(
				`"${field}" ${kind} should, optionally, have a string or array of strings "schedules" field but got ${JSON.stringify(
					value
				)}.`
			);
			return false;
		}
		if (schedules.some((s: unknown) => s === "")) {
			diagnostics.errors.push(
				`"${field}" ${kind} "schedules" field must not contain empty strings.`
			);
			return false;
		}
		return true;
	}
	diagnostics.errors.push(
		`"${field}" ${kind} should, optionally, have a string or array of strings "schedules" field but got ${JSON.stringify(
			value
		)}.`
	);
	return false;
}

/**
 * Check the optional `limits` setting of a Workflow binding or export.
 */
function validateWorkflowLimits(
	diagnostics: Diagnostics,
	field: string,
	kind: string,
	value: Record<string, unknown>
): boolean {
	const { limits } = value;
	if (limits === undefined) {
		return true;
	}
	if (typeof limits !== "object" || limits === null || Array.isArray(limits)) {
		diagnostics.errors.push(
			`"${field}" ${kind} should, optionally, have an object "limits" field but got ${JSON.stringify(
				value
			)}.`
		);
		return false;
	}

	let valid = true;
	const { steps } = limits as Record<string, unknown>;
	if (steps !== undefined) {
		if (typeof steps !== "number" || !Number.isInteger(steps) || steps < 1) {
			diagnostics.errors.push(
				`"${field}" ${kind} "limits.steps" field must be a positive integer but got ${JSON.stringify(
					steps
				)}.`
			);
			valid = false;
		} else if (steps > 25_000) {
			diagnostics.warnings.push(
				`"${field}" has a step limit of ${steps}, which exceeds the production maximum of 25,000. This configuration may not work when deployed.`
			);
		}
	}
	validateAdditionalProperties(
		diagnostics,
		`${field}.limits`,
		Object.keys(limits),
		["steps"]
	);
	return valid;
}

/**
 * Check the optional `default_retention` setting of a Workflow binding or
 * export.
 */
function validateWorkflowDefaultRetention(
	diagnostics: Diagnostics,
	field: string,
	kind: string,
	value: Record<string, unknown>
): boolean {
	const { default_retention: defaultRetention } = value;
	if (defaultRetention === undefined) {
		return true;
	}
	if (
		typeof defaultRetention !== "object" ||
		defaultRetention === null ||
		Array.isArray(defaultRetention)
	) {
		diagnostics.errors.push(
			`"${field}" ${kind} should, optionally, have an object "default_retention" field but got ${JSON.stringify(
				value
			)}.`
		);
		return false;
	}

	let valid = true;
	const retention = defaultRetention as Record<string, unknown>;
	for (const key of ["success_retention", "error_retention"]) {
		if (
			retention[key] !== undefined &&
			!validateWorkflowRetentionValue(
				diagnostics,
				field,
				kind,
				key,
				retention[key]
			)
		) {
			valid = false;
		}
	}
	validateAdditionalProperties(
		diagnostics,
		`${field}.default_retention`,
		Object.keys(retention),
		["success_retention", "error_retention"]
	);
	return valid;
}

/**
 * Check the optional `concurrency` setting of a Workflow binding or export.
 */
function validateWorkflowConcurrency(
	diagnostics: Diagnostics,
	field: string,
	kind: string,
	value: Record<string, unknown>
): boolean {
	const { concurrency } = value;
	if (concurrency === undefined) {
		return true;
	}
	if (
		typeof concurrency !== "object" ||
		concurrency === null ||
		Array.isArray(concurrency)
	) {
		diagnostics.errors.push(
			`"${field}" ${kind} should, optionally, have an object "concurrency" field but got ${JSON.stringify(
				value
			)}.`
		);
		return false;
	}

	let valid = true;
	const { limit } = concurrency as Record<string, unknown>;
	if (
		limit !== undefined &&
		(typeof limit !== "number" || !Number.isInteger(limit) || limit < 1)
	) {
		diagnostics.errors.push(
			`"${field}" ${kind} "concurrency.limit" field must be a positive integer but got ${JSON.stringify(
				limit
			)}.`
		);
		valid = false;
	}
	validateAdditionalProperties(
		diagnostics,
		`${field}.concurrency`,
		Object.keys(concurrency),
		["limit"]
	);
	return valid;
}

/**
 * Check the optional `jurisdiction` setting of a Workflow binding or export.
 */
function validateWorkflowJurisdiction(
	diagnostics: Diagnostics,
	field: string,
	kind: string,
	value: Record<string, unknown>
): boolean {
	const { jurisdiction } = value;
	if (
		jurisdiction === undefined ||
		WORKFLOW_JURISDICTIONS.some((valid) => valid === jurisdiction)
	) {
		return true;
	}
	const validJurisdictions = new Intl.ListFormat("en-US", {
		type: "disjunction",
	}).format(WORKFLOW_JURISDICTIONS.map((valid) => JSON.stringify(valid)));
	diagnostics.errors.push(
		`"${field}" ${kind} "jurisdiction" field must be one of ${validJurisdictions}, but got ${JSON.stringify(
			jurisdiction
		)}.`
	);
	return false;
}

/**
 * Check that the given field is a valid "workflow" binding object.
 */
const validateWorkflowBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"workflows" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}

	let isValid = true;

	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isRequiredProperty(value, "name", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "name" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	} else if (!isValidWorkflowName(value.name)) {
		diagnostics.errors.push(
			`"${field}" binding "name" field is invalid. ${workflowNameFormatMessage}`
		);
		isValid = false;
	}

	if (!isRequiredProperty(value, "class_name", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "class_name" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isOptionalProperty(value, "script_name", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a string "script_name" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	const settings = value as Record<string, unknown>;
	isValid =
		validateWorkflowSchedules(diagnostics, field, "bindings", settings) &&
		isValid;
	isValid =
		validateWorkflowLimits(diagnostics, field, "bindings", settings) && isValid;
	isValid =
		validateWorkflowDefaultRetention(
			diagnostics,
			field,
			"bindings",
			settings
		) && isValid;
	isValid =
		validateWorkflowConcurrency(diagnostics, field, "bindings", settings) &&
		isValid;
	isValid =
		validateWorkflowJurisdiction(diagnostics, field, "bindings", settings) &&
		isValid;

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"name",
		"class_name",
		"script_name",
		"limits",
		"concurrency",
		"schedules",
		"default_retention",
		"jurisdiction",
	]);

	return isValid;
};

const validateCflogfwdrObject: (env: string) => ValidatorFn =
	(envName) => (diagnostics, field, value, topLevelEnv) => {
		//validate the bindings property first, as this also validates that it's an object, etc.
		const bindingsValidation = validateBindingsProperty(
			envName,
			validateCflogfwdrBinding
		);
		if (!bindingsValidation(diagnostics, field, value, topLevelEnv)) {
			return false;
		}

		const v = value as {
			bindings: [];
			schema: string | undefined;
		};

		if (v?.schema !== undefined) {
			// the user should not be using the old schema property, as we've migrated to unsafe.capnp.schema for consistency with the unsafe bindings
			diagnostics.errors.push(
				`"${field}" binding "schema" property has been replaced with the "unsafe.capnp" object, which expects a "base_path" and an array of "source_schemas" to compile, or a "compiled_schema" property.`
			);
			return false;
		}

		return true;
	};

const validateCflogfwdrBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`Expected "${field}" to be an object but got ${JSON.stringify(value)}`
		);
		return false;
	}

	let isValid = true;
	if (!isRequiredProperty(value, "name", "string")) {
		diagnostics.errors.push(`binding should have a string "name" field.`);
		isValid = false;
	}

	if (!isRequiredProperty(value, "destination", "string")) {
		diagnostics.errors.push(
			`binding should have a string "destination" field.`
		);
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"destination",
		"name",
	]);

	return isValid;
};

const validateAssetsConfig: ValidatorFn = (diagnostics, field, value) => {
	if (value === undefined) {
		return true;
	}

	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"${field}" should be an object, but got value ${JSON.stringify(
				field
			)} of type ${typeof value}`
		);
		return false;
	}

	let isValid = true;

	// ensure we validate all props before we show the validation errors
	// this way users have all the necessary info to fix all errors in one go
	isValid =
		validateOptionalProperty(
			diagnostics,
			field,
			"directory",
			(value as Assets).directory,
			"string"
		) && isValid;

	isValid =
		validateOptionalProperty(
			diagnostics,
			field,
			"binding",
			(value as Assets).binding,
			"string"
		) && isValid;

	isValid =
		validateOptionalProperty(
			diagnostics,
			field,
			"html_handling",
			(value as Assets).html_handling,
			"string",
			[
				"auto-trailing-slash",
				"force-trailing-slash",
				"drop-trailing-slash",
				"none",
			]
		) && isValid;

	isValid =
		validateOptionalProperty(
			diagnostics,
			field,
			"not_found_handling",
			(value as Assets).not_found_handling,
			"string",
			["single-page-application", "404-page", "none"]
		) && isValid;

	isValid =
		validateOptionalProperty(
			diagnostics,
			field,
			"base_path",
			(value as Assets).base_path,
			"string"
		) && isValid;

	if ((value as Assets).run_worker_first !== undefined) {
		if (typeof (value as Assets).run_worker_first === "boolean") {
			isValid =
				validateOptionalProperty(
					diagnostics,
					field,
					"run_worker_first",
					(value as Assets).run_worker_first,
					"boolean"
				) && isValid;
		} else if (Array.isArray((value as Assets).run_worker_first)) {
			isValid =
				validateOptionalTypedArray(
					diagnostics,
					"assets.run_worker_first",
					(value as Assets).run_worker_first,
					"string"
				) && isValid;
		} else {
			diagnostics.errors.push(
				`The field "${field}.run_worker_first" should be an array of strings or a boolean, but got ${JSON.stringify(
					(value as Assets).run_worker_first
				)}.`
			);
			isValid = false;
		}
	}
	isValid =
		validateAdditionalProperties(diagnostics, field, Object.keys(value), [
			"directory",
			"binding",
			"html_handling",
			"not_found_handling",
			"base_path",
			"run_worker_first",
		]) && isValid;

	return isValid;
};

const validateNamedSimpleBinding =
	(envName: string): ValidatorFn =>
	(diagnostics, field, value, config) => {
		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;

		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			diagnostics.errors.push(
				`The field "${fieldPath}" should be an object but got ${JSON.stringify(
					value
				)}.`
			);
			return false;
		}

		let isValid = true;
		if (!isRequiredProperty(value, "binding", "string")) {
			diagnostics.errors.push(`binding should have a string "binding" field.`);
			isValid = false;
		}

		if (!isRemoteValid(value, field, diagnostics)) {
			isValid = false;
		}

		validateAdditionalProperties(diagnostics, field, Object.keys(value), [
			"binding",
			"remote",
		]);

		return isValid;
	};

const validateImagesBinding =
	(envName: string): ValidatorFn =>
	(diagnostics, field, value, config) => {
		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;

		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			diagnostics.errors.push(
				`The field "${fieldPath}" should be an object but got ${JSON.stringify(
					value
				)}.`
			);
			return false;
		}

		const images = value as NonNullable<Config["images"]>;
		let isValid = true;

		if (
			images.binding === undefined &&
			images.url_transformations === undefined
		) {
			diagnostics.errors.push(
				`The field "${fieldPath}" should have a "binding" or "url_transformations" field.`
			);
			isValid = false;
		}

		isValid =
			validateOptionalProperty(
				diagnostics,
				fieldPath,
				"binding",
				images.binding,
				"string"
			) && isValid;

		if (!isRemoteValid(value, fieldPath, diagnostics)) {
			isValid = false;
		}

		if (images.url_transformations !== undefined) {
			isValid =
				validateImagesUrlTransformations(
					diagnostics,
					`${fieldPath}.url_transformations`,
					images.url_transformations
				) && isValid;
		}

		validateAdditionalProperties(diagnostics, fieldPath, Object.keys(value), [
			"binding",
			"remote",
			"url_transformations",
		]);

		return isValid;
	};

const MAX_IMAGES_ALLOWED_ORIGINS = 10;

const validateImagesAllowedOrigins = (
	diagnostics: Diagnostics,
	fieldPath: string,
	origins: string[]
): boolean => {
	if (origins.length === 0) {
		diagnostics.errors.push(
			`The field "${fieldPath}" should not be empty. Omit it to only allow images from the Worker's own zone.`
		);
		return false;
	}
	if (origins.includes("*") && origins.length > 1) {
		diagnostics.errors.push(
			`The field "${fieldPath}" cannot contain "*" alongside other origins. Use ["*"] on its own to allow any origin.`
		);
		return false;
	}
	if (origins.length > MAX_IMAGES_ALLOWED_ORIGINS) {
		diagnostics.errors.push(
			`The field "${fieldPath}" can contain at most ${MAX_IMAGES_ALLOWED_ORIGINS} origins, but got ${origins.length}.`
		);
		return false;
	}

	let isValid = true;
	for (const [i, origin] of origins.entries()) {
		if (origin === "") {
			diagnostics.errors.push(`"${fieldPath}[${i}]" should not be empty.`);
			isValid = false;
		} else if (/^https?:\/\//i.test(origin)) {
			diagnostics.errors.push(
				`"${fieldPath}[${i}]" should be a hostname without a protocol, e.g. ${JSON.stringify(
					origin.replace(/^https?:\/\//i, "")
				)} rather than ${JSON.stringify(origin)}.`
			);
			isValid = false;
		} else if (origin.includes(",")) {
			diagnostics.errors.push(
				`"${fieldPath}[${i}]" should not contain a comma, but got ${JSON.stringify(origin)}.`
			);
			isValid = false;
		}
	}
	return isValid;
};

const validateImagesUrlTransformations = (
	diagnostics: Diagnostics,
	fieldPath: string,
	value: unknown
): boolean => {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		diagnostics.errors.push(
			`The field "${fieldPath}" should be an object but got ${JSON.stringify(
				value
			)}.`
		);
		return false;
	}

	const { enabled, allowed_origins } = value as {
		enabled?: unknown;
		allowed_origins?: unknown;
	};

	let isValid = validateRequiredProperty(
		diagnostics,
		fieldPath,
		"enabled",
		enabled,
		"boolean"
	);

	if (allowed_origins !== undefined) {
		if (
			!validateTypedArray(
				diagnostics,
				`${fieldPath}.allowed_origins`,
				allowed_origins,
				"string"
			)
		) {
			isValid = false;
		} else {
			isValid =
				validateImagesAllowedOrigins(
					diagnostics,
					`${fieldPath}.allowed_origins`,
					allowed_origins as string[]
				) && isValid;
		}
	}

	validateAdditionalProperties(diagnostics, fieldPath, Object.keys(value), [
		"enabled",
		"allowed_origins",
	]);

	return isValid;
};

const validateAIBinding =
	(envName: string): ValidatorFn =>
	(diagnostics, field, value, config) => {
		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;

		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			diagnostics.errors.push(
				`The field "${fieldPath}" should be an object but got ${JSON.stringify(
					value
				)}.`
			);
			return false;
		}

		let isValid = true;
		if (!isRequiredProperty(value, "binding", "string")) {
			diagnostics.errors.push(`binding should have a string "binding" field.`);
			isValid = false;
		}

		if (!isRemoteValid(value, field, diagnostics)) {
			isValid = false;
		}

		return isValid;
	};

const validateVersionMetadataBinding =
	(envName: string): ValidatorFn =>
	(diagnostics, field, value, config) => {
		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;

		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			diagnostics.errors.push(
				`The field "${fieldPath}" should be an object but got ${JSON.stringify(
					value
				)}.`
			);
			return false;
		}

		let isValid = true;
		if (!isRequiredProperty(value, "binding", "string")) {
			diagnostics.errors.push(`binding should have a string "binding" field.`);
			isValid = false;
		}

		return isValid;
	};

/**
 * Check that the given field is a valid "unsafe" binding object.
 *
 * TODO: further validation of known unsafe bindings.
 */
const validateUnsafeBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`Expected ${field} to be an object but got ${JSON.stringify(value)}.`
		);
		return false;
	}

	let isValid = true;
	// Unsafe bindings must have a name and type.
	if (!isRequiredProperty(value, "name", "string")) {
		diagnostics.errors.push(`binding should have a string "name" field.`);
		isValid = false;
	}
	if (isRequiredProperty(value, "type", "string")) {
		const safeBindings = [
			"plain_text",
			"secret_text",
			"json",
			"wasm_module",
			"data_blob",
			"text_blob",
			"browser",
			"analytics",
			"ai",
			"ai_search_namespace",
			"ai_search",
			"agent_memory",
			"kv_namespace",
			"durable_object_namespace",
			"d1_database",
			"r2_bucket",
			"service",
			"logfwdr",
			"mtls_certificate",
			"pipeline",
			"k2",
			"worker_loader",
			"vpc_service",
			"flagship",
			"realtimekit",
			"vpc_network",
			"oidc_token",
			"federated_credential",
			"stream",
			"media",
			"otlp",
			"artifacts",
		];

		if (safeBindings.includes(value.type)) {
			diagnostics.warnings.push(
				`The binding type "${value.type}" is directly supported by wrangler.\n` +
					`Consider migrating this unsafe binding to a format for '${value.type}' bindings that is supported by wrangler for optimal support.\n` +
					"For more details, see https://developers.cloudflare.com/workers/cli-wrangler/configuration"
			);
		}

		if (
			value.type === "metadata" &&
			isRequiredProperty(value, "name", "string")
		) {
			diagnostics.warnings.push(
				"The deployment object in the metadata binding is now deprecated. " +
					"Please switch using the version_metadata binding for access to version specific fields: " +
					"https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata"
			);
		}
	} else {
		diagnostics.errors.push(`binding should have a string "type" field.`);
		isValid = false;
	}
	return isValid;
};

/**
 * Check that the given environment field is a valid array of bindings.
 */
const validateBindingArray =
	(envName: string, validateBinding: ValidatorFn): ValidatorFn =>
	(diagnostics, field, envValue, config) => {
		if (envValue === undefined) {
			return true;
		}

		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;
		if (!Array.isArray(envValue)) {
			diagnostics.errors.push(
				`The field "${fieldPath}" should be an array but got ${JSON.stringify(
					envValue
				)}.`
			);
			return false;
		}

		let isValid = true;
		for (let i = 0; i < envValue.length; i++) {
			isValid =
				validateBinding(
					diagnostics,
					`${fieldPath}[${i}]`,
					envValue[i],
					config
				) && isValid;
		}
		const configValue = config?.[field as keyof Environment] as {
			binding: unknown;
		}[];
		if (Array.isArray(configValue)) {
			const configBindingNames = configValue.map((value) => value.binding);
			// If there are no top level bindings then there is nothing to do here.
			if (configBindingNames.length > 0) {
				const envBindingNames = new Set(envValue.map((value) => value.binding));
				for (const configBindingName of configBindingNames) {
					if (!envBindingNames.has(configBindingName)) {
						diagnostics.warnings.push(
							`There is a ${field} binding with name "${configBindingName}" at the top level, but not on "env.${envName}".\n` +
								`This is not what you probably want, since "${field}" configuration is not inherited by environments.\n` +
								`Please add a binding for "${configBindingName}" to "env.${envName}.${field}.bindings".`
						);
					}
				}
			}
		}
		return isValid;
	};

/**
 * Validate a list of SSH public key entries, used by both `containers.authorized_keys`
 * and `containers.trusted_user_ca_keys`. Each check gates the next one, so a malformed
 * entry is reported as a configuration error rather than dereferenced.
 */
function validateSshPublicKeys(
	diagnostics: Diagnostics,
	field: string,
	value: unknown,
	nameRequired: boolean
): void {
	if (!Array.isArray(value)) {
		diagnostics.errors.push(`${field} must be an array`);
		return;
	}

	for (const [index, key] of value.entries()) {
		const fieldPath = `${field}[${index}]`;

		if (typeof key !== "object" || key === null || Array.isArray(key)) {
			diagnostics.errors.push(`${fieldPath} must be an object`);
			continue;
		}

		const hasValidName = nameRequired
			? isRequiredProperty(key, "name", "string")
			: isOptionalProperty(key, "name", "string");
		if (!hasValidName) {
			diagnostics.errors.push(`${fieldPath}.name must be a string`);
		}

		if (
			!isRequiredProperty<{ public_key: string }>(key, "public_key", "string")
		) {
			diagnostics.errors.push(`${fieldPath}.public_key must be a string`);
		} else if (!key.public_key.toLowerCase().startsWith("ssh-ed25519")) {
			diagnostics.errors.push(
				`${fieldPath}.public_key is an unsupported key type. Please provide an ED25519 public key.`
			);
		}
	}
}

/**
 * Validate a container SSH config object, as set by `containers.ssh` or the
 * deprecated `containers.wrangler_ssh`.
 */
function validateContainerSshConfig(
	diagnostics: Diagnostics,
	field: string,
	value: unknown
): void {
	const sshConfig = typeof value === "object" && value !== null ? value : {};

	if (
		!isRequiredProperty<{ enabled: boolean }>(sshConfig, "enabled", "boolean")
	) {
		diagnostics.errors.push(`${field}.enabled must be a boolean`);
	}

	const port = "port" in sshConfig ? sshConfig.port : undefined;
	if (
		!isOptionalProperty<{ port: number }>(sshConfig, "port", "number") ||
		(typeof port === "number" &&
			(!Number.isInteger(port) || port < 1 || port > 65535))
	) {
		diagnostics.errors.push(
			`${field}.port must be a number between 1 and 65535 inclusive`
		);
	}
}

/**
 * Validate `previews.containers`. Mirrors `validateContainerApp`, but rejects
 * the application name outright. Every preview container is named at deploy
 * time from the resolved worker name, preview slug, and class name, so that
 * two previews of the same Worker cannot claim one name.
 *
 * Default-name generation is therefore switched off here. The resolved worker
 * name is not known until deploy time, so requiring a name during validation
 * would reject a config that omits the top-level `name` and supplies it with
 * `--worker-name` instead.
 */
function validatePreviewsContainers(
	envName: string,
	configPath: string | undefined
): ValidatorFn {
	const innerValidator = validateContainerApp(envName, undefined, configPath, {
		generateDefaultName: false,
	});
	return (diagnostics, field, value, config) => {
		if (Array.isArray(value)) {
			const durableObjectPolicyFields = [...value.entries()]
				.filter(
					([, entry]) =>
						entry &&
						typeof entry === "object" &&
						entry.scheduling_policy === "durable_object"
				)
				.map(([index]) => `"${field}[${index}].scheduling_policy"`);
			if (durableObjectPolicyFields.length > 0) {
				diagnostics.errors.push(
					`${durableObjectPolicyFields.join(", ")} cannot be "durable_object". Durable Object-managed Containers are configured only in the top-level "containers" array.`
				);
				return false;
			}

			const nameFields = [...value.entries()]
				.filter(
					([, entry]) => entry && typeof entry === "object" && "name" in entry
				)
				.map(([index]) => `"${field}[${index}].name"`);
			if (nameFields.length > 0) {
				diagnostics.errors.push(
					`${nameFields.join(", ")} cannot be set. A preview container's application name is generated from the worker name, preview slug, and Durable Object class name, so that separate previews of the same Worker do not collide. Remove it and identify the container with "class_name".`
				);
				return false;
			}
			// A Durable Object class is backed by at most one container
			// application, so two entries for the same class are ambiguous.
			const seenClasses = new Set<string>();
			const duplicateClasses = new Set<string>();
			for (const entry of value) {
				if (!entry || typeof entry !== "object") {
					continue;
				}
				if (typeof entry.class_name === "string") {
					if (seenClasses.has(entry.class_name)) {
						duplicateClasses.add(entry.class_name);
					}
					seenClasses.add(entry.class_name);
				}
			}
			if (duplicateClasses.size > 0) {
				const classList = [...duplicateClasses]
					.map((className) => `"${className}"`)
					.join(", ");
				diagnostics.errors.push(
					`"${field}" declares more than one container for the Durable Object class ${classList}; each Durable Object class may appear at most once.`
				);
				return false;
			}
		}
		return innerValidator(diagnostics, field, value, config);
	};
}

function validateDurableObjectContainerImages(
	diagnostics: Diagnostics,
	field: string,
	images: unknown,
	complianceConfig: ComplianceConfig | undefined
): boolean {
	if (images === undefined) {
		return true;
	}

	if (
		typeof images !== "object" ||
		images === null ||
		Array.isArray(images) ||
		Object.keys(images).length === 0
	) {
		diagnostics.errors.push(
			`"${field}" must be a non-empty object when present.`
		);
		return false;
	}

	let valid = true;
	const entries = Object.entries(images);
	if (entries.length > 100) {
		diagnostics.errors.push(`"${field}" must contain at most 100 images.`);
		valid = false;
	}

	for (const [imageName, imageValue] of entries) {
		const imageField = `${field}.${imageName}`;
		if (imageName.length === 0 || imageName.length > 128) {
			diagnostics.errors.push(
				`"${field}" image names must be between 1 and 128 characters.`
			);
			valid = false;
		}
		if (
			typeof imageValue !== "object" ||
			imageValue === null ||
			Array.isArray(imageValue)
		) {
			diagnostics.errors.push(
				`"${imageField}" must be an object with either a "dockerfile" or "image" field.`
			);
			valid = false;
			continue;
		}

		const image = imageValue as Record<string, unknown>;
		const hasDockerfile = image.dockerfile !== undefined;
		const hasImage = image.image !== undefined;
		if (hasDockerfile === hasImage) {
			diagnostics.errors.push(
				`"${imageField}" must specify exactly one of "dockerfile" or "image".`
			);
			valid = false;
		}
		if (
			hasDockerfile &&
			(typeof image.dockerfile !== "string" || image.dockerfile.length === 0)
		) {
			diagnostics.errors.push(
				`"${imageField}.dockerfile" must be a non-empty string.`
			);
			valid = false;
		}
		if (
			hasImage &&
			(typeof image.image !== "string" || image.image.length === 0)
		) {
			diagnostics.errors.push(
				`"${imageField}.image" must be a non-empty string.`
			);
			valid = false;
		}
		const jurisdictions = validateDurableObjectContainerImageJurisdictions(
			diagnostics,
			`${imageField}.jurisdictions`,
			image.jurisdictions,
			complianceConfig
		);
		if (jurisdictions === false) {
			valid = false;
		}
		if (
			typeof image.image === "string" &&
			image.image.length > 0 &&
			jurisdictions !== false &&
			!validateDurableObjectContainerPrebuiltImage(
				diagnostics,
				`${imageField}.image`,
				image.image,
				jurisdictions,
				complianceConfig
			)
		) {
			valid = false;
		}

		const isDockerfileBuild = hasDockerfile && !hasImage;
		if (isDockerfileBuild) {
			if (
				image.build_context !== undefined &&
				(typeof image.build_context !== "string" ||
					image.build_context.length === 0)
			) {
				diagnostics.errors.push(
					`"${imageField}.build_context" must be a non-empty string.`
				);
				valid = false;
			}
			if (
				image.build_vars !== undefined &&
				(typeof image.build_vars !== "object" ||
					image.build_vars === null ||
					Array.isArray(image.build_vars) ||
					Object.values(image.build_vars).some(
						(value) => typeof value !== "string"
					))
			) {
				diagnostics.errors.push(
					`"${imageField}.build_vars" must be an object with string values.`
				);
				valid = false;
			}
		}

		const unsupportedFields = Object.keys(image).filter(
			(property) =>
				property !== "dockerfile" &&
				property !== "image" &&
				property !== "jurisdictions" &&
				!(
					isDockerfileBuild &&
					(property === "build_context" || property === "build_vars")
				)
		);
		if (unsupportedFields.length > 0) {
			diagnostics.errors.push(
				`Unexpected fields found in ${imageField} field: ${unsupportedFields
					.map((property) => `"${property}"`)
					.join(", ")}`
			);
			valid = false;
		}
	}

	return valid;
}

/**
 * Check a Durable Object-managed Container image's optional `jurisdictions`.
 *
 * @returns The valid jurisdictions (or `undefined` when omitted), or `false`
 * after reporting an error.
 */
function validateDurableObjectContainerImageJurisdictions(
	diagnostics: Diagnostics,
	field: string,
	value: unknown,
	complianceConfig: ComplianceConfig | undefined
): string[] | undefined | false {
	if (value === undefined) {
		return undefined;
	}
	// FedRAMP High credentials can't reach the other jurisdictions' registries.
	if (
		getCloudflareComplianceRegion(complianceConfig ?? {}) === "fedramp_high"
	) {
		diagnostics.errors.push(
			`"${field}" isn't supported in the FedRAMP High compliance region, where images use ${getCloudflareContainerRegistry(complianceConfig)}.`
		);
		return false;
	}
	// Staging has no jurisdictional registries yet.
	if (getCloudflareApiEnvironmentFromEnv() === "staging") {
		diagnostics.errors.push(`"${field}" cannot be used in staging yet.`);
		return false;
	}
	if (
		!Array.isArray(value) ||
		value.length === 0 ||
		!value.every((jurisdiction) =>
			DURABLE_OBJECT_CONTAINER_IMAGE_JURISDICTIONS.some(
				(valid) => valid === jurisdiction
			)
		)
	) {
		diagnostics.errors.push(
			`"${field}" must be a non-empty array of jurisdictions. Supported jurisdictions: ${DURABLE_OBJECT_CONTAINER_IMAGE_JURISDICTIONS.map((jurisdiction) => `"${jurisdiction}"`).join(", ")}.`
		);
		return false;
	}
	if (new Set(value).size !== value.length) {
		diagnostics.errors.push(
			`"${field}" must not list a jurisdiction more than once.`
		);
		return false;
	}
	return value;
}

/**
 * Check a Durable Object-managed Container's prebuilt image reference. It must
 * be digest-pinned, and either have no registry host or be in one of the
 * registries of the image's `jurisdictions`. Without `jurisdictions`, it may be
 * in any managed registry.
 *
 * @returns Whether the reference is valid; errors are added to `diagnostics`.
 */
function validateDurableObjectContainerPrebuiltImage(
	diagnostics: Diagnostics,
	field: string,
	image: string,
	jurisdictions: string[] | undefined,
	complianceConfig: ComplianceConfig | undefined
): boolean {
	const registryConfigs = getContainerImageRegistryConfigs(
		complianceConfig ?? {},
		jurisdictions
	);
	const registries = registryConfigs.map((registryConfig) =>
		getCloudflareContainerRegistry(registryConfig)
	);
	const allowedRegistries =
		jurisdictions === undefined
			? getCloudflareContainerRegistries(complianceConfig)
			: registries;
	const { registry, path: reference } = splitContainerImageRegistry(image);
	// Require an account/repository path and an immutable SHA-256 digest.
	const isDigestReference =
		/^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)+@sha256:[a-f0-9]{64}$/.test(
			reference
		);
	if (
		isDigestReference &&
		(registry === undefined || allowedRegistries.includes(registry))
	) {
		return true;
	}

	const [onlyRegistryConfig] = registryConfigs;
	if (registryConfigs.length === 1 && onlyRegistryConfig !== undefined) {
		const [onlyRegistry] = registries;
		const registryReason =
			onlyRegistry === getCloudflareContainerRegistry(complianceConfig)
				? ""
				: ` Images in the "${onlyRegistryConfig.jurisdiction}" jurisdiction use the ${onlyRegistry} registry.`;
		diagnostics.errors.push(
			`"${field}" must be a digest-pinned image in the managed registry, in the form "${onlyRegistry}/<account-id>/<repository>@sha256:<64 lowercase hex characters>".${registryReason}`
		);
	} else {
		diagnostics.errors.push(
			`"${field}" must be a digest-pinned image in one of the managed registries of its jurisdictions (${registries.join(", ")}), in the form "<registry>/<account-id>/<repository>@sha256:<64 lowercase hex characters>", or without a registry host, in the form "<account-id>/<repository>@sha256:<64 lowercase hex characters>".`
		);
	}
	return false;
}

function validateDurableObjectContainerUnsafe(
	diagnostics: Diagnostics,
	field: string,
	value: unknown
): void {
	if (value === undefined) {
		return;
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		diagnostics.errors.push(`"${field}" should be an object.`);
		return;
	}
	const unsafe = value as Record<string, unknown>;
	const configuration = unsafe.configuration;
	if (
		Object.keys(unsafe).some((key) => key !== "configuration") ||
		(configuration !== undefined &&
			(typeof configuration !== "object" ||
				configuration === null ||
				Array.isArray(configuration) ||
				Object.keys(configuration).some((key) => key !== "experimental_flags")))
	) {
		diagnostics.errors.push(
			`Only "${field}.configuration.experimental_flags" is supported for Durable Object-managed Containers.`
		);
		return;
	}
	if (configuration !== undefined) {
		const flags = (configuration as Record<string, unknown>).experimental_flags;
		if (
			flags !== undefined &&
			(!Array.isArray(flags) || flags.some((flag) => typeof flag !== "string"))
		) {
			diagnostics.errors.push(
				`"${field}.configuration.experimental_flags" should be an array of strings.`
			);
		}
	}
}

function validateContainerApp(
	envName: string,
	topLevelName: string | undefined,
	configPath: string | undefined,
	options: {
		generateDefaultName?: boolean;
		complianceConfig?: ComplianceConfig;
	} = {}
): ValidatorFn {
	const { generateDefaultName = true } = options;
	return (diagnostics, field, value, config) => {
		if (!value) {
			return true;
		}

		if (!Array.isArray(value)) {
			diagnostics.errors.push(
				`"containers" field should be an array, but got ${JSON.stringify(value)}`
			);
			return false;
		}

		for (const containerAppOptional of value) {
			const isDurableObjectManaged =
				containerAppOptional.scheduling_policy === "durable_object";
			const hasValidDurableObjectClassName =
				typeof containerAppOptional.class_name === "string" &&
				containerAppOptional.class_name.length > 0;

			validateOptionalProperty(
				diagnostics,
				field,
				"class_name",
				containerAppOptional.class_name,
				"string"
			);
			if (isDurableObjectManaged && containerAppOptional.class_name === "") {
				diagnostics.errors.push(
					`"containers.class_name" must be a non-empty string when specified for a Durable Object-managed Container.`
				);
			}

			validateOptionalProperty(
				diagnostics,
				field,
				"name",
				containerAppOptional.name,
				"string"
			);

			// try and add a default name
			if (
				generateDefaultName &&
				!containerAppOptional.name &&
				(!isDurableObjectManaged ||
					containerAppOptional.class_name === undefined ||
					hasValidDurableObjectClassName)
			) {
				// The default name is derived from the class name, so without one there
				// is nothing to derive it from. Such a container must be linked to a
				// Durable Object from the `exports` side, which references it by name.
				if (containerAppOptional.class_name === undefined) {
					diagnostics.errors.push(
						`"containers.name" is required when "containers.class_name" is not defined, because there is no class name to derive a default name from. Either name this container and reference it from a Durable Object's \`exports\` entry, or set "containers.class_name".`
					);
				} else if (!topLevelName) {
					diagnostics.errors.push(
						`Must have either a top level "name" and "containers.class_name" field defined, or have field "containers.name" defined.`
					);
				} else {
					// if there is worker name defined but no name for this container app default to:
					// worker_name-class_name[-envName].
					let name = `${topLevelName}-${containerAppOptional.class_name}`;
					// config is undefined when we are at the top level instead of in a named env
					// If we are in a named env, append it to the generated name
					// so that users can re-use container definitions between different envs without issue.
					name += config === undefined ? "" : `-${envName}`;
					containerAppOptional.name = name.toLowerCase().replace(/ /g, "-");
				}
			}

			if (isDurableObjectManaged) {
				validateDurableObjectContainerImages(
					diagnostics,
					`${field}.images`,
					containerAppOptional.images,
					options.complianceConfig
				);
				validateContainerObservability(
					diagnostics,
					`${field}.observability`,
					containerAppOptional.observability,
					config
				);
				if (
					containerAppOptional.observability?.target_instance_count !==
						undefined ||
					containerAppOptional.observability?.target_instance_percentage !==
						undefined
				) {
					diagnostics.errors.push(
						`"${field}.observability" only supports enabling or disabling logs for Durable Object-managed Containers; instance targeting is not supported.`
					);
				}
				validateDurableObjectContainerUnsafe(
					diagnostics,
					`${field}.unsafe`,
					containerAppOptional.unsafe
				);
				const unsupportedFields = Object.keys(containerAppOptional).filter(
					(key) =>
						![
							"name",
							"class_name",
							"scheduling_policy",
							"images",
							"observability",
							"ssh",
							"authorized_keys",
							"unsafe",
						].includes(key)
				);
				if (unsupportedFields.length > 0) {
					diagnostics.errors.push(
						`Unsupported fields for Durable Object-managed Containers in ${field}: ${unsupportedFields.map((key) => `"${key}"`).join(",")}. Only "name", "class_name", "scheduling_policy", "images", "observability", "ssh", "authorized_keys", and restricted "unsafe" settings are supported.`
					);
				}
				// Unlike other containers, `ssh` is not renamed to `wrangler_ssh` here, so
				// normalized config (e.g. the Vite plugin's output config) still validates.
				if ("ssh" in containerAppOptional) {
					validateContainerSshConfig(
						diagnostics,
						`${field}.ssh`,
						containerAppOptional.ssh
					);
				}
				if ("authorized_keys" in containerAppOptional) {
					validateSshPublicKeys(
						diagnostics,
						`${field}.authorized_keys`,
						containerAppOptional.authorized_keys,
						true
					);
				}
				continue;
			}

			if (
				!containerAppOptional.configuration?.image &&
				!containerAppOptional.image
			) {
				diagnostics.errors.push(
					`"containers.image" field must be defined for each container app. This should be the path to your Dockerfile or an image URI pointing to the Cloudflare registry.`
				);
			}

			if ("configuration" in containerAppOptional) {
				diagnostics.warnings.push(
					`"containers.configuration" is deprecated. Use top level "containers" fields instead. "configuration.image" should be "image", limits should be set via "instance_type".`
				);
				if (
					typeof containerAppOptional.configuration !== "object" ||
					containerAppOptional.configuration === null ||
					Array.isArray(containerAppOptional.configuration)
				) {
					diagnostics.errors.push(
						`"containers.configuration" should be an object`
					);
				} else if (
					containerAppOptional.instance_type &&
					(containerAppOptional.configuration.disk !== undefined ||
						containerAppOptional.configuration.vcpu !== undefined ||
						containerAppOptional.configuration.memory_mib !== undefined)
				) {
					diagnostics.errors.push(
						`Cannot set custom limits via "containers.configuration" and use preset "instance_type" limits at the same time.`
					);
				}
			}

			validateOptionalProperty(
				diagnostics,
				field,
				"image_build_context",
				containerAppOptional.image_build_context,
				"string"
			);
			// make sure both image fields is always set, because cloudchamber apply requires one and containers the other :(
			let resolvedImage =
				containerAppOptional.image ?? containerAppOptional.configuration?.image;
			let resolvedBuildContextPath: string | undefined = undefined;
			try {
				if (isDockerfile(resolvedImage, configPath)) {
					const baseDir = configPath ? path.dirname(configPath) : process.cwd();

					resolvedImage = path.resolve(baseDir, resolvedImage);
					resolvedBuildContextPath = containerAppOptional.image_build_context
						? path.resolve(baseDir, containerAppOptional.image_build_context)
						: path.dirname(resolvedImage);
				}
			} catch (err) {
				if (err instanceof Error && err.message) {
					diagnostics.errors.push(err.message);
				} else {
					throw err;
				}
			}
			containerAppOptional.image = resolvedImage;
			containerAppOptional.image_build_context = resolvedBuildContextPath;

			// Validate rollout related configuration
			if (containerAppOptional.rollout_step_percentage !== undefined) {
				const rolloutStep = containerAppOptional.rollout_step_percentage;

				if (typeof rolloutStep === "number") {
					// If it's a number, it must be one of the allowed values
					const allowedSingleValues = [5, 10, 20, 25, 50, 100];
					if (!allowedSingleValues.includes(rolloutStep)) {
						diagnostics.errors.push(
							`"containers.rollout_step_percentage" must be one of [5, 10, 20, 25, 50, 100], but got ${rolloutStep}`
						);
					}
				} else if (Array.isArray(rolloutStep)) {
					// If it's an array, validate each step and ensure they sum to 100
					const nonNumber: unknown[] = [];
					const outOfRange: number[] = [];
					let index = 0;
					let ascending = true;
					for (const step of rolloutStep) {
						if (typeof step !== "number") {
							nonNumber.push(step);
						} else {
							if (step < 10 || step > 100) {
								outOfRange.push(step);
							}

							if (ascending && index > 0 && step < rolloutStep[index - 1]) {
								diagnostics.errors.push(
									`"containers.rollout_step_percentage" array elements must be in ascending order, but got "${rolloutStep}"`
								);
								ascending = false;
							}
							if (index === rolloutStep.length - 1 && step !== 100) {
								diagnostics.errors.push(
									`The final step in "containers.rollout_step_percentage" must be 100, but got "${step}"`
								);
							}
							index++;
						}
					}

					if (nonNumber.length) {
						diagnostics.errors.push(
							`"containers.rollout_step_percentage" array elements must be numbers, but got "${nonNumber.join(", ")}"`
						);
					}
					if (outOfRange.length) {
						diagnostics.errors.push(
							`"containers.rollout_step_percentage" array elements must be between 10 and 100, but got "${outOfRange.join(", ")}"`
						);
					}
				} else {
					diagnostics.errors.push(
						`"containers.rollout_step_percentage" must be a number or array of numbers, but got "${rolloutStep}"`
					);
				}
			}
			validateOptionalProperty(
				diagnostics,
				field,
				"rollout_kind",
				containerAppOptional.rollout_kind,
				"string",
				["full_auto", "full_manual", "none"]
			);

			if (
				!isOptionalProperty(
					containerAppOptional,
					"rollout_active_grace_period",
					"number"
				) ||
				containerAppOptional.rollout_active_grace_period < 0
			) {
				diagnostics.errors.push(
					`"containers.rollout_active_grace_period" field should be a positive number but got "${containerAppOptional.rollout_active_grace_period}"`
				);
			}
			validateOptionalProperty(
				diagnostics,
				field,
				"max_instances",
				containerAppOptional.max_instances,
				"number"
			);
			if (
				containerAppOptional.max_instances !== undefined &&
				containerAppOptional.max_instances < 0
			) {
				diagnostics.errors.push(
					`"containers.max_instances" field should be a positive number, but got ${containerAppOptional.max_instances}`
				);
			}

			// Validate rollout steps vs max_instances
			if (
				containerAppOptional.rollout_step_percentage !== undefined &&
				containerAppOptional.max_instances !== undefined &&
				Array.isArray(containerAppOptional.rollout_step_percentage)
			) {
				const rolloutStepsCount =
					containerAppOptional.rollout_step_percentage.length;
				if (rolloutStepsCount > containerAppOptional.max_instances) {
					diagnostics.errors.push(
						`"containers.rollout_step_percentage" cannot have more steps (${rolloutStepsCount}) than "max_instances" (${containerAppOptional.max_instances})`
					);
				}
			}

			validateOptionalProperty(
				diagnostics,
				field,
				"image_vars",
				containerAppOptional.image_vars,
				"object"
			);
			validateContainerObservability(
				diagnostics,
				`${field}.observability`,
				containerAppOptional.observability,
				config
			);
			validateOptionalProperty(
				diagnostics,
				field,
				"scheduling_policy",
				containerAppOptional.scheduling_policy,
				"string",
				["regional", "moon", "default"]
			);

			// Add deprecation warnings for legacy fields
			if ("instances" in containerAppOptional) {
				diagnostics.warnings.push(
					`"containers.instances" is deprecated. Use "containers.max_instances" instead.`
				);
			}
			if ("durable_objects" in containerAppOptional) {
				diagnostics.warnings.push(
					`"containers.durable_objects" is deprecated. Use the "class_name" field instead.`
				);
			}
			if ("wrangler_ssh" in containerAppOptional) {
				diagnostics.warnings.push(
					`"containers.wrangler_ssh" is deprecated. Use "containers.ssh" instead.`
				);
			}

			// unsafe.containers
			if ("unsafe" in containerAppOptional) {
				if (
					(containerAppOptional.unsafe &&
						typeof containerAppOptional.unsafe !== "object") ||
					Array.isArray(containerAppOptional.unsafe)
				) {
					diagnostics.errors.push(
						`The field "containers.unsafe" should be an object but got ${JSON.stringify(
							typeof containerAppOptional.unsafe
						)}.`
					);
				}
			}

			validateAdditionalProperties(
				diagnostics,
				field,
				Object.keys(containerAppOptional),
				[
					"name",
					"instances",
					"max_instances",
					"image",
					"image_build_context",
					"image_vars",
					"observability",
					"class_name",
					"scheduling_policy",
					"instance_type",
					"ssh",
					"wrangler_ssh",
					"authorized_keys",
					"trusted_user_ca_keys",
					"configuration",
					"constraints",
					"affinities",
					"rollout_step_percentage",
					"rollout_kind",
					"durable_objects",
					"rollout_active_grace_period",
					"unsafe",
				]
			);
			if (
				typeof containerAppOptional.configuration === "object" &&
				containerAppOptional.configuration !== null &&
				!Array.isArray(containerAppOptional.configuration)
			) {
				validateAdditionalProperties(
					diagnostics,
					`${field}.configuration`,
					Object.keys(containerAppOptional.configuration),
					["image", "secrets", "labels", "disk", "vcpu", "memory_mib"]
				);
			}

			if ("ssh" in containerAppOptional) {
				validateContainerSshConfig(
					diagnostics,
					`${field}.ssh`,
					containerAppOptional.ssh
				);
				// The Containers API calls this field `wrangler_ssh`.
				containerAppOptional.wrangler_ssh = containerAppOptional.ssh;
				delete containerAppOptional.ssh;
			} else if ("wrangler_ssh" in containerAppOptional) {
				validateContainerSshConfig(
					diagnostics,
					`${field}.wrangler_ssh`,
					containerAppOptional.wrangler_ssh
				);
			}

			if ("authorized_keys" in containerAppOptional) {
				validateSshPublicKeys(
					diagnostics,
					`${field}.authorized_keys`,
					containerAppOptional.authorized_keys,
					true
				);
			}

			if ("trusted_user_ca_keys" in containerAppOptional) {
				validateSshPublicKeys(
					diagnostics,
					`${field}.trusted_user_ca_keys`,
					containerAppOptional.trusted_user_ca_keys,
					false
				);
			}

			if (
				validateOptionalProperty(
					diagnostics,
					field,
					"constraints",
					containerAppOptional.constraints,
					"object"
				) &&
				containerAppOptional.constraints
			) {
				const constraints = containerAppOptional.constraints;
				if ("tier" in constraints) {
					diagnostics.warnings.push(
						`"constraints.tier" has been deprecated in favor of "constraints.tiers". Please update your configuration to use "constraints.tiers" instead.`
					);

					if ("tiers" in constraints) {
						diagnostics.errors.push(
							`${field}.constraints.tier and ${field}.constraints.tiers cannot both be set`
						);
					}
				}
				validateOptionalTypedArray(
					diagnostics,
					`${field}.constraints.tiers`,
					constraints.tiers,
					"number"
				);
				validateOptionalProperty(
					diagnostics,
					`${field}.constraints`,
					"jurisdiction",
					constraints.jurisdiction,
					"string"
				);
				if (
					constraints.jurisdiction &&
					!["eu", "fedramp", "us"].includes(constraints.jurisdiction)
				) {
					diagnostics.errors.push(
						`${field}.constraints.jurisdiction must be one of: "eu", "fedramp", "us"`
					);
				}
				if (
					validateOptionalTypedArray(
						diagnostics,
						`${field}.constraints.regions`,
						constraints.regions,
						"string"
					) &&
					constraints.regions &&
					Array.isArray(constraints.regions)
				) {
					const validRegions = [
						"ENAM",
						"WNAM",
						"EEUR",
						"WEUR",
						"APAC",
						"SAM",
						"ME",
						"OC",
						"AFR",
					];
					for (const region of constraints.regions) {
						if (
							typeof region === "string" &&
							!validRegions.includes(region.toUpperCase())
						) {
							diagnostics.errors.push(
								`${field}.constraints.regions contains invalid region "${region}". Valid regions are: ${validRegions.join(", ")}`
							);
						}
					}
				}
			}

			// Instance Type validation: When present, the instance type should be either (1) a string
			// representing a predefined instance type or (2) an object that optionally defines vcpu,
			// memory, and disk.
			//
			// If an instance type is not set, a 'lite' instance type will be used. If a custom instance
			// type doesn't set a value, that value will default to the corresponding value in a 'dev'
			// instance type
			if (typeof containerAppOptional.instance_type === "string") {
				// validate named instance type
				validateOptionalProperty(
					diagnostics,
					field,
					"instance_type",
					containerAppOptional.instance_type,
					"string",
					ALLOWED_INSTANCE_TYPES
				);
				if (containerAppOptional.instance_type === "dev") {
					diagnostics.warnings.push(
						`The "dev" instance_type has been renamed to "lite" and will be removed in a subsequent version. Please update your configuration to use "lite" instead.`
					);
				}
				if (containerAppOptional.instance_type === "standard") {
					diagnostics.warnings.push(
						`The "standard" instance_type has been renamed to "standard-1" and will be removed in a subsequent version. Please update your configuration to use "standard-1" instead.`
					);
				}
			} else if (
				validateOptionalProperty(
					diagnostics,
					field,
					"instance_type",
					containerAppOptional.instance_type,
					"object"
				) &&
				containerAppOptional.instance_type
			) {
				// validate custom instance type
				const instanceTypeProperties = ["vcpu", "memory_mib", "disk_mb"];
				instanceTypeProperties.forEach((key) => {
					if (
						!isOptionalProperty(
							containerAppOptional.instance_type,
							key,
							"number"
						)
					) {
						diagnostics.errors.push(
							`"containers.instance_type.${key}", when present, should be a number.`
						);
					}
				});
				validateAdditionalProperties(
					diagnostics,
					`${field}.instance_type`,
					Object.keys(containerAppOptional.instance_type),
					instanceTypeProperties
				);
			}
		}

		if (diagnostics.errors.length > 0) {
			return false;
		}

		return true;
	};
}

const validateCloudchamberConfig: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		diagnostics.errors.push(
			`"cloudchamber" should be an object, but got ${JSON.stringify(value)}`
		);
		return false;
	}

	const optionalAttrsByType = {
		string: ["memory", "image", "location"],
		boolean: ["ipv4"],
		number: ["vcpu"],
	};

	let isValid = true;
	Object.entries(optionalAttrsByType).forEach(([attrType, attrNames]) => {
		attrNames.forEach((key) => {
			if (!isOptionalProperty(value, key, attrType as TypeofType)) {
				diagnostics.errors.push(
					`"${field}" bindings should, optionally, have a ${attrType} "${key}" field but got ${JSON.stringify(
						value
					)}.`
				);
				isValid = false;
			}
		});
	});

	if ("instance_type" in value && value.instance_type !== undefined) {
		if (
			typeof value.instance_type !== "string" ||
			!ALLOWED_INSTANCE_TYPES.includes(value.instance_type)
		) {
			diagnostics.errors.push(
				`"instance_type" should be one of 'lite', 'basic', 'standard-1', 'standard-2', 'standard-3', or 'standard-4', but got ${value.instance_type}`
			);
		}

		if (
			("memory" in value && value.memory !== undefined) ||
			("vcpu" in value && value.vcpu !== undefined)
		) {
			diagnostics.errors.push(
				`"${field}" configuration should not set either "memory" or "vcpu" with "instance_type"`
			);
		}
	}

	return isValid;
};

const validateKVBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"kv_namespaces" bindings should be objects, but got ${JSON.stringify(
				value
			)}`
		);
		return false;
	}
	let isValid = true;
	// KV bindings must have a binding and id.
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (
		!isOptionalProperty(value, "id", "string") ||
		(value.id !== undefined && value.id.length === 0)
	) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isOptionalProperty(value, "preview_id", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a string "preview_id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"id",
		"preview_id",
		"remote",
	]);

	return isValid;
};

const validateSendEmailBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"send_email" bindings should be objects, but got ${JSON.stringify(
				value
			)}`
		);
		return false;
	}
	let isValid = true;
	// send email bindings must have a name.
	if (!isRequiredProperty(value, "name", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "name" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isOptionalProperty(value, "destination_address", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a string "destination_address" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isOptionalProperty(value, "allowed_destination_addresses", "object")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a []string "allowed_destination_addresses" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isOptionalProperty(value, "allowed_sender_addresses", "object")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a []string "allowed_sender_addresses" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (
		"destination_address" in value &&
		"allowed_destination_addresses" in value
	) {
		diagnostics.errors.push(
			`"${field}" bindings should have either a "destination_address" or "allowed_destination_addresses" field, but not both.`
		);
		isValid = false;
	}

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"allowed_sender_addresses",
		"allowed_destination_addresses",
		"destination_address",
		"name",
		"binding",
		"remote",
	]);

	return isValid;
};

const validateQueueBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"queue" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}

	if (
		!validateAdditionalProperties(diagnostics, field, Object.keys(value), [
			"binding",
			"queue",
			"delivery_delay",
			"remote",
		])
	) {
		return false;
	}

	// Queue bindings must have a binding. The queue can be provisioned at deploy time.
	let isValid = true;
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (
		!isOptionalProperty(value, "queue", "string") ||
		(hasProperty(value, "queue") && value.queue === "")
	) {
		diagnostics.errors.push(
			`"${field}" bindings should optionally have a non-empty string "queue" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	const options: {
		key: string;
		type: "number" | "string" | "boolean";
	}[] = [{ key: "delivery_delay", type: "number" }];
	for (const optionalOpt of options) {
		if (!isOptionalProperty(value, optionalOpt.key, optionalOpt.type)) {
			diagnostics.errors.push(
				`"${field}" should, optionally, have a ${optionalOpt.type} "${
					optionalOpt.key
				}" field but got ${JSON.stringify(value)}.`
			);
			isValid = false;
		}
	}

	// Warn if delivery_delay is set, as it is deprecated and has no effect
	if (
		hasProperty(value, "delivery_delay") &&
		value.delivery_delay !== undefined
	) {
		diagnostics.warnings.push(
			`The "delivery_delay" field in "${field}" is deprecated and has no effect. ` +
				`Queue-level settings should be configured using "wrangler queues update" instead. ` +
				`This setting will be removed in a future version.`
		);
	}

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	return isValid;
};

const validateR2Binding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"r2_buckets" bindings should be objects, but got ${JSON.stringify(
				value
			)}`
		);
		return false;
	}
	let isValid = true;
	// R2 bindings must have a binding and bucket_name.
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (
		!isOptionalProperty(value, "bucket_name", "string") ||
		(value.bucket_name !== undefined && value.bucket_name.length === 0)
	) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "bucket_name" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (
		isValid &&
		hasProperty(value, "bucket_name") &&
		!isValidR2BucketName(value.bucket_name)
	) {
		diagnostics.errors.push(
			`${field}.bucket_name=${JSON.stringify(value.bucket_name)} is invalid. ${bucketFormatMessage}`
		);
		isValid = false;
	}

	if (!isOptionalProperty(value, "preview_bucket_name", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a string "preview_bucket_name" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (
		isValid &&
		hasProperty(value, "preview_bucket_name") &&
		!isValidR2BucketName(value.preview_bucket_name)
	) {
		diagnostics.errors.push(
			`${field}.preview_bucket_name= ${JSON.stringify(value.preview_bucket_name)} is invalid. ${bucketFormatMessage}`
		);
		isValid = false;
	}

	if (!isOptionalProperty(value, "jurisdiction", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a string "jurisdiction" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	if (hasProperty(value, "local_dev")) {
		const localDev = value.local_dev;
		if (typeof localDev !== "object" || localDev === null) {
			diagnostics.errors.push(
				`"${field}" bindings should, optionally, have an object "local_dev" field but got ${JSON.stringify(
					value
				)}.`
			);
			isValid = false;
		} else {
			experimental(
				diagnostics,
				{ local_dev: localDev } as {
					local_dev: { experimental_s3_credentials?: unknown };
				},
				"local_dev.experimental_s3_credentials"
			);
			if (hasProperty(localDev, "experimental_s3_credentials")) {
				const credentials = localDev.experimental_s3_credentials;
				if (
					typeof credentials !== "object" ||
					credentials === null ||
					!isRequiredProperty(credentials, "accessKeyId", "string") ||
					!isRequiredProperty(credentials, "secretAccessKey", "string")
				) {
					diagnostics.errors.push(
						`"${field}" bindings should, optionally, have a "local_dev.experimental_s3_credentials" field with string "accessKeyId" and "secretAccessKey" fields, but got ${JSON.stringify(
							value
						)}.`
					);
					isValid = false;
				}
			}
			validateAdditionalProperties(
				diagnostics,
				`${field}.local_dev`,
				Object.keys(localDev),
				["experimental_s3_credentials"]
			);
		}
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"bucket_name",
		"preview_bucket_name",
		"jurisdiction",
		"remote",
		"local_dev",
	]);

	return isValid;
};

const validateD1Binding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"d1_databases" bindings should be objects, but got ${JSON.stringify(
				value
			)}`
		);
		return false;
	}
	let isValid = true;

	// D1 databases must have a binding and either a database_name or database_id.
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isOptionalProperty(value, "database_id", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a "database_id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isOptionalProperty(value, "preview_database_id", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a string "preview_database_id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	if (!isOptionalProperty(value, "migrations_pattern", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a string "migrations_pattern" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isOptionalProperty(value, "database_name", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a string "database_name" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isOptionalProperty(value, "jurisdiction", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a string "jurisdiction" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isOptionalProperty(value, "migrations_dir", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a string "migrations_dir" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isOptionalProperty(value, "migrations_table", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a string "migrations_table" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isOptionalProperty(value, "database_internal_env", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a string "database_internal_env" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"database_id",
		"database_internal_env",
		"database_name",
		"jurisdiction",
		"migrations_dir",
		"migrations_pattern",
		"migrations_table",
		"preview_database_id",
		"remote",
	]);

	return isValid;
};

const validateVectorizeBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"vectorize" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	// Vectorize bindings must have a binding and a project.
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isRequiredProperty(value, "index_name", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have an "index_name" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"index_name",
		"remote",
	]);

	return isValid;
};

const validateAISearchNamespaceBinding: ValidatorFn = (
	diagnostics,
	field,
	value
) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"ai_search_namespaces" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(value)}.`
		);
		isValid = false;
	}
	if (!isRequiredProperty(value, "namespace", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a "namespace" field but got ${JSON.stringify(value)}.`
		);
		isValid = false;
	}

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"namespace",
		"remote",
	]);

	return isValid;
};

const validateAISearchBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"ai_search" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(value)}.`
		);
		isValid = false;
	}
	if (!isRequiredProperty(value, "instance_name", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have an "instance_name" field but got ${JSON.stringify(value)}.`
		);
		isValid = false;
	}
	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"instance_name",
		"remote",
	]);

	return isValid;
};

const validateAgentMemoryBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"agent_memory" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(value)}.`
		);
		isValid = false;
	}
	if (!isRequiredProperty(value, "namespace", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a "namespace" field but got ${JSON.stringify(value)}.`
		);
		isValid = false;
	}

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"namespace",
		"remote",
	]);

	return isValid;
};

const validateHyperdriveBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"hyperdrive" bindings should be objects, but got ${JSON.stringify(
				value
			)}`
		);
		return false;
	}
	let isValid = true;
	// Hyperdrive bindings must have a binding and a project.
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isRequiredProperty(value, "id", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a "id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	// `remote: true` opts the binding into connecting to the deployed Hyperdrive
	// configuration at the edge during local dev (via the remote-bindings proxy).
	// When set, a `localConnectionString` is optional.
	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"id",
		"localConnectionString",
		"remote",
	]);

	return isValid;
};

const validateVpcServiceBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"vpc_services" bindings should be objects, but got ${JSON.stringify(
				value
			)}`
		);
		return false;
	}
	let isValid = true;
	// VPC service bindings must have a binding and a service_id.
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isRequiredProperty(value, "service_id", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a "service_id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"service_id",
		"remote",
	]);

	return isValid;
};

/** The JWS algorithms an OIDC token binding can sign with. */
const OIDC_TOKEN_ALGS = ["ES256", "RS256"];

/** Matches the Workers OIDC issuer's limit on the `aud` claim. */
const OIDC_TOKEN_MAX_AUDIENCE_LENGTH = 2048;

/**
 * Whether an OIDC token audience is accepted at upload: 1 to 2048 printable
 * ASCII characters with no whitespace. Verifiers compare `aud` byte for byte,
 * so a stray space or lookalike character would silently never match.
 *
 * @param audience - The configured audience
 * @returns Whether the audience is valid
 */
function isValidOidcTokenAudience(audience: string): boolean {
	return (
		audience.length > 0 &&
		audience.length <= OIDC_TOKEN_MAX_AUDIENCE_LENGTH &&
		/^[\x21-\x7e]+$/.test(audience)
	);
}

const validateOidcTokenBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"oidc_tokens" bindings should be objects, but got ${JSON.stringify(
				value
			)}`
		);
		return false;
	}
	let isValid = true;
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (
		!isRequiredProperty(value, "audience", "string") ||
		!isValidOidcTokenAudience(value.audience)
	) {
		diagnostics.errors.push(
			`"${field}" bindings must have an "audience" field of 1 to ${OIDC_TOKEN_MAX_AUDIENCE_LENGTH} printable ASCII characters with no whitespace, but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (
		hasProperty(value, "alg") &&
		!isRequiredProperty(value, "alg", "string", OIDC_TOKEN_ALGS)
	) {
		diagnostics.errors.push(
			`"${field}" bindings must have an "alg" field of ${OIDC_TOKEN_ALGS.map((alg) => `"${alg}"`).join(" or ")} if one is set, but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"audience",
		"alg",
		"remote",
	]);

	return isValid;
};

const FEDERATED_CREDENTIAL_PROVIDERS = Object.keys(FEDERATED_CREDENTIAL_FIELDS);

// Only the shape is checked here: the API validates each field's format, so
// Wrangler doesn't reject values the API has since started accepting.
const validateFederatedCredentialBinding: ValidatorFn = (
	diagnostics,
	field,
	value
) => {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		diagnostics.errors.push(
			`"federated_credentials" bindings should be objects, but got ${JSON.stringify(
				value
			)}`
		);
		return false;
	}
	const entry = value as Record<string, unknown>;
	const got = JSON.stringify(value);
	let isValid = true;
	if (!isRequiredProperty(entry, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${got}.`
		);
		isValid = false;
	}
	const providers = FEDERATED_CREDENTIAL_PROVIDERS.map((p) => `"${p}"`).join(
		", "
	);
	if (!isRequiredProperty(entry, "provider", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a "provider" field: one of ${providers}, but got ${got}.`
		);
		return false;
	}
	const provider = entry.provider as string;
	const fields = Object.hasOwn(FEDERATED_CREDENTIAL_FIELDS, provider)
		? FEDERATED_CREDENTIAL_FIELDS[provider as FederatedCredentialProvider]
		: undefined;
	if (fields === undefined) {
		diagnostics.errors.push(
			`"${field}" bindings have an unsupported "provider" field "${provider}". Supported: ${providers}.`
		);
		return false;
	}

	// The API refuses another provider's fields, so they're errors, not warnings.
	const known = new Set([
		"binding",
		"provider",
		"audience",
		// Only for local development: it isn't uploaded.
		"remote",
		...fields.required,
		...fields.optional,
	]);
	const unknown = Object.keys(entry).filter((key) => !known.has(key));
	if (unknown.length > 0) {
		diagnostics.errors.push(
			`"${field}" bindings with provider "${provider}" have unsupported fields: ${unknown.map((key) => `"${key}"`).join(", ")}.`
		);
		isValid = false;
	}

	for (const key of fields.required) {
		if (!isRequiredProperty(entry, key, "string")) {
			diagnostics.errors.push(
				`"${field}" bindings with provider "${provider}" must have a string "${key}" field, but got ${got}.`
			);
			isValid = false;
		}
	}
	for (const key of ["audience", ...fields.optional]) {
		const isScopes = key === "scopes";
		const valid = isScopes
			? !hasProperty(entry, key) ||
				(Array.isArray(entry.scopes) &&
					entry.scopes.every((scope) => typeof scope === "string"))
			: isOptionalProperty(entry, key, "string");
		if (!valid) {
			diagnostics.errors.push(
				`"${field}" bindings with provider "${provider}" must have ${isScopes ? "an array of strings" : "a string"} for "${key}" if one is set, but got ${got}.`
			);
			isValid = false;
		}
	}

	if (hasProperty(entry, "target_url")) {
		// Cloud Run gets the service account's ID token for that service, not an access token.
		if (
			!hasProperty(entry, "service_account") ||
			hasProperty(entry, "scopes") ||
			hasProperty(entry, "subject")
		) {
			diagnostics.errors.push(
				`"${field}" bindings that set "target_url" must also set "service_account", and can't set "scopes" or "subject", but got ${got}.`
			);
			isValid = false;
		}
	} else if (
		// Domain-wide delegation acts through a service account, for the scopes a
		// Workspace admin authorized for it.
		hasProperty(entry, "subject") &&
		!(hasProperty(entry, "service_account") && hasProperty(entry, "scopes"))
	) {
		diagnostics.errors.push(
			`"${field}" bindings that set "subject" must also set "service_account" and "scopes", but got ${got}.`
		);
		isValid = false;
	}

	if (!isRemoteValid(entry, field, diagnostics)) {
		isValid = false;
	}

	return isValid;
};

const validateVpcNetworkBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"vpc_networks" bindings should be objects, but got ${JSON.stringify(
				value
			)}`
		);
		return false;
	}
	let isValid = true;
	// VPC network bindings must have a binding and exactly one of tunnel_id or network_id.
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	const hasTunnelId = hasProperty(value, "tunnel_id");
	const hasNetworkId = hasProperty(value, "network_id");
	if (hasTunnelId && hasNetworkId) {
		diagnostics.errors.push(
			`"${field}" bindings must have either a "tunnel_id" or "network_id", but not both.`
		);
		isValid = false;
	} else if (!hasTunnelId && !hasNetworkId) {
		diagnostics.errors.push(
			`"${field}" bindings must have either a "tunnel_id" or "network_id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	} else if (hasTunnelId && typeof value.tunnel_id !== "string") {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "tunnel_id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	} else if (hasNetworkId && typeof value.network_id !== "string") {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "network_id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"tunnel_id",
		"network_id",
		"remote",
	]);

	return isValid;
};

/**
 * Check that bindings whose names might conflict, don't.
 *
 * We don't want to have, for example, a KV namespace named "DATA"
 * and a Durable Object also named "DATA". Then it would be ambiguous
 * what exactly would live at `env.DATA` (or in the case of service-workers,
 * the `DATA` global).
 */
const validateBindingsHaveUniqueNames = (
	diagnostics: Diagnostics,
	config: Partial<Config>
): boolean => {
	let hasDuplicates = false;

	const bindingNamesArray = Object.entries(friendlyBindingNames) as [
		ConfigBindingFieldName,
		string,
	][];

	const bindingsGroupedByType = Object.fromEntries(
		bindingNamesArray.map(([bindingType, binding]) => [
			binding,
			bindingType === "vars" || bindingType === "json_vars"
				? Object.keys(config[bindingType] ?? {})
				: getBindingNames(
						bindingType === "queues"
							? config[bindingType]?.producers
							: bindingType === "images" && config.images?.binding === undefined
								? undefined
								: config[bindingType]
					),
		])
	);

	// Add secrets to binding name validation (secrets is not a CfWorkerInit binding type,
	// but we want to validate that secret names don't conflict with other bindings)
	bindingsGroupedByType["Secret"] = config.secrets?.required ?? [];
	const bindingsGroupedByName: Record<string, string[]> = {};

	for (const bindingType in bindingsGroupedByType) {
		const bindingNames = bindingsGroupedByType[bindingType];

		for (const bindingName of bindingNames) {
			if (!(bindingName in bindingsGroupedByName)) {
				bindingsGroupedByName[bindingName] = [];
			}

			if (bindingName === "ASSETS" && isPagesConfig(config)) {
				diagnostics.errors.push(
					`The name 'ASSETS' is reserved in Pages projects. Please use a different name for your ${bindingType} binding.`
				);
			}

			bindingsGroupedByName[bindingName].push(bindingType);
		}
	}

	for (const bindingName in bindingsGroupedByName) {
		const bindingTypes = bindingsGroupedByName[bindingName];
		if (bindingTypes.length < 2) {
			// there's only one (or zero) binding(s) with this name, which is fine, actually
			continue;
		}

		hasDuplicates = true;

		// there's two types of duplicates we want to look for:
		// - bindings with the same name of the same type (e.g. two Durable Objects both named "OBJ")
		// - bindings with the same name of different types (a KV namespace and DO both named "DATA")

		const sameType = bindingTypes
			// filter once to find duplicate binding types
			.filter((type, i) => bindingTypes.indexOf(type) !== i)
			// filter twice to only get _unique_ duplicate binding types
			.filter(
				(type, i, duplicateBindingTypes) =>
					duplicateBindingTypes.indexOf(type) === i
			);

		const differentTypes = bindingTypes.filter(
			(type, i) => bindingTypes.indexOf(type) === i
		);

		if (differentTypes.length > 1) {
			// we have multiple different types using the same name
			diagnostics.errors.push(
				`${bindingName} assigned to ${ENGLISH.format(differentTypes)} bindings.`
			);
		}

		sameType.forEach((bindingType) => {
			diagnostics.errors.push(
				`${bindingName} assigned to multiple ${bindingType} bindings.`
			);
		});
	}

	if (hasDuplicates) {
		const problem =
			"Bindings must have unique names, so that they can all be referenced in the worker.";
		const resolution = "Please change your bindings to have unique names.";
		diagnostics.errors.push(`${problem}\n${resolution}`);
	}

	return !hasDuplicates;
};

const validateServiceBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"services" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	// Service bindings must have a binding, a service, optionally an environment, and, optionally an entrypoint.
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isRequiredProperty(value, "service", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "service" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isOptionalProperty(value, "environment", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "environment" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isOptionalProperty(value, "entrypoint", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "entrypoint" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (hasProperty(value, "dev") && value.dev !== undefined) {
		if (
			typeof value.dev !== "object" ||
			value.dev === null ||
			Array.isArray(value.dev)
		) {
			diagnostics.errors.push(
				`"${field}" bindings should have an object "dev" field but got ${JSON.stringify(
					value.dev
				)}.`
			);
			isValid = false;
		} else {
			if (
				!hasProperty(value.dev, "plugin") ||
				typeof value.dev.plugin !== "object" ||
				value.dev.plugin === null ||
				Array.isArray(value.dev.plugin)
			) {
				diagnostics.errors.push(
					`"${field}.dev" should have an object "plugin" field but got ${JSON.stringify(
						(value.dev as { plugin?: unknown }).plugin
					)}.`
				);
				isValid = false;
			} else {
				if (!isRequiredProperty(value.dev.plugin, "package", "string")) {
					diagnostics.errors.push(
						`"${field}.dev.plugin" should have a string "package" field but got ${JSON.stringify(
							(value.dev.plugin as { package?: unknown }).package
						)}.`
					);
					isValid = false;
				}
				if (!isRequiredProperty(value.dev.plugin, "name", "string")) {
					diagnostics.errors.push(
						`"${field}.dev.plugin" should have a string "name" field but got ${JSON.stringify(
							(value.dev.plugin as { name?: unknown }).name
						)}.`
					);
					isValid = false;
				}
			}
			if (
				hasProperty(value.dev, "options") &&
				value.dev.options !== undefined &&
				(typeof value.dev.options !== "object" ||
					value.dev.options === null ||
					Array.isArray(value.dev.options))
			) {
				diagnostics.errors.push(
					`"${field}.dev.options" should be an object but got ${JSON.stringify(
						value.dev.options
					)}.`
				);
				isValid = false;
			}
		}
		if ((value as { remote?: unknown }).remote === true) {
			diagnostics.warnings.push(
				`"${field}" binding has both "dev" and "remote" set; "remote" is ignored when "dev" is present and the binding is routed through the local Miniflare plugin.`
			);
		}
	}
	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}
	return isValid;
};

const validateAnalyticsEngineBinding: ValidatorFn = (
	diagnostics,
	field,
	value
) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"analytics_engine" bindings should be objects, but got ${JSON.stringify(
				value
			)}`
		);
		return false;
	}
	let isValid = true;
	// Service bindings must have a binding and optional dataset.
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (
		!isOptionalProperty(value, "dataset", "string") ||
		(value as { dataset: string }).dataset?.length === 0
	) {
		diagnostics.errors.push(
			`"${field}" bindings should, optionally, have a string "dataset" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"dataset",
		"remote",
	]);

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	return isValid;
};

const validateWorkerNamespaceBinding: ValidatorFn = (
	diagnostics,
	field,
	value
) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"${field}" binding should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	// Worker namespace bindings must have a binding. The namespace can be provisioned at deploy time.
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isOptionalProperty(value, "namespace", "string")) {
		diagnostics.errors.push(
			`"${field}" should optionally have a string "namespace" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (hasProperty(value, "outbound")) {
		if (
			!validateWorkerNamespaceOutbound(
				diagnostics,
				`${field}.outbound`,
				value.outbound ?? {}
			)
		) {
			diagnostics.errors.push(`"${field}" has an invalid outbound definition.`);
			isValid = false;
		}
	}

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	return isValid;
};

function validateWorkerNamespaceOutbound(
	diagnostics: Diagnostics,
	field: string,
	value: DispatchNamespaceOutbound
): boolean {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"${field}" should be an object, but got ${JSON.stringify(value)}`
		);
		return false;
	}

	let isValid = true;

	// Namespace outbounds need at least a service name
	isValid =
		isValid &&
		validateRequiredProperty(
			diagnostics,
			field,
			"service",
			value.service,
			"string"
		);
	isValid =
		isValid &&
		validateOptionalProperty(
			diagnostics,
			field,
			"environment",
			value.environment,
			"string"
		);
	isValid =
		isValid &&
		validateOptionalTypedArray(
			diagnostics,
			`${field}.parameters`,
			value.parameters,
			"string"
		);

	return isValid;
}

const validateMTlsCertificateBinding: ValidatorFn = (
	diagnostics,
	field,
	value
) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"mtls_certificates" bindings should be objects, but got ${JSON.stringify(
				value
			)}`
		);
		return false;
	}
	let isValid = true;
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (
		!isRequiredProperty(value, "certificate_id", "string") ||
		(value as { certificate_id: string }).certificate_id.length === 0
	) {
		diagnostics.errors.push(
			`"${field}" bindings should have a string "certificate_id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"certificate_id",
		"remote",
	]);

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	return isValid;
};

function validateQueues(envName: string): ValidatorFn {
	return (diagnostics, field, value, config) => {
		if (value === undefined) {
			return true;
		}

		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;

		if (typeof value !== "object" || Array.isArray(value) || value === null) {
			diagnostics.errors.push(
				`The field "${fieldPath}" should be an object but got ${JSON.stringify(
					value
				)}.`
			);
			return false;
		}

		let isValid = true;
		if (
			!validateAdditionalProperties(
				diagnostics,
				fieldPath,
				Object.keys(value),
				["consumers", "producers"]
			)
		) {
			isValid = false;
		}

		if (hasProperty(value, "consumers")) {
			const consumers = value.consumers;
			if (!Array.isArray(consumers)) {
				diagnostics.errors.push(
					`The field "${fieldPath}.consumers" should be an array but got ${JSON.stringify(
						consumers
					)}.`
				);
				isValid = false;
			} else {
				for (let i = 0; i < consumers.length; i++) {
					const consumer = consumers[i];
					const consumerPath = `${fieldPath}.consumers[${i}]`;
					if (!validateConsumer(diagnostics, consumerPath, consumer, config)) {
						isValid = false;
					}
				}
			}
		}

		if (hasProperty(value, "producers")) {
			if (
				!validateBindingArray(envName, validateQueueBinding)(
					diagnostics,
					`${field}.producers`,
					value.producers,
					config
				)
			) {
				isValid = false;
			}
		}

		return isValid;
	};
}

const validateConsumer: ValidatorFn = (diagnostics, field, value, _config) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"${field}" should be a objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}

	let isValid = true;
	if (
		!validateAdditionalProperties(diagnostics, field, Object.keys(value), [
			"queue",
			"type",
			"max_batch_size",
			"max_batch_timeout",
			"max_retries",
			"dead_letter_queue",
			"max_concurrency",
			"visibility_timeout_ms",
			"retry_delay",
		])
	) {
		isValid = false;
	}

	if (!isRequiredProperty(value, "queue", "string")) {
		diagnostics.errors.push(
			`"${field}" should have a string "queue" field but got ${JSON.stringify(
				value
			)}.`
		);
	}

	// Validate that consumer type, if specified, is "worker".
	// Non-worker consumer types (e.g., "http_pull") cannot be configured via
	// wrangler config. Use `wrangler queues consumer http add` instead.
	if ("type" in value && value.type !== undefined && value.type !== "worker") {
		diagnostics.errors.push(
			`"${field}.type" has an invalid value "${value.type}". Only "worker" consumers can be configured in your Wrangler configuration.`
		);
		isValid = false;
	}

	const options: {
		key: string;
		type: "number" | "string" | "boolean";
	}[] = [
		{ key: "type", type: "string" },
		{ key: "max_batch_size", type: "number" },
		{ key: "max_batch_timeout", type: "number" },
		{ key: "max_retries", type: "number" },
		{ key: "dead_letter_queue", type: "string" },
		{ key: "max_concurrency", type: "number" },
		{ key: "visibility_timeout_ms", type: "number" },
		{ key: "retry_delay", type: "number" },
	];
	for (const optionalOpt of options) {
		if (!isOptionalProperty(value, optionalOpt.key, optionalOpt.type)) {
			diagnostics.errors.push(
				`"${field}" should, optionally, have a ${optionalOpt.type} "${
					optionalOpt.key
				}" field but got ${JSON.stringify(value)}.`
			);
			isValid = false;
		}
	}

	return isValid;
};

/**
 * Validate that the field is an array of `connect` handler definitions, each with a
 * unique protocol/port combination.
 */
function validateConnectHandlers(envName: string): ValidatorFn {
	return (diagnostics, field, value, config) => {
		if (value === undefined) {
			return true;
		}

		const fieldPath =
			config === undefined ? `${field}` : `env.${envName}.${field}`;

		if (!Array.isArray(value)) {
			diagnostics.errors.push(
				`The field "${fieldPath}" should be an array but got ${JSON.stringify(
					value
				)}.`
			);
			return false;
		}

		let isValid = true;
		for (let i = 0; i < value.length; i++) {
			if (
				!validateConnectHandler(
					diagnostics,
					`${fieldPath}[${i}]`,
					value[i],
					config
				)
			) {
				isValid = false;
			}
		}

		// Reject duplicate protocol+port combinations within the same worker.
		const firstIndexByKey = new Map<string, number>();
		for (let i = 0; i < value.length; i++) {
			const handler = value[i];
			if (
				typeof handler !== "object" ||
				handler === null ||
				typeof (handler as { port?: unknown }).port !== "number" ||
				typeof (handler as { protocol?: unknown }).protocol !== "string"
			) {
				// Already reported by `validateConnectHandler` above.
				continue;
			}

			const { protocol, port } = handler as {
				protocol: string;
				port: number;
			};
			const key = `${protocol}:${port}`;
			const firstIndex = firstIndexByKey.get(key);
			if (firstIndex !== undefined) {
				diagnostics.errors.push(
					`"${fieldPath}[${i}]" has the same "protocol" (${protocol}) and "port" (${port}) as "${fieldPath}[${firstIndex}]". Each entry in "connect" must use a unique protocol/port combination.`
				);
				isValid = false;
			} else {
				firstIndexByKey.set(key, i);
			}
		}

		return isValid;
	};
}

/**
 * Check that the given field is a valid "connect" handler object.
 */
const validateConnectHandler: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"${field}" should be an object, but got ${JSON.stringify(value)}`
		);
		return false;
	}

	let isValid = true;
	const connectHandler = value as Record<string, unknown>;
	if (
		!validateAdditionalProperties(
			diagnostics,
			field,
			Object.keys(value),
			connectHandler.protocol === "udp"
				? [
						"protocol",
						"port",
						"address",
						"idle_timeout_ms",
						"max_pending_bytes",
					]
				: ["protocol", "port", "address"]
		)
	) {
		isValid = false;
	}

	if (
		"protocol" in value &&
		value.protocol !== "tcp" &&
		value.protocol !== "udp"
	) {
		diagnostics.errors.push(
			`"${field}" should have a "protocol" field of "tcp" or "udp" but got ${JSON.stringify(
				value.protocol
			)}.`
		);
		isValid = false;
	} else if (!("protocol" in value)) {
		diagnostics.errors.push(
			`"${field}" should have a "protocol" field of "tcp" or "udp" but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isRequiredProperty(value, "port", "number")) {
		diagnostics.errors.push(
			`"${field}" should have a number "port" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	} else if (
		!Number.isInteger((value as { port: number }).port) ||
		(value as { port: number }).port < 1 ||
		(value as { port: number }).port > 65535
	) {
		diagnostics.errors.push(
			`"${field}" should have an integer "port" field between 1 and 65535 but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isOptionalProperty(value, "address", "string")) {
		diagnostics.errors.push(
			`"${field}" should, optionally, have a string "address" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (connectHandler.protocol === "udp") {
		for (const option of ["idle_timeout_ms", "max_pending_bytes"] as const) {
			if (!(option in connectHandler)) {
				continue;
			}
			const optionValue = connectHandler[option];
			if (
				typeof optionValue !== "number" ||
				!Number.isInteger(optionValue) ||
				optionValue < 0 ||
				optionValue > 0xffffffff
			) {
				diagnostics.errors.push(
					`"${field}" should have an integer "${option}" field between 0 and 4294967295 but got ${JSON.stringify(value)}.`
				);
				isValid = false;
			}
		}
	}

	return isValid;
};

const validateCompatibilityDate: ValidatorFn = (diagnostics, field, value) => {
	if (value === undefined) {
		return true;
	}

	if (typeof value !== "string") {
		diagnostics.errors.push(
			`Expected "${field}" to be of type string but got ${JSON.stringify(value)}.`
		);
		return false;
	}

	return isValidDateTimeStringFormat(diagnostics, field, value);
};

const validatePipelineBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"pipeline" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	// Pipeline bindings must have a binding and a stream (or deprecated pipeline).
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	const hasStream = isOptionalProperty(value, "stream", "string");
	const hasPipeline = isOptionalProperty(value, "pipeline", "string");
	const v = value as Record<string, unknown>;

	if (hasStream && v.stream) {
		// "stream" is the primary field — use it as-is
	} else if (hasPipeline && v.pipeline) {
		// Deprecated "pipeline" field — normalize to "stream"
		diagnostics.warnings.push(
			`The "pipeline" field in "${field}" bindings is deprecated. Use "stream" instead.`
		);
	} else {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "stream" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"stream",
		"pipeline",
		"remote",
	]);

	return isValid;
};

const validateK2Binding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		diagnostics.errors.push(
			`"${field}" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(`"${field}" must have a string "binding" field.`);
		isValid = false;
	}
	if (!isRequiredProperty(value, "stream", "string")) {
		diagnostics.errors.push(`"${field}" must have a string "stream" field.`);
		isValid = false;
	}
	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}
	if ("remote" in value && value.remote === false) {
		diagnostics.errors.push(
			`"${field}" does not support \`remote: false\`. K2 bindings always access remote resources; omit "remote" or set \`remote: true\`.`
		);
		isValid = false;
	}
	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"stream",
		"remote",
	]);
	return isValid;
};

const validateSecretsStoreSecretBinding: ValidatorFn = (
	diagnostics,
	field,
	value
) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"secrets_store_secrets" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	// Secrets store bindings must have a binding, store_id, and secret_name
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isRequiredProperty(value, "store_id", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "store_id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isRequiredProperty(value, "secret_name", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "secret_name" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"store_id",
		"secret_name",
	]);

	return isValid;
};

const validateArtifactsBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"artifacts" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (!isRequiredProperty(value, "namespace", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "namespace" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"namespace",
		"remote",
	]);

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	return isValid;
};

const validateHelloWorldBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"unsafe_hello_world" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isOptionalProperty(value, "enable_timer", "boolean")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a boolean "enable_timer" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"enable_timer",
	]);

	return isValid;
};

const validateFlagshipBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"flagship" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isOptionalProperty(value, "app_id", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings may have a string "app_id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"app_id",
		"remote",
	]);

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	return isValid;
};

const validateRealtimeKitBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"realtimekit" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isRequiredProperty(value, "app_id", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "app_id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
		"app_id",
		"remote",
	]);

	if (!isRemoteValid(value, field, diagnostics)) {
		isValid = false;
	}

	return isValid;
};

const validateWorkerLoaderBinding: ValidatorFn = (
	diagnostics,
	field,
	value
) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"worker_loader" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	if (!isRequiredProperty(value, "binding", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "binding" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"binding",
	]);

	return isValid;
};

const validateRateLimitBinding: ValidatorFn = (diagnostics, field, value) => {
	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"ratelimits" bindings should be objects, but got ${JSON.stringify(value)}`
		);
		return false;
	}
	let isValid = true;
	if (!isRequiredProperty(value, "name", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "name" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}
	if (!isRequiredProperty(value, "namespace_id", "string")) {
		diagnostics.errors.push(
			`"${field}" bindings must have a string "namespace_id" field but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	}

	if (
		!hasProperty(value, "simple") ||
		typeof value.simple !== "object" ||
		value.simple === null
	) {
		diagnostics.errors.push(
			`"${field}" bindings must have a "simple" configuration object but got ${JSON.stringify(
				value
			)}.`
		);
		isValid = false;
	} else {
		if (!isRequiredProperty(value.simple, "limit", "number")) {
			diagnostics.errors.push(
				`"${field}" bindings "simple.limit" must be a number but got ${JSON.stringify(
					value.simple
				)}.`
			);
			isValid = false;
		}
		if (!isRequiredProperty(value.simple, "period", "number")) {
			diagnostics.errors.push(
				`"${field}" bindings "simple.period" is required and must be a number but got ${JSON.stringify(
					value.simple
				)}.`
			);
			isValid = false;
		} else if (![10, 60].includes(value.simple.period)) {
			diagnostics.errors.push(
				`"${field}" bindings "simple.period" must be either 10 or 60 but got ${JSON.stringify(
					value.simple.period
				)}.`
			);
			isValid = false;
		}

		validateAdditionalProperties(
			diagnostics,
			`${field}.simple`,
			Object.keys(value.simple),
			["limit", "period"]
		);
	}

	// `scope: undefined` is treated like an omitted scope.
	if (
		hasProperty(value, "scope") &&
		value.scope !== undefined &&
		value.scope !== "global"
	) {
		diagnostics.errors.push(
			`"${field}" bindings "scope" must be "global" but got ${JSON.stringify(
				value.scope
			)}.`
		);
		isValid = false;
	}

	validateAdditionalProperties(diagnostics, field, Object.keys(value), [
		"name",
		"namespace_id",
		"simple",
		"scope",
	]);

	return isValid;
};

function normalizeAndValidateLimits(
	diagnostics: Diagnostics,
	topLevelEnv: Environment | undefined,
	rawEnv: RawEnvironment
): Config["limits"] {
	if (rawEnv.limits) {
		validateOptionalProperty(
			diagnostics,
			"limits",
			"cpu_ms",
			rawEnv.limits.cpu_ms,
			"number"
		);

		validateOptionalProperty(
			diagnostics,
			"limits",
			"subrequests",
			rawEnv.limits.subrequests,
			"number"
		);
	}

	return inheritable(
		diagnostics,
		topLevelEnv,
		rawEnv,
		"limits",
		() => true,
		undefined
	);
}

const validatePreviewsConfig =
	(envName: string, configPath: string | undefined): ValidatorFn =>
	(diagnostics, field, value) => {
		if (value === undefined) {
			return true;
		}

		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			diagnostics.errors.push(
				`The field "${field}" should be an object but got ${JSON.stringify(
					value
				)}.`
			);
			return false;
		}

		const previews = value as RawEnvironment;
		let isValid = true;

		isValid =
			validateAdditionalProperties(diagnostics, field, Object.keys(previews), [
				"vars",
				"json_vars",
				"define",
				"durable_objects",
				"workflows",
				"kv_namespaces",
				"send_email",
				"queues",
				"d1_databases",
				"r2_buckets",
				"vectorize",
				"ai_search_namespaces",
				"ai_search",
				"hyperdrive",
				"services",
				"analytics_engine_datasets",
				"dispatch_namespaces",
				"mtls_certificates",
				"tail_consumers",
				"streaming_tail_consumers",
				"unsafe",
				"browser",
				"analytics",
				"ai",
				"images",
				"stream",
				"media",
				"otlp",
				"pipelines",
				"k2",
				"secrets_store_secrets",
				"artifacts",
				"unsafe_hello_world",
				"flagship",
				"realtimekit",
				"worker_loaders",
				"ratelimits",
				"vpc_services",
				"oidc_tokens",
				"federated_credentials",
				"version_metadata",
				"containers",
				"logpush",
				"observability",
				"limits",
				"placement",
				"cache",
			]) && isValid;

		const varsValid = validateVars(envName)(
			diagnostics,
			`${field}.vars`,
			previews.vars,
			undefined
		);
		const jsonVarsValid = validateJsonVars(envName)(
			diagnostics,
			`${field}.json_vars`,
			previews.json_vars,
			undefined
		);
		isValid = varsValid && jsonVarsValid && isValid;
		if (varsValid && jsonVarsValid && previews.vars && previews.json_vars) {
			for (const name of Object.keys(previews.json_vars)) {
				if (Object.hasOwn(previews.vars, name)) {
					diagnostics.errors.push(
						`${name} is declared in both "${field}.vars" and "${field}.json_vars". Declare it in only one of these fields.`
					);
					isValid = false;
				}
			}
		}

		isValid =
			validateDefines(envName)(
				diagnostics,
				`${field}.define`,
				previews.define,
				undefined
			) && isValid;

		normalizeAndValidatePlacement(
			diagnostics,
			undefined,
			previews,
			`${field}.placement`
		);

		isValid =
			validateDurableObjectsProperty(envName, false, false)(
				diagnostics,
				`${field}.durable_objects`,
				previews.durable_objects,
				undefined
			) && isValid;

		isValid =
			all(
				validateBindingArray(envName, validateWorkflowBinding),
				validateUniqueNameProperty
			)(diagnostics, `${field}.workflows`, previews.workflows, undefined) &&
			isValid;

		isValid =
			validateBindingArray(envName, validateKVBinding)(
				diagnostics,
				`${field}.kv_namespaces`,
				previews.kv_namespaces,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateSendEmailBinding)(
				diagnostics,
				`${field}.send_email`,
				previews.send_email,
				undefined
			) && isValid;

		isValid =
			validateQueues(envName)(
				diagnostics,
				`${field}.queues`,
				previews.queues,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateD1Binding)(
				diagnostics,
				`${field}.d1_databases`,
				previews.d1_databases,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateR2Binding)(
				diagnostics,
				`${field}.r2_buckets`,
				previews.r2_buckets,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateVectorizeBinding)(
				diagnostics,
				`${field}.vectorize`,
				previews.vectorize,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateAISearchNamespaceBinding)(
				diagnostics,
				`${field}.ai_search_namespaces`,
				previews.ai_search_namespaces,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateAISearchBinding)(
				diagnostics,
				`${field}.ai_search`,
				previews.ai_search,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateHyperdriveBinding)(
				diagnostics,
				`${field}.hyperdrive`,
				previews.hyperdrive,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateServiceBinding)(
				diagnostics,
				`${field}.services`,
				previews.services,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateAnalyticsEngineBinding)(
				diagnostics,
				`${field}.analytics_engine_datasets`,
				previews.analytics_engine_datasets,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateWorkerNamespaceBinding)(
				diagnostics,
				`${field}.dispatch_namespaces`,
				previews.dispatch_namespaces,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateMTlsCertificateBinding)(
				diagnostics,
				`${field}.mtls_certificates`,
				previews.mtls_certificates,
				undefined
			) && isValid;

		isValid =
			validateTailConsumers(
				diagnostics,
				`${field}.tail_consumers`,
				previews.tail_consumers,
				undefined
			) && isValid;

		// The config APIs don't yet support streaming tail consumers,
		// so we don't ever send this field up.
		// Depending on how the streaming tail consumers feature develops,
		// this field may be removed in the future, but let's validate it anyways for now.
		isValid =
			validateStreamingTailConsumers(
				diagnostics,
				`${field}.streaming_tail_consumers`,
				previews.streaming_tail_consumers,
				undefined
			) && isValid;

		if (previews.unsafe !== undefined) {
			isValid =
				validateUnsafeSettings(envName)(
					diagnostics,
					`${field}.unsafe`,
					previews.unsafe,
					undefined
				) && isValid;
		}

		if (previews.browser !== undefined) {
			isValid =
				validateNamedSimpleBinding(envName)(
					diagnostics,
					`${field}.browser`,
					previews.browser,
					undefined
				) && isValid;
		}

		if (previews.analytics !== undefined) {
			isValid =
				validateNamedSimpleBinding(envName)(
					diagnostics,
					`${field}.analytics`,
					previews.analytics,
					undefined
				) && isValid;
		}

		if (previews.ai !== undefined) {
			isValid =
				validateAIBinding(envName)(
					diagnostics,
					`${field}.ai`,
					previews.ai,
					undefined
				) && isValid;
		}

		if (previews.images !== undefined) {
			if (
				typeof previews.images === "object" &&
				previews.images !== null &&
				"url_transformations" in previews.images
			) {
				diagnostics.errors.push(
					`The field "${field}.images.url_transformations" is not supported in previews.`
				);
				isValid = false;
			}
			isValid =
				validateNamedSimpleBinding(envName)(
					diagnostics,
					`${field}.images`,
					previews.images,
					undefined
				) && isValid;
		}

		if (previews.stream !== undefined) {
			isValid =
				validateNamedSimpleBinding(envName)(
					diagnostics,
					`${field}.stream`,
					previews.stream,
					undefined
				) && isValid;
		}

		if (previews.media !== undefined) {
			isValid =
				validateNamedSimpleBinding(envName)(
					diagnostics,
					`${field}.media`,
					previews.media,
					undefined
				) && isValid;
		}

		if (previews.otlp !== undefined) {
			isValid =
				validateNamedSimpleBinding(envName)(
					diagnostics,
					`${field}.otlp`,
					previews.otlp,
					undefined
				) && isValid;
		}

		isValid =
			validateBindingArray(envName, validatePipelineBinding)(
				diagnostics,
				`${field}.pipelines`,
				previews.pipelines,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateSecretsStoreSecretBinding)(
				diagnostics,
				`${field}.secrets_store_secrets`,
				previews.secrets_store_secrets,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateK2Binding)(
				diagnostics,
				`${field}.k2`,
				previews.k2,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateArtifactsBinding)(
				diagnostics,
				`${field}.artifacts`,
				previews.artifacts,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateHelloWorldBinding)(
				diagnostics,
				`${field}.unsafe_hello_world`,
				previews.unsafe_hello_world,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateFlagshipBinding)(
				diagnostics,
				`${field}.flagship`,
				previews.flagship,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateRealtimeKitBinding)(
				diagnostics,
				`${field}.realtimekit`,
				previews.realtimekit,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateWorkerLoaderBinding)(
				diagnostics,
				`${field}.worker_loaders`,
				previews.worker_loaders,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateRateLimitBinding)(
				diagnostics,
				`${field}.ratelimits`,
				previews.ratelimits,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateVpcServiceBinding)(
				diagnostics,
				`${field}.vpc_services`,
				previews.vpc_services,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateOidcTokenBinding)(
				diagnostics,
				`${field}.oidc_tokens`,
				previews.oidc_tokens,
				undefined
			) && isValid;

		isValid =
			validateBindingArray(envName, validateFederatedCredentialBinding)(
				diagnostics,
				`${field}.federated_credentials`,
				previews.federated_credentials,
				undefined
			) && isValid;

		if (previews.version_metadata !== undefined) {
			isValid =
				validateVersionMetadataBinding(envName)(
					diagnostics,
					`${field}.version_metadata`,
					previews.version_metadata,
					undefined
				) && isValid;
		}

		if (previews.containers !== undefined) {
			isValid =
				validatePreviewsContainers(envName, configPath)(
					diagnostics,
					`${field}.containers`,
					previews.containers,
					undefined
				) && isValid;
		}

		isValid =
			isBoolean(diagnostics, `${field}.logpush`, previews.logpush, undefined) &&
			isValid;

		isValid =
			validateObservability(
				diagnostics,
				`${field}.observability`,
				previews.observability,
				undefined
			) && isValid;

		if (previews.limits) {
			isValid =
				validateOptionalProperty(
					diagnostics,
					`${field}.limits`,
					"cpu_ms",
					previews.limits.cpu_ms,
					"number"
				) && isValid;
			isValid =
				validateOptionalProperty(
					diagnostics,
					`${field}.limits`,
					"subrequests",
					previews.limits.subrequests,
					"number"
				) && isValid;
		}

		isValid =
			validateCache(diagnostics, `${field}.cache`, previews.cache, undefined) &&
			isValid;

		return isValid;
	};

/**
 * Validate the `migrations` configuration and return the normalized values.
 */
const validateMigrations: ValidatorFn = (diagnostics, field, value) => {
	const rawMigrations = value ?? [];
	if (!Array.isArray(rawMigrations)) {
		diagnostics.errors.push(
			`The optional "${field}" field should be an array, but got ${JSON.stringify(
				rawMigrations
			)}`
		);
		return false;
	}

	let valid = true;
	for (let i = 0; i < rawMigrations.length; i++) {
		const {
			tag,
			new_classes,
			new_sqlite_classes,
			renamed_classes,
			deleted_classes,
			transferred_classes,
			...rest
		} = rawMigrations[i];

		valid =
			validateAdditionalProperties(
				diagnostics,
				"migrations",
				Object.keys(rest),
				[]
			) && valid;

		valid =
			validateRequiredProperty(
				diagnostics,
				`migrations[${i}]`,
				`tag`,
				tag,
				"string"
			) && valid;

		valid =
			validateOptionalTypedArray(
				diagnostics,
				`migrations[${i}].new_classes`,
				new_classes,
				"string"
			) && valid;

		valid =
			validateOptionalTypedArray(
				diagnostics,
				`migrations[${i}].new_sqlite_classes`,
				new_sqlite_classes,
				"string"
			) && valid;

		if (renamed_classes !== undefined) {
			if (!Array.isArray(renamed_classes)) {
				diagnostics.errors.push(
					`Expected "migrations[${i}].renamed_classes" to be an array of "{from: string, to: string}" objects but got ${JSON.stringify(
						renamed_classes
					)}.`
				);
				valid = false;
			} else if (
				renamed_classes.some(
					(c) =>
						typeof c !== "object" ||
						!isRequiredProperty(c, "from", "string") ||
						!isRequiredProperty(c, "to", "string")
				)
			) {
				diagnostics.errors.push(
					`Expected "migrations[${i}].renamed_classes" to be an array of "{from: string, to: string}" objects but got ${JSON.stringify(
						renamed_classes
					)}.`
				);
				valid = false;
			}
		}

		if (transferred_classes !== undefined) {
			if (!Array.isArray(transferred_classes)) {
				diagnostics.errors.push(
					`Expected "migrations[${i}].transferred_classes" to be an array of "{from: string, from_script: string, to: string}" objects but got ${JSON.stringify(
						transferred_classes
					)}.`
				);
				valid = false;
			} else if (
				transferred_classes.some(
					(c) =>
						typeof c !== "object" ||
						!isRequiredProperty(c, "from", "string") ||
						!isRequiredProperty(c, "from_script", "string") ||
						!isRequiredProperty(c, "to", "string")
				)
			) {
				diagnostics.errors.push(
					`Expected "migrations[${i}].transferred_classes" to be an array of "{from: string, from_script: string, to: string}" objects but got ${JSON.stringify(
						transferred_classes
					)}.`
				);
				valid = false;
			}
		}

		valid =
			validateOptionalTypedArray(
				diagnostics,
				`migrations[${i}].deleted_classes`,
				deleted_classes,
				"string"
			) && valid;
	}
	return valid;
};

const VALID_EXPORT_STORAGES = new Set(["sqlite", "legacy-kv"]);

/**
 * Approximate JavaScript IdentifierName matcher used for tombstone `renamed_to`
 * validation. This catches common mistakes locally; full grammar validation
 * still happens server-side.
 */
const JS_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function validateDurableObjectExportProperties(
	diagnostics: Diagnostics,
	className: string,
	durableObjectExport: DurableObjectExport,
	allowedProperties: string[]
): boolean {
	let valid = true;
	for (const key of Object.keys(durableObjectExport)) {
		if (!allowedProperties.includes(key)) {
			diagnostics.errors.push(
				`"exports.${className}.${key}" is forbidden on state "${durableObjectExport.state ?? "created"}".`
			);
			valid = false;
		}
	}
	if (!valid) {
		diagnostics.errors.push(
			`Allowed properties are: ${ENGLISH.format(allowedProperties)}.`
		);
	}
	return valid;
}

/**
 * Validate the `container` field of a live Durable Object export. The reference
 * itself is cross-checked against the `containers` array by
 * {@link validateContainerExportLinks}; here we only check the shape and the
 * storage backend, since containers require SQLite-backed Durable Objects.
 *
 * This only covers containers linked from the export side. A container that
 * names its class via `containers[].class_name` is checked against the same
 * storage requirement by {@link validateContainerExportLinks}.
 */
function validateDurableObjectExportContainer(
	diagnostics: Diagnostics,
	className: string,
	durableObjectExport: {
		container?: unknown;
		storage?: unknown;
	}
): boolean {
	if (durableObjectExport.container === undefined) {
		return true;
	}

	if (
		typeof durableObjectExport.container !== "string" ||
		durableObjectExport.container === ""
	) {
		diagnostics.errors.push(
			`"exports.${className}.container" must be a non-empty string naming a container in the "containers" array, but got ${JSON.stringify(durableObjectExport.container)}.`
		);
		return false;
	}

	if (durableObjectExport.storage === "legacy-kv") {
		diagnostics.errors.push(
			`"exports.${className}.container" requires "storage" to be "sqlite". Containers are not supported on Durable Objects using the "legacy-kv" storage backend.`
		);
		return false;
	}

	return true;
}

/**
 * Validate a Durable Object `exports` configuration.
 *
 * - `type` carries the export kind and must be `"durable-object"`.
 * - `state` carries the lifecycle: `"created"`, `"deleted"`, `"renamed"`,
 *   `"transferred"`, or `"expecting-transfer"`.
 * - Depending on `state`, some properties are required or forbidden.
 *
 * Deeper validation of `renamed_to` and `transferred_to` happens in the API.
 */
function validateDurableObjectExport(
	diagnostics: Diagnostics,
	className: string,
	durableObjectExport: DurableObjectExport
): boolean {
	let valid = true;

	if (className === "") {
		diagnostics.errors.push(`"export" keys cannot be the empty string.`);
		valid = false;
	}

	switch (durableObjectExport.state) {
		case undefined:
		case "created": {
			if (
				typeof durableObjectExport.storage !== "string" ||
				!VALID_EXPORT_STORAGES.has(durableObjectExport.storage)
			) {
				diagnostics.errors.push(
					`"exports.${className}.storage" is required for state "created" and must be one of ${ENGLISH.format(VALID_EXPORT_STORAGES)}, but got ${JSON.stringify(durableObjectExport.storage)}`
				);
				valid = false;
			}
			valid =
				validateDurableObjectExportContainer(
					diagnostics,
					className,
					durableObjectExport
				) && valid;
			valid =
				validateDurableObjectExportProperties(
					diagnostics,
					className,
					durableObjectExport,
					["type", "state", "storage", "container"]
				) && valid;
			break;
		}
		case "deleted": {
			valid =
				validateDurableObjectExportProperties(
					diagnostics,
					className,
					durableObjectExport,
					["type", "state"]
				) && valid;
			break;
		}
		case "renamed": {
			if (
				typeof durableObjectExport.renamed_to !== "string" ||
				durableObjectExport.renamed_to === ""
			) {
				diagnostics.errors.push(
					`"exports.${className}.renamed_to" is required for state "renamed" and must be a non-empty string.`
				);
				valid = false;
			} else {
				if (!JS_IDENTIFIER_RE.test(durableObjectExport.renamed_to)) {
					diagnostics.errors.push(
						`"exports.${className}.renamed_to" must be a valid JavaScript identifier (got "${durableObjectExport.renamed_to}").`
					);
					valid = false;
				}
				if (durableObjectExport.renamed_to === className) {
					diagnostics.errors.push(
						`"exports.${className}.renamed_to" cannot equal the source class name "${className}".`
					);
					valid = false;
				}
			}
			valid =
				validateDurableObjectExportProperties(
					diagnostics,
					className,
					durableObjectExport,
					["type", "state", "renamed_to"]
				) && valid;
			break;
		}
		case "transferred": {
			if (
				typeof durableObjectExport.transferred_to !== "string" ||
				durableObjectExport.transferred_to === ""
			) {
				diagnostics.errors.push(
					`"exports.${className}.transferred_to" is required for state "transferred" and must be a non-empty string.`
				);
				valid = false;
			}
			valid =
				validateDurableObjectExportProperties(
					diagnostics,
					className,
					durableObjectExport,
					["type", "state", "transferred_to"]
				) && valid;
			break;
		}
		case "expecting-transfer": {
			if (
				typeof durableObjectExport.storage !== "string" ||
				!VALID_EXPORT_STORAGES.has(durableObjectExport.storage)
			) {
				diagnostics.errors.push(
					`"exports.${className}.storage" is required for state "expecting-transfer" and must be one of ${ENGLISH.format(VALID_EXPORT_STORAGES)}, but got ${JSON.stringify(durableObjectExport.storage)}`
				);
				valid = false;
			}
			if (
				typeof durableObjectExport.transfer_from !== "string" ||
				durableObjectExport.transfer_from === ""
			) {
				diagnostics.errors.push(
					`"exports.${className}.transfer_from" is required for state "expecting-transfer" and must be a non-empty string.`
				);
				valid = false;
			}
			valid =
				validateDurableObjectExportContainer(
					diagnostics,
					className,
					durableObjectExport
				) && valid;
			valid =
				validateDurableObjectExportProperties(
					diagnostics,
					className,
					durableObjectExport,
					["type", "state", "storage", "transfer_from", "container"]
				) && valid;
			break;
		}
		default: {
			// Need to cast here because we have exhausted all the possible values of `state` in the switch above.
			const state = (durableObjectExport as { state: string }).state;
			diagnostics.errors.push(
				`"exports.${className}.state" must be one of "created", "deleted", "renamed", "transferred", or "expecting-transfer" but got ${JSON.stringify(state)}.`
			);
			valid = false;
		}
	}
	return valid;
}

function validateWorkerExport(
	diagnostics: Diagnostics,
	exportName: string,
	workerExport: { cache?: unknown } & Record<string, unknown>
): boolean {
	let valid = true;

	valid =
		validateAdditionalProperties(
			diagnostics,
			`exports.${exportName}`,
			Object.keys(workerExport),
			["type", "cache"]
		) && valid;

	valid =
		validateWorkerExportCache(
			diagnostics,
			`exports.${exportName}.cache`,
			workerExport.cache
		) && valid;

	return valid;
}

function validateWorkerExportCache(
	diagnostics: Diagnostics,
	field: string,
	value: unknown
): boolean {
	if (value === undefined) {
		return true;
	}

	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		diagnostics.errors.push(
			`"${field}" should be an object but got ${JSON.stringify(value)}.`
		);
		return false;
	}

	const cache = value as Record<string, unknown>;
	let valid = true;

	valid =
		validateRequiredProperty(
			diagnostics,
			field,
			"enabled",
			cache.enabled,
			"boolean"
		) && valid;

	valid =
		validateAdditionalProperties(diagnostics, field, Object.keys(cache), [
			"enabled",
		]) && valid;

	return valid;
}

function validateWorkflowExport(
	diagnostics: Diagnostics,
	exportName: string,
	workflowExport: { name?: unknown } & Record<string, unknown>
): boolean {
	const field = `exports.${exportName}`;
	let valid = true;

	valid =
		validateRequiredProperty(
			diagnostics,
			field,
			"name",
			workflowExport.name,
			"string"
		) && valid;

	if (
		typeof workflowExport.name === "string" &&
		!isValidWorkflowName(workflowExport.name)
	) {
		diagnostics.errors.push(
			`"${field}.name" is invalid. ${workflowNameFormatMessage}`
		);
		valid = false;
	}

	valid =
		validateWorkflowSchedules(diagnostics, field, "export", workflowExport) &&
		valid;
	valid =
		validateWorkflowLimits(diagnostics, field, "export", workflowExport) &&
		valid;
	valid =
		validateWorkflowDefaultRetention(
			diagnostics,
			field,
			"export",
			workflowExport
		) && valid;
	valid =
		validateWorkflowConcurrency(diagnostics, field, "export", workflowExport) &&
		valid;
	valid =
		validateWorkflowJurisdiction(
			diagnostics,
			field,
			"export",
			workflowExport
		) && valid;

	valid =
		validateAdditionalProperties(
			diagnostics,
			field,
			Object.keys(workflowExport),
			[
				"type",
				"name",
				"limits",
				"concurrency",
				"schedules",
				"default_retention",
				"jurisdiction",
			]
		) && valid;

	return valid;
}

const validateExports: ValidatorFn = (diagnostics, field, value) => {
	if (value === undefined || value === null) {
		return true;
	}
	if (typeof value !== "object" || Array.isArray(value)) {
		diagnostics.errors.push(
			`The optional "${field}" field should be an object keyed by class name, but got ${JSON.stringify(
				value
			)}`
		);
		return false;
	}

	let valid = true;
	for (const [exportName, exportConfig] of Object.entries(value)) {
		if (typeof exportConfig !== "object" || exportConfig === null) {
			diagnostics.errors.push(
				`"exports.${exportName}" should be an object but got ${JSON.stringify(
					exportConfig
				)}.`
			);
			valid = false;
			continue;
		}
		if (exportConfig.type === "durable-object") {
			valid =
				validateDurableObjectExport(diagnostics, exportName, exportConfig) &&
				valid;
		} else if (exportConfig.type === "worker") {
			valid =
				validateWorkerExport(diagnostics, exportName, exportConfig) && valid;
		} else if (exportConfig.type === "workflow") {
			valid =
				validateWorkflowExport(diagnostics, exportName, exportConfig) && valid;
		} else {
			valid = false;
			diagnostics.errors.push(
				`"exports.${exportName}.type" must be "durable-object", "worker", or "workflow", but got ${JSON.stringify(exportConfig.type)}.`
			);
		}
	}

	return valid;
};

const CONTAINER_OBSERVABILITY_TARGET_INSTANCE_PERCENTAGE_MIN = 1;
const CONTAINER_OBSERVABILITY_TARGET_INSTANCE_PERCENTAGE_MAX = 99;
const CONTAINER_OBSERVABILITY_TARGET_INSTANCE_COUNT_MIN = 1;

function isContainerObservabilityEnabled(
	observability: ContainerObservability | undefined
): boolean {
	return (
		observability?.logs?.enabled === true || observability?.enabled === true
	);
}

function hasConflictingContainerObservabilityEnabledValues(
	observability: ContainerObservability
): boolean {
	return (
		typeof observability.enabled === "boolean" &&
		typeof observability.logs?.enabled === "boolean" &&
		observability.enabled !== observability.logs.enabled
	);
}

const validateContainerObservability: ValidatorFn = (
	diagnostics,
	field,
	value
) => {
	if (value === undefined) {
		return true;
	}

	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		diagnostics.errors.push(
			`"${field}" should be an object but got ${JSON.stringify(value)}.`
		);
		return false;
	}

	const val = value as ContainerObservability;
	let isValid = true;

	isValid =
		validateOptionalProperty(
			diagnostics,
			field,
			"enabled",
			val.enabled,
			"boolean"
		) && isValid;

	if (val.logs !== undefined) {
		if (
			typeof val.logs !== "object" ||
			val.logs === null ||
			Array.isArray(val.logs)
		) {
			diagnostics.errors.push(
				`Expected "${field}.logs" to be of type object but got ${JSON.stringify(
					val.logs
				)}.`
			);
			isValid = false;
		} else {
			isValid =
				validateOptionalProperty(
					diagnostics,
					field,
					"logs.enabled",
					val.logs.enabled,
					"boolean"
				) && isValid;

			isValid =
				validateAdditionalProperties(
					diagnostics,
					`${field}.logs`,
					Object.keys(val.logs),
					["enabled"]
				) && isValid;
		}
	}

	if (
		val.enabled === undefined &&
		val.target_instance_percentage === undefined &&
		val.target_instance_count === undefined &&
		(val.logs === undefined ||
			(typeof val.logs === "object" &&
				val.logs !== null &&
				!Array.isArray(val.logs) &&
				val.logs.enabled === undefined))
	) {
		isValid =
			validateAtLeastOnePropertyRequired(diagnostics, field, [
				{
					key: "enabled",
					value: val.enabled,
					type: "boolean",
				},
				{
					key: "logs.enabled",
					value: val.logs?.enabled,
					type: "boolean",
				},
			]) && isValid;
	}

	isValid =
		validateOptionalProperty(
			diagnostics,
			field,
			"target_instance_percentage",
			val.target_instance_percentage,
			"number"
		) && isValid;

	isValid =
		validateOptionalProperty(
			diagnostics,
			field,
			"target_instance_count",
			val.target_instance_count,
			"number"
		) && isValid;

	isValid =
		validateAdditionalProperties(diagnostics, field, Object.keys(val), [
			"enabled",
			"logs",
			"target_instance_percentage",
			"target_instance_count",
		]) && isValid;

	if (hasConflictingContainerObservabilityEnabledValues(val)) {
		diagnostics.errors.push(
			`"${field}.enabled" and "${field}.logs.enabled" cannot be set to different values.`
		);
		isValid = false;
	}

	if (
		val.target_instance_percentage !== undefined &&
		val.target_instance_count !== undefined
	) {
		diagnostics.errors.push(
			`"${field}.target_instance_percentage" and "${field}.target_instance_count" cannot both be set.`
		);
		isValid = false;
	}

	if (
		typeof val.target_instance_percentage === "number" &&
		(!Number.isInteger(val.target_instance_percentage) ||
			val.target_instance_percentage <
				CONTAINER_OBSERVABILITY_TARGET_INSTANCE_PERCENTAGE_MIN ||
			val.target_instance_percentage >
				CONTAINER_OBSERVABILITY_TARGET_INSTANCE_PERCENTAGE_MAX)
	) {
		diagnostics.errors.push(
			`"${field}.target_instance_percentage" must be an integer between ${CONTAINER_OBSERVABILITY_TARGET_INSTANCE_PERCENTAGE_MIN} and ${CONTAINER_OBSERVABILITY_TARGET_INSTANCE_PERCENTAGE_MAX} inclusive.`
		);
		isValid = false;
	}

	if (
		typeof val.target_instance_count === "number" &&
		(!Number.isInteger(val.target_instance_count) ||
			val.target_instance_count <
				CONTAINER_OBSERVABILITY_TARGET_INSTANCE_COUNT_MIN)
	) {
		diagnostics.errors.push(
			`"${field}.target_instance_count" must be a positive integer.`
		);
		isValid = false;
	}

	const observabilityEnabled = isContainerObservabilityEnabled(val);

	if (val.target_instance_percentage !== undefined && !observabilityEnabled) {
		diagnostics.errors.push(
			`"${field}.target_instance_percentage" requires "${field}.enabled" or "${field}.logs.enabled" to be true because container observability overrides root observability.`
		);
		isValid = false;
	}

	if (val.target_instance_count !== undefined && !observabilityEnabled) {
		diagnostics.errors.push(
			`"${field}.target_instance_count" requires "${field}.enabled" or "${field}.logs.enabled" to be true because container observability overrides root observability.`
		);
		isValid = false;
	}

	return isValid;
};

const validateObservability: ValidatorFn = (diagnostics, field, value) => {
	if (value === undefined) {
		return true;
	}

	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"${field}" should be an object but got ${JSON.stringify(value)}.`
		);
		return false;
	}

	const val = value as Observability;
	let isValid = true;

	/**
	 * At least one observability feature's enabled flag must be defined.
	 */
	isValid =
		validateAtLeastOnePropertyRequired(diagnostics, field, [
			{
				key: "enabled",
				value: val.enabled,
				type: "boolean",
			},
			{
				key: "logs.enabled",
				value: val.logs?.enabled,
				type: "boolean",
			},
			{
				key: "traces.enabled",
				value: val.traces?.enabled,
				type: "boolean",
			},
			{
				key: "issues.enabled",
				value: val.issues?.enabled,
				type: "boolean",
			},
		]) && isValid;

	isValid =
		validateOptionalProperty(
			diagnostics,
			field,
			"head_sampling_rate",
			val.head_sampling_rate,
			"number"
		) && isValid;

	isValid =
		validateOptionalProperty(
			diagnostics,
			field,
			"redact_query_string",
			val.redact_query_string,
			"boolean"
		) && isValid;

	const issuesIsObject =
		val.issues === undefined ||
		(val.issues !== null &&
			typeof val.issues === "object" &&
			!Array.isArray(val.issues));
	if (!issuesIsObject) {
		diagnostics.errors.push(
			`"${field}.issues" should be an object but got ${JSON.stringify(val.issues)}.`
		);
		isValid = false;
	}

	isValid =
		validateOptionalProperty(diagnostics, field, "logs", val.logs, "object") &&
		isValid;

	isValid =
		validateOptionalProperty(
			diagnostics,
			field,
			"traces",
			val.traces,
			"object"
		) && isValid;

	isValid =
		validateAdditionalProperties(diagnostics, field, Object.keys(val), [
			"enabled",
			"head_sampling_rate",
			"redact_query_string",
			"issues",
			"logs",
			"traces",
		]) && isValid;

	if (val.issues !== undefined && issuesIsObject) {
		isValid =
			validateOptionalProperty(
				diagnostics,
				`${field}.issues`,
				"enabled",
				val.issues.enabled,
				"boolean"
			) && isValid;
		isValid =
			validateAdditionalProperties(
				diagnostics,
				`${field}.issues`,
				Object.keys(val.issues),
				["enabled"]
			) && isValid;
	}

	/**
	 * Validate the optional nested logs configuration
	 */
	if (typeof val.logs === "object") {
		isValid =
			validateOptionalProperty(
				diagnostics,
				field,
				"logs.enabled",
				val.logs.enabled,
				"boolean"
			) && isValid;

		isValid =
			validateOptionalProperty(
				diagnostics,
				field,
				"logs.head_sampling_rate",
				val.logs.head_sampling_rate,
				"number"
			) && isValid;

		isValid =
			validateOptionalProperty(
				diagnostics,
				field,
				"logs.invocation_logs",
				val.logs.invocation_logs,
				"boolean"
			) && isValid;

		if (val.logs.enabled === false && val.logs.invocation_logs === true) {
			diagnostics.warnings.push(
				`"${field}.logs.invocation_logs" has no effect when "${field}.logs.enabled" is false. Set "${field}.logs.enabled" to true to enable invocation logs.`
			);
		}

		isValid =
			validateOptionalTypedArray(
				diagnostics,
				"logs.destinations",
				val.logs?.destinations,
				"string"
			) && isValid;

		isValid =
			validateOptionalProperty(
				diagnostics,
				field,
				"logs.persist",
				val.logs.persist,
				"boolean"
			) && isValid;

		isValid =
			validateAdditionalProperties(diagnostics, field, Object.keys(val.logs), [
				"enabled",
				"head_sampling_rate",
				"invocation_logs",
				"destinations",
				"persist",
			]) && isValid;
	}

	/**
	 * Validate the optional nested traces configuration
	 */
	if (typeof val.traces === "object") {
		isValid =
			validateOptionalProperty(
				diagnostics,
				field,
				"traces.enabled",
				val.traces.enabled,
				"boolean"
			) && isValid;

		isValid =
			validateOptionalProperty(
				diagnostics,
				field,
				"traces.head_sampling_rate",
				val.traces.head_sampling_rate,
				"number"
			) && isValid;

		isValid =
			validateOptionalTypedArray(
				diagnostics,
				"traces.destinations",
				val.traces?.destinations,
				"string"
			) && isValid;

		isValid =
			validateOptionalProperty(
				diagnostics,
				field,
				"traces.persist",
				val.traces.persist,
				"boolean"
			) && isValid;

		isValid =
			validateAdditionalProperties(
				diagnostics,
				field,
				Object.keys(val.traces),
				["enabled", "head_sampling_rate", "destinations", "persist"]
			) && isValid;
	}

	validateHeadSamplingRate(
		diagnostics,
		field,
		"head_sampling_rate",
		val?.head_sampling_rate
	);
	validateHeadSamplingRate(
		diagnostics,
		field,
		"logs.head_sampling_rate",
		val?.logs?.head_sampling_rate
	);
	validateHeadSamplingRate(
		diagnostics,
		field,
		"traces.head_sampling_rate",
		val?.traces?.head_sampling_rate
	);

	return isValid;
};

function validateHeadSamplingRate(
	diagnostics: Diagnostics,
	container: string,
	key: string,
	samplingRate: number | undefined
) {
	if (samplingRate && (samplingRate < 0 || samplingRate > 1)) {
		diagnostics.errors.push(
			`"${container}.${key}" must be a value between 0 and 1.`
		);
	}
}

const validateAccess: ValidatorFn = (diagnostics, field, value) => {
	if (value === undefined) {
		return true;
	}

	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"${field}" should be an object but got ${JSON.stringify(value)}.`
		);
		return false;
	}

	const val = value as Access;
	let isValid = true;

	isValid =
		validateOptionalProperty(diagnostics, field, "dev", val.dev, "object") &&
		isValid;

	isValid =
		validateAdditionalProperties(diagnostics, field, Object.keys(val), [
			"dev",
		]) && isValid;

	if (typeof val.dev === "object" && val.dev !== null) {
		isValid =
			validateRequiredProperty(
				diagnostics,
				`${field}.dev`,
				"aud",
				val.dev.aud,
				"string"
			) && isValid;

		isValid =
			validateOptionalProperty(
				diagnostics,
				`${field}.dev`,
				"identity",
				val.dev.identity,
				"object"
			) && isValid;

		isValid =
			validateAdditionalProperties(
				diagnostics,
				`${field}.dev`,
				Object.keys(val.dev),
				["aud", "identity"]
			) && isValid;
	}

	return isValid;
};

const validateCache: ValidatorFn = (diagnostics, field, value) => {
	if (value === undefined) {
		return true;
	}

	if (typeof value !== "object" || value === null) {
		diagnostics.errors.push(
			`"${field}" should be an object but got ${JSON.stringify(value)}.`
		);
		return false;
	}

	const val = value as CacheOptions;
	let isValid = true;

	isValid =
		validateRequiredProperty(
			diagnostics,
			field,
			"enabled",
			val.enabled,
			"boolean"
		) && isValid;

	isValid =
		validateOptionalProperty(
			diagnostics,
			field,
			"cross_version_cache",
			val.cross_version_cache,
			"boolean"
		) && isValid;

	isValid =
		validateAdditionalProperties(diagnostics, field, Object.keys(val), [
			"enabled",
			"cross_version_cache",
		]) && isValid;

	return isValid;
};

/**
 * Emit a warning if a local Durable Object binding is not covered by either a
 * live `exports` entry or a `migrations` block.
 */
function warnIfDurableObjectsHaveNoLifecycleConfig(
	diagnostics: Diagnostics,
	durableObjects: Config["durable_objects"],
	migrations: Config["migrations"],
	exports: Config["exports"],
	configPath: string | undefined
) {
	if (
		!Array.isArray(durableObjects.bindings) ||
		durableObjects.bindings.length === 0
	) {
		return;
	}

	// intrinsic [durable_objects] implies [migrations] (or `exports`)
	const exportedDurableObjects = durableObjects.bindings.filter(
		(binding) => !binding.script_name
	);
	// Tombstones do not cover a local binding because the class is being
	// retired or moved.
	const exportsCovers = (className: string) => {
		const entry = exports?.[className];
		if (entry === undefined || entry.type !== "durable-object") {
			return false;
		}
		return isLiveDurableObjectExport(entry);
	};
	const uncoveredByExports = exportedDurableObjects.filter(
		(binding) =>
			typeof binding.class_name !== "string" ||
			!exportsCovers(binding.class_name)
	);

	if (uncoveredByExports.length === 0 || migrations.length > 0) {
		return;
	}
	if (
		uncoveredByExports.some(
			(exportedDurableObject) =>
				typeof exportedDurableObject.class_name !== "string"
		)
	) {
		return;
	}

	const durableObjectClassnames = uncoveredByExports.map(
		(durable) => durable.class_name
	) as string[];

	const suggestedExports: NonNullable<RawConfig["exports"]> = {};
	for (const className of durableObjectClassnames) {
		suggestedExports[className] = {
			type: "durable-object",
			storage: "sqlite",
		};
	}

	diagnostics.warnings.push(dedent`
	In your ${configFileName(configPath)} file, you have configured \`durable_objects\` exported by this Worker (${durableObjectClassnames.join(", ")}), but no live \`exports\` entry for them. This may not work as expected until you add a live \`durable-object\` entry to \`exports\` for each. Add the following configuration:

	\`\`\`
	${formatConfigSnippet({ exports: suggestedExports }, configPath)}
	\`\`\``);
}

/**
 * `migrations` and `exports` are mutually exclusive ways to declare Durable
 * Object lifecycle. Validate this before any upload starts.
 */
function errorIfMigrationsAndExportsBothSet(
	diagnostics: Diagnostics,
	migrations: Config["migrations"],
	exports: Config["exports"]
) {
	if (
		migrations.length > 0 &&
		exports !== undefined &&
		Object.values(exports).some((entry) => entry.type === "durable-object")
	) {
		diagnostics.errors.push(
			`\`migrations\` and \`exports\` are mutually exclusive. Choose one or the other to declare your Durable Object lifecycle, but not both.`
		);
	}
}

/**
 * Two exports cannot share a Workflow name. Whether a `workflows` binding
 * agrees with an export of the same name is checked at deploy time, since it
 * depends on the name the Worker is deployed under.
 */
function validateWorkflowExportConflicts(
	diagnostics: Diagnostics,
	exports: Config["exports"]
) {
	const classNamesByWorkflowName = new Map<string, string>();
	for (const [className, workflowExport] of Object.entries(
		partitionExports(exports).workflow
	)) {
		if (typeof workflowExport.name !== "string") {
			continue;
		}
		const existing = classNamesByWorkflowName.get(workflowExport.name);
		if (existing !== undefined) {
			diagnostics.errors.push(
				`"exports.${existing}" and "exports.${className}" both declare the Workflow "${workflowExport.name}". Workflow names must be unique.`
			);
			continue;
		}
		classNamesByWorkflowName.set(workflowExport.name, className);
	}
}

/**
 * A container is linked to a Durable Object from exactly one direction: either
 * the container names the class via `containers[].class_name`, or the Durable
 * Object names the container via `exports[Class].container`. Validate that the
 * two arrays agree.
 *
 * The relationship is one-to-one in both directions: a container backs at most
 * one Durable Object, and a Durable Object has at most one container. workerd
 * attaches a single container per Durable Object namespace, and in local dev
 * every container for a class builds into the same image tag, so a second
 * container for the same class cannot be honoured.
 *
 * Containers require SQLite-backed Durable Objects. That requirement is checked
 * here for containers linked via `class_name`, and by
 * {@link validateDurableObjectExportContainer} for the other direction, so the
 * combination is rejected however the link is expressed.
 */
function validateContainerExportLinks(
	diagnostics: Diagnostics,
	containers: Config["containers"],
	exports: Config["exports"],
	containersDeclaredElsewhere: boolean
) {
	if (containers !== undefined && !Array.isArray(containers)) {
		// `validateContainerApp` has already reported the non-array `containers`.
		return;
	}

	if (containers === undefined && containersDeclaredElsewhere) {
		// `containers` is declared at a different environment level, so this level
		// only sees half of the link, and cross-checking `exports` against an empty
		// container list would report a link that resolves where the containers are
		// declared. Every check below either iterates `containers`, or concerns
		// containers this level does not have, so nothing is left to validate here.
		return;
	}

	const containersByName = new Map<string, ContainerApp>();
	const duplicateNames = new Set<string>();
	for (const container of containers ?? []) {
		// A non-string name has already been reported by `validateContainerApp`.
		if (typeof container.name !== "string") {
			continue;
		}
		if (containersByName.has(container.name)) {
			duplicateNames.add(container.name);
		} else {
			containersByName.set(container.name, container);
		}
	}
	for (const name of [...duplicateNames].sort()) {
		diagnostics.errors.push(
			`"containers" contains more than one container named "${name}". Container names must be unique.`
		);
	}

	const containerCountByClassName = new Map<string, number>();
	for (const container of containers ?? []) {
		// A non-string class_name has already been reported by `validateContainerApp`.
		if (typeof container.class_name !== "string") {
			continue;
		}
		containerCountByClassName.set(
			container.class_name,
			(containerCountByClassName.get(container.class_name) ?? 0) + 1
		);
	}
	const overSubscribedClassNames = new Set(
		[...containerCountByClassName]
			.filter(([, count]) => count > 1)
			.map(([className]) => className)
	);
	for (const className of [...overSubscribedClassNames].sort()) {
		diagnostics.errors.push(
			`More than one container is attached to the Durable Object "${className}". A Durable Object can only have one container attached to it.`
		);
	}

	const durableObjectExports = getDurableObjectExports(exports);
	const liveExportClassNames = new Set<string>();
	const classNamesByContainerName = new Map<string, string[]>();
	for (const [className, entry] of Object.entries(durableObjectExports)) {
		if (
			entry.state !== undefined &&
			entry.state !== "created" &&
			entry.state !== "expecting-transfer"
		) {
			// `container` is forbidden on tombstones, which is reported separately.
			continue;
		}
		liveExportClassNames.add(className);

		// A non-string container reference has already been reported by
		// `validateDurableObjectExportContainer`.
		if (typeof entry.container !== "string" || entry.container === "") {
			continue;
		}
		if (!containersByName.has(entry.container)) {
			diagnostics.errors.push(
				`"exports.${className}.container" references a container named "${entry.container}", but no container with that name is defined in "containers".`
			);
			continue;
		}
		classNamesByContainerName.set(entry.container, [
			...(classNamesByContainerName.get(entry.container) ?? []),
			className,
		]);
	}

	for (const [containerName, classNames] of classNamesByContainerName) {
		if (classNames.length > 1) {
			diagnostics.errors.push(
				`The container "${containerName}" is referenced by more than one Durable Object export (${classNames.join(", ")}). A container can only back a single Durable Object.`
			);
		}
	}

	const containerNameToClassName = getContainerNameToClassNameMap(exports);
	const usesDurableObjectExports = Object.keys(durableObjectExports).length > 0;

	for (const container of containers ?? []) {
		if (typeof container.name !== "string") {
			continue;
		}

		if (container.class_name === undefined) {
			if (!containerNameToClassName.has(container.name)) {
				diagnostics.errors.push(
					`The container "${container.name}" is not linked to a Durable Object. Either set "containers.class_name", or reference this container from a Durable Object's \`exports\` entry via its "container" field.`
				);
			}
			continue;
		}

		if (overSubscribedClassNames.has(container.class_name)) {
			// Already reported above. The checks below compare this container against
			// the class's single `container` field, which a sibling may legitimately
			// own, so they would add noise on top of the real error.
			continue;
		}

		// The two directions can disagree in two ways, and each needs checking
		// separately: the class this container names may point at a *different*
		// container, or a *different* class may claim this container.
		const exportEntry = durableObjectExports[container.class_name];
		const referencedContainerName =
			exportEntry !== undefined && "container" in exportEntry
				? exportEntry.container
				: undefined;

		if (
			typeof referencedContainerName === "string" &&
			referencedContainerName !== container.name
		) {
			diagnostics.errors.push(
				`The container "${container.name}" sets "class_name" to "${container.class_name}", but "exports.${container.class_name}.container" is "${referencedContainerName}". A Durable Object and its container must reference each other consistently.`
			);
			continue;
		}

		// When several exports claim this container, the duplicate-claim error above
		// already reports it. Singling one of them out as *the* conflicting class
		// here would depend on the order of the keys in `exports`.
		const claimingClassNames = classNamesByContainerName.get(container.name);
		const claimingClassName =
			claimingClassNames?.length === 1 ? claimingClassNames[0] : undefined;
		if (
			claimingClassName !== undefined &&
			claimingClassName !== container.class_name
		) {
			diagnostics.errors.push(
				`The container "${container.name}" sets "class_name" to "${container.class_name}", but "exports.${claimingClassName}.container" references it. A Durable Object and its container must reference each other consistently.`
			);
			continue;
		}

		// Only enforced when the declarative `exports` flow is in use. The legacy
		// `migrations` flow silently ignores containers whose class it does not know
		// about, and we must not break those configs.
		if (
			usesDurableObjectExports &&
			!liveExportClassNames.has(container.class_name)
		) {
			diagnostics.errors.push(
				`The container "${container.name}" sets "class_name" to "${container.class_name}", but "exports" has no live "durable-object" entry for "${container.class_name}".`
			);
			continue;
		}

		// Only reachable when the class has a live export, whose storage is
		// therefore known. When that export names this container itself,
		// `validateDurableObjectExportContainer` has already reported the same
		// problem against `exports.<Class>.container`.
		if (
			referencedContainerName === undefined &&
			exportEntry !== undefined &&
			"storage" in exportEntry &&
			exportEntry.storage === "legacy-kv"
		) {
			diagnostics.errors.push(
				`The container "${container.name}" sets "class_name" to "${container.class_name}", but "exports.${container.class_name}.storage" is "legacy-kv". Containers are not supported on Durable Objects using the "legacy-kv" storage backend.`
			);
		}
	}
}

const validatePythonModules: ValidatorFn = (
	diagnostics,
	field,
	value,
	topLevelEnv
) => {
	if (value === undefined) {
		return true;
	}

	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		diagnostics.errors.push(
			`"${field}" should be an object but got ${JSON.stringify(value)}.`
		);
		return false;
	}

	const val = value as { exclude?: unknown };
	if (!("exclude" in val)) {
		return false;
	}

	if (
		!isStringArray(diagnostics, `${field}.exclude`, val.exclude, topLevelEnv)
	) {
		return false;
	}

	return true;
};

function isRemoteValid(
	targetObject: object,
	fieldPath: string,
	diagnostics: Diagnostics
) {
	if (!isOptionalProperty(targetObject, "remote", "boolean")) {
		diagnostics.errors.push(
			`"${fieldPath}" should, optionally, have a boolean "remote" field but got ${JSON.stringify(
				targetObject
			)}.`
		);
		return false;
	}

	return true;
}

/**
 * Returns whether the provided `imagePath` is a path to a Dockerfile.
 *
 * @param imagePath path to Dockerfile or image registry path
 * @param configPath path to the wrangler config file, if any
 * @returns `true` if it is a dockerfile, `false` if it is a registry link, throws if neither
 */
export function isDockerfile(
	imagePath: string,
	configPath: string | undefined
): boolean {
	const baseDir = configPath ? path.dirname(configPath) : process.cwd();
	const maybeDockerfile = path.resolve(baseDir, imagePath);
	if (fs.existsSync(maybeDockerfile)) {
		if (isDirectory(maybeDockerfile)) {
			throw new UserError(
				`${imagePath} is a directory, you should specify a path to the Dockerfile`,
				{ telemetryMessage: false }
			);
		}
		return true;
	}

	const errorPrefix = `The image "${imagePath}" does not appear to be a valid path to a Dockerfile, or a valid image registry path:\n`;
	// not found, not a dockerfile, let's try parsing the image ref as an URL?
	try {
		new URL(`https://${imagePath}`);
	} catch (e) {
		if (e instanceof Error) {
			throw new UserError(errorPrefix + e.message, {
				telemetryMessage: false,
			});
		}
		throw e;
	}
	const imageParts = imagePath.split("/");

	if (!imageParts[imageParts.length - 1]?.includes(":")) {
		throw new UserError(
			errorPrefix +
				`If this is an image registry path, it needs to include at least a tag ':' (e.g: docker.io/httpd:1)`,
			{ telemetryMessage: false }
		);
	}
	// validate URL
	if (imagePath.includes("://")) {
		throw new UserError(
			errorPrefix +
				`Image reference should not include the protocol part (e.g: docker.io/httpd:1, not https://docker.io/httpd:1)`,
			{ telemetryMessage: false }
		);
	}
	return false;
}
