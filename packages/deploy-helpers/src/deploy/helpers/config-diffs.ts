import assert from "node:assert";
import { isDeepStrictEqual } from "node:util";
import { getSubdomainValuesAPIMock } from "../../triggers/deploy";
import {
	diffJsonObjects,
	isModifiedDiffValue,
	isNonDestructive,
} from "./diff-json";
import type { JsonLike } from "./diff-json";
import type {
	Config,
	ConfigBindingFieldName,
	RawConfig,
	Route,
} from "@cloudflare/workers-utils/config";

// Exhaustive map of all binding keys in CfWorkerInit["bindings"].
// When a new binding type is added, TypeScript will error here until it is handled.
const reorderableBindings = {
	// Top-level binding arrays
	kv_namespaces: true,
	r2_buckets: true,
	d1_databases: true,
	services: true,
	send_email: true,
	vectorize: true,
	ai_search_namespaces: true,
	ai_search: true,
	agent_memory: true,
	hyperdrive: true,
	workflows: true,
	dispatch_namespaces: true,
	mtls_certificates: true,
	pipelines: true,
	k2: true,
	secrets_store_secrets: true,
	artifacts: true,
	ratelimits: true,
	analytics_engine_datasets: true,
	unsafe_hello_world: true,
	flagship: true,
	realtimekit: true,
	worker_loaders: true,
	vpc_services: true,
	vpc_networks: true,
	oidc_tokens: true,
	federated_credentials: true,

	// Wrapper objects containing binding arrays
	durable_objects: true,
	queues: true,
	logfwdr: true,

	// Non-array bindings (nothing to reorder)
	vars: false,
	json_vars: false,
	wasm_modules: false,
	text_blobs: false,
	data_blobs: false,
	browser: false,
	analytics: false,
	ai: false,
	images: false,
	stream: false,
	media: false,
	otlp: false,
	version_metadata: false,
	unsafe: false,
	assets: false,
} satisfies Record<ConfigBindingFieldName, boolean>;

/** Extracts the keys of T whose values are `true` */
type ReorderableKeys<T extends Record<string, boolean>> = {
	[K in keyof T]: T[K] extends true ? K : never;
}[keyof T];

/**
 * Object representing the difference of two configuration objects.
 */
type ConfigDiff = {
	/** The actual (raw) computed diff of the two objects */
	diff: Record<string, JsonLike> | null;
	/** Variable edits, keyed by exact binding name rather than by display diff key. */
	variablePatch?: VariablePatch;
	/**
	 * Flag indicating whether the difference includes some destructive changes.
	 *
	 * In other words, if the second config is not applying any change or only adding options, such diff is considered non destructive, on the other hand if the config is removing or modifying values it is considered destructive instead.
	 */
	nonDestructive: boolean;
};

type VariablePatch = Partial<
	Record<"vars" | "json_vars", Record<string, JsonLike>>
>;

/**
 * Computes the difference between a remote representation of a Worker's config and a local configuration.
 *
 * @param remoteConfig The remote representation of a Worker's config
 * @param localResolvedConfig The local (resolved) config
 * @returns Object containing the diffing information
 */
export function getRemoteConfigDiff(
	remoteConfig: RawConfig,
	localResolvedConfig: Config
): ConfigDiff {
	const normalizedLocalConfig =
		normalizeLocalResolvedConfigAsRemote(localResolvedConfig);
	if (
		remoteConfig.json_vars !== undefined ||
		localResolvedConfig.json_vars !== undefined
	) {
		normalizedLocalConfig.json_vars ??= {};
	}
	const normalizedRemoteConfig = normalizeRemoteConfigAsResolvedLocal(
		remoteConfig,
		normalizedLocalConfig
	);

	// The API omits unset optional binding fields while our mapped and resolved configs
	// can carry them as `undefined`, both mean the same thing so they must not show as a diff
	const diff = diffJsonObjects(
		omitUndefinedProperties(
			normalizedRemoteConfig as unknown as Record<string, JsonLike>
		),
		omitUndefinedProperties(
			normalizedLocalConfig as unknown as Record<string, JsonLike>
		)
	);
	const { vars, json_vars, ...otherDiff } = diff ?? {};
	const variables = compareVariables(
		normalizedRemoteConfig,
		normalizedLocalConfig
	);

	return {
		diff,
		nonDestructive: variables.nonDestructive && isNonDestructive(otherDiff),
		...(variables.patch && { variablePatch: variables.patch }),
	};
}

/** Compares variables by exact name and prepares a patch to restore their remote values. */
function compareVariables(
	remoteConfig: Pick<RawConfig, "vars" | "json_vars">,
	localConfig: Pick<RawConfig, "vars" | "json_vars">
): { nonDestructive: boolean; patch?: VariablePatch } {
	let nonDestructive = true;
	const edits = {
		vars: new Map<string, JsonLike>(),
		json_vars: new Map<string, JsonLike>(),
	};
	for (const [restoreField, removeField] of [
		["vars", "json_vars"],
		["json_vars", "vars"],
	] as const) {
		const localVariables = localConfig[restoreField] ?? {};
		const localOtherVariables = localConfig[removeField] ?? {};
		for (const [name, value] of Object.entries(
			remoteConfig[restoreField] ?? {}
		)) {
			if (Object.hasOwn(localVariables, name)) {
				const remoteValue = omitUndefinedProperties(value);
				const localValue = omitUndefinedProperties(localVariables[name]);
				if (isDeepStrictEqual(remoteValue, localValue)) {
					continue;
				}
				nonDestructive &&= isNonDestructive(
					diffJsonObjects({ value: remoteValue }, { value: localValue })
				);
			} else {
				nonDestructive = false;
			}
			edits[restoreField].set(name, value);
			if (Object.hasOwn(localOtherVariables, name)) {
				edits[removeField].set(name, undefined);
			}
		}
	}
	if (edits.vars.size || edits.json_vars.size) {
		return {
			nonDestructive,
			patch: {
				...(edits.vars.size && { vars: Object.fromEntries(edits.vars) }),
				...(edits.json_vars.size && {
					json_vars: Object.fromEntries(edits.json_vars),
				}),
			},
		};
	}
	return { nonDestructive };
}

/**
 * Recursively removes the object properties whose value is `undefined`.
 *
 * @param value The target value
 * @returns A copy of the value without `undefined` object properties
 */
function omitUndefinedProperties<T extends JsonLike>(value: T): T {
	if (Array.isArray(value)) {
		return value.map(omitUndefinedProperties) as T;
	}
	if (value === null || typeof value !== "object") {
		return value;
	}
	return Object.fromEntries(
		Object.entries(value)
			.filter(([, fieldValue]) => fieldValue !== undefined)
			.map(([key, fieldValue]) => [key, omitUndefinedProperties(fieldValue)])
	) as T;
}

/**
 * Normalized a local (resolved) config object so that it can be compared against
 * the remote config object. This mainly means resolving and setting defaults to
 * the local configuration to match the values in the remote one.
 *
 * @param localResolvedConfig The local (resolved) config object to normalize
 * @returns The normalized config
 */
function normalizeLocalResolvedConfigAsRemote(
	localResolvedConfig: Config
): Config {
	const subdomainValues = getSubdomainValuesAPIMock(
		localResolvedConfig.workers_dev,
		localResolvedConfig.preview_urls,
		localResolvedConfig.routes ?? []
	);
	const normalizedConfig: Config = {
		...structuredClone(localResolvedConfig),
		workers_dev: subdomainValues.workers_dev,
		preview_urls: subdomainValues.preview_urls,
		observability: normalizeObservability(localResolvedConfig.observability),
		routes: localResolvedConfig.routes?.map(normalizeCustomDomainRoute),
	};

	removeRemoteConfigFieldFromBindings(normalizedConfig);

	// Currently remotely we only get the assets' binding name, so we need remove
	// everything else, if present, from the local one
	if (normalizedConfig.assets) {
		normalizedConfig.assets = {
			binding: normalizedConfig.assets.binding,
		};
	}

	return normalizedConfig;
}

/** Fill in effective custom-domain defaults without changing ordinary Worker routes. */
function normalizeCustomDomainRoute(route: Route): Route {
	if (typeof route === "string" || !route.custom_domain) {
		return route;
	}

	return {
		...route,
		enabled: ("enabled" in route ? route.enabled : undefined) ?? true,
		previews_enabled:
			("previews_enabled" in route ? route.previews_enabled : undefined) ??
			false,
	};
}

/**
 * Ignore a zone name inferred by Cloudflare only when the matching local custom
 * domain leaves zone resolution implicit. Explicit zone choices must still diff.
 */
function normalizeRemoteCustomDomainRoute(
	route: Route,
	localRoutes: Route[]
): Route {
	const normalized = normalizeCustomDomainRoute(route);
	if (
		typeof normalized === "string" ||
		!normalized.custom_domain ||
		!("zone_name" in normalized)
	) {
		return normalized;
	}

	const matching = localRoutes.find(
		(candidate) =>
			typeof candidate !== "string" &&
			candidate.custom_domain &&
			candidate.pattern === normalized.pattern
	);
	if (
		matching &&
		typeof matching !== "string" &&
		(!("zone_name" in matching) || matching.zone_name === undefined) &&
		(!("zone_id" in matching) || matching.zone_id === undefined) &&
		(normalized.pattern === normalized.zone_name ||
			normalized.pattern.endsWith(`.${normalized.zone_name}`))
	) {
		const { zone_name: _, ...withoutInferredZone } = normalized;
		return { ...withoutInferredZone, custom_domain: true };
	}

	return normalized;
}

/**
 * Given a configuration object removes all the `remote` config settings from all the bindings
 * in the configuration (this is used as part of the config normalization since the `remote`
 * key is not present in the remote configuration object)
 *
 * @param normalizedConfig The target configuration object (which gets updated side-effectfully)
 */
function removeRemoteConfigFieldFromBindings(normalizedConfig: Config): void {
	for (const bindingField of [
		"kv_namespaces",
		"r2_buckets",
		"d1_databases",
	] as const) {
		if (normalizedConfig[bindingField]?.length) {
			normalizedConfig[bindingField] = normalizedConfig[bindingField].map(
				({ remote: _, ...binding }) => binding
			);
		}
	}

	if (normalizedConfig.services?.length) {
		normalizedConfig.services = normalizedConfig.services.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.vpc_services?.length) {
		normalizedConfig.vpc_services = normalizedConfig.vpc_services.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.vpc_networks?.length) {
		normalizedConfig.vpc_networks = normalizedConfig.vpc_networks.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.dispatch_namespaces?.length) {
		normalizedConfig.dispatch_namespaces =
			normalizedConfig.dispatch_namespaces.map(
				({ remote: _, ...binding }) => binding
			);
	}

	if (normalizedConfig.mtls_certificates?.length) {
		normalizedConfig.mtls_certificates = normalizedConfig.mtls_certificates.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.pipelines?.length) {
		normalizedConfig.pipelines = normalizedConfig.pipelines.map(
			({ remote: _, ...binding }) => binding
		);
	}
	if (normalizedConfig.k2?.length) {
		normalizedConfig.k2 = normalizedConfig.k2.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.vectorize?.length) {
		normalizedConfig.vectorize = normalizedConfig.vectorize.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.queues?.producers?.length) {
		normalizedConfig.queues.producers = normalizedConfig.queues.producers.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.send_email) {
		normalizedConfig.send_email = normalizedConfig.send_email.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.ai_search_namespaces?.length) {
		normalizedConfig.ai_search_namespaces =
			normalizedConfig.ai_search_namespaces.map(
				({ remote: _, ...binding }) => binding
			);
	}

	if (normalizedConfig.ai_search?.length) {
		normalizedConfig.ai_search = normalizedConfig.ai_search.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.agent_memory?.length) {
		normalizedConfig.agent_memory = normalizedConfig.agent_memory.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.flagship?.length) {
		normalizedConfig.flagship = normalizedConfig.flagship.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.realtimekit?.length) {
		normalizedConfig.realtimekit = normalizedConfig.realtimekit.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.artifacts?.length) {
		normalizedConfig.artifacts = normalizedConfig.artifacts.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.oidc_tokens?.length) {
		normalizedConfig.oidc_tokens = normalizedConfig.oidc_tokens.map(
			({ remote: _, ...binding }) => binding
		);
	}

	if (normalizedConfig.federated_credentials?.length) {
		normalizedConfig.federated_credentials =
			normalizedConfig.federated_credentials.map(
				({ remote: _, ...binding }) => binding
			);
	}

	const singleBindingFields = [
		"browser",
		"analytics",
		"ai",
		"images",
		"stream",
		"media",
		"otlp",
	] as const;
	for (const singleBindingField of singleBindingFields) {
		if (
			normalizedConfig[singleBindingField] &&
			"remote" in normalizedConfig[singleBindingField]
		) {
			delete normalizedConfig[singleBindingField].remote;
		}
	}

	// `url_transformations` isn't part of the deployed Worker's settings, so it
	// would always appear as a local-only difference
	if (normalizedConfig.images) {
		delete normalizedConfig.images.url_transformations;
		if (normalizedConfig.images.binding === undefined) {
			delete normalizedConfig.images;
		}
	}
}

/**
 * Normalizes an observability config object (either the remote or resolved local one) to a fully filled form, this
 * helps us resolve any inconsistencies between the local and remote default values.
 *
 * @param obs The observability config object to normalize
 * @returns The normalized observability object
 */
function normalizeObservability(
	obs: RawConfig["observability"]
): Config["observability"] {
	const normalized = structuredClone(obs);

	const enabled = obs?.enabled === true ? true : false;

	const fullObservabilityDefaults = {
		enabled,
		head_sampling_rate: 1,
		redact_query_string: false,
		logs: {
			enabled,
			head_sampling_rate: 1,
			invocation_logs: true,
			persist: true,
		},
		traces: { enabled: false, persist: true, head_sampling_rate: 1 },
	} as const;

	if (!normalized) {
		return fullObservabilityDefaults;
	}

	const fillUndefinedFields = (
		target: Record<string, unknown>,
		defaults: Record<string, unknown>
	) => {
		Object.entries(defaults).forEach(([key, value]) => {
			if (target[key] === undefined) {
				target[key] = value;
				return;
			}

			if (
				typeof value === "object" &&
				value !== null &&
				typeof target[key] === "object" &&
				target[key] !== null
			) {
				fillUndefinedFields(
					target[key] as Record<string, unknown>,
					value as Record<string, unknown>
				);
			}
		});
	};

	fillUndefinedFields(
		normalized as Record<string, unknown>,
		fullObservabilityDefaults
	);

	return normalized;
}

/**
 * Normalizes a remote config object (or more precisely our representation of it) into an object that can be
 * compared to the local target config.
 *
 * The normalization is comprized of:
 *  - making sure that the various config fields are in the same order
 *  - adding to the remote config object all the non-remote config keys
 *  - removing from the remote config all the default values that in the local config are either not present or undefined
 *
 * @param remoteConfig The remote config object to normalize
 * @param localConfig The target/local (resolved) config object
 * @returns The remote config object normalized and ready to be compared with the local one
 */
function normalizeRemoteConfigAsResolvedLocal(
	remoteConfig: RawConfig,
	localConfig: Config
): Config {
	let normalizedRemote = {} as Config;

	// We start by adding all the local configs to the normalized remote config object
	// in this way we can make sure that local-only configurations are not shown as
	// differences between local and remote configs
	Object.entries(localConfig).forEach(([key, value]) => {
		if (
			// We want to skip observability since it has a remote default behavior
			// different from that of wrangler
			key !== "observability" &&
			// We want to skip assets since it is a special case, the issue being that
			// remotely assets configs only include at most the binding name and we
			// already address that in the local config normalization already
			key !== "assets"
		) {
			(normalizedRemote as unknown as Record<string, unknown>)[key] = value;
		}
	});

	// We then override the configs present in the remote config object
	Object.entries(remoteConfig).forEach(([key, value]) => {
		if (key !== "main" && value !== undefined) {
			(normalizedRemote as unknown as Record<string, unknown>)[key] = value;
		}
	});
	if (
		remoteConfig.json_vars !== undefined ||
		localConfig.json_vars !== undefined
	) {
		normalizedRemote.vars = remoteConfig.vars ?? {};
		normalizedRemote.json_vars = remoteConfig.json_vars ?? {};
	}

	normalizedRemote.observability = normalizeObservability(
		normalizedRemote.observability
	);
	normalizedRemote.routes = normalizedRemote.routes?.map((route) =>
		normalizeRemoteCustomDomainRoute(route, localConfig.routes ?? [])
	);

	// We reorder the remote config so that its ordering follows that
	// of the local one (this ensures that the diff users see lists
	// the configuration options in the same order as their config file)
	normalizedRemote = orderObjectFields(
		normalizedRemote as unknown as Record<string, unknown>,
		localConfig as unknown as Record<string, unknown>
	) as unknown as Config;

	// Reorder binding arrays to match local's order so the diff is intuitive.
	// Binding array order doesn't matter semantically, but positional diffing
	// would show spurious changes if the same elements appear in different order.
	for (const [bindingKey, shouldReorder] of Object.entries(
		reorderableBindings
	)) {
		if (!shouldReorder) {
			continue;
		}

		const key = bindingKey as ReorderableKeys<typeof reorderableBindings>;

		// Handle wrapper objects that contain binding arrays as nested properties
		if (key === "queues") {
			// Only producers are bindings (accessible from Worker code).
			// Consumers configure message delivery to the Worker and are
			// managed through the Queues API, not the Worker bindings API,
			// so they don't appear in the remote config.
			if (normalizedRemote.queues?.producers && localConfig.queues?.producers) {
				normalizedRemote.queues.producers = reorderBindings(
					normalizedRemote.queues.producers,
					localConfig.queues.producers
				);
			}
			continue;
		}

		if (key === "durable_objects") {
			if (
				normalizedRemote.durable_objects?.bindings &&
				localConfig.durable_objects?.bindings
			) {
				normalizedRemote.durable_objects.bindings = reorderBindings(
					normalizedRemote.durable_objects.bindings,
					localConfig.durable_objects.bindings
				);
			}
			continue;
		}

		if (key === "logfwdr") {
			if (normalizedRemote.logfwdr?.bindings && localConfig.logfwdr?.bindings) {
				normalizedRemote.logfwdr.bindings = reorderBindings(
					normalizedRemote.logfwdr.bindings,
					localConfig.logfwdr.bindings
				);
			}
			continue;
		}

		// Top-level binding arrays
		reorderConfigBindings(normalizedRemote, localConfig, key);
	}

	return normalizedRemote;
}

/**
 * Generates a stable key for a binding object by JSON-serializing it with sorted keys,
 * so that objects with the same properties in different order produce the same key.
 */
function getBindingKey(obj: unknown): string {
	return JSON.stringify(obj, (_, v) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(
					Object.keys(v)
						.sort()
						.map((k) => [k, v[k]])
				)
			: v
	);
}

/**
 * Reorders a remote binding array to match the local array's order.
 * Elements present in both arrays are placed first (in local order),
 * followed by elements only in the remote array.
 */
function reorderBindings<T>(remote: T[], local: T[]): T[] {
	const remoteByKey = new Map(remote.map((el) => [getBindingKey(el), el]));
	const used = new Set<string>();
	const result: T[] = [];
	for (const binding of local) {
		const key = getBindingKey(binding);
		const remoteEl = remoteByKey.get(key);
		if (remoteEl !== undefined) {
			result.push(remoteEl);
			used.add(key);
		}
	}
	for (const binding of remote) {
		if (!used.has(getBindingKey(binding))) {
			result.push(binding);
		}
	}
	return result;
}

/**
 * Reorders a top-level binding array on the remote config to match the local config's order.
 * Uses a generic key parameter so TypeScript can correlate the types of both accesses.
 */
function reorderConfigBindings<
	K extends ReorderableKeys<typeof reorderableBindings>,
>(normalizedRemote: Config, localConfig: Config, key: K): void {
	const remoteArr = normalizedRemote[key];
	const localArr = localConfig[key];
	if (Array.isArray(remoteArr) && Array.isArray(localArr)) {
		normalizedRemote[key] = reorderBindings(remoteArr, localArr) as Config[K];
	}
}

/**
 * This function reorders the fields of a given object so that they follow a given target object.
 * All the fields of the given object not present in the target object will be ordered last.
 */
function orderObjectFields<T extends Record<string, unknown>>(
	source: T,
	target: Record<string, unknown>
): T {
	const targetKeysIndexesMap = Object.fromEntries(
		Object.keys(target).map((key, i) => [key, i])
	);

	const orderedSource = Object.fromEntries(
		Object.entries(source).sort(([keyA], [keyB]) => {
			if (keyA in target && !(keyB in target)) {
				return -1;
			}

			if (!(keyA in target) && keyB in target) {
				return 1;
			}

			if (!(keyA in target) && !(keyB in target)) {
				return 0;
			}

			return targetKeysIndexesMap[keyA] - targetKeysIndexesMap[keyB];
		})
	) as T;

	for (const [key, value] of Object.entries(orderedSource)) {
		if (
			typeof value === "object" &&
			value !== null &&
			!Array.isArray(value) &&
			typeof target[key] === "object" &&
			target[key] !== null &&
			!Array.isArray(target[key])
		) {
			(orderedSource as Record<string, unknown>)[key] = orderObjectFields(
				value as Record<string, unknown>,
				target[key] as Record<string, unknown>
			);
		}
	}

	return orderedSource;
}

/**
 * Given a config diff generates a patch object that can be passed to `experimental_patchConfig` to revert the
 * changes in the config object that are described by the config diff.
 *
 * If the config is for a specific target environment, only the environment config object will be targeted for the patch.
 *
 * @param configDiff The target config diff
 * @param targetEnvironment the target environment if any
 * @param variablePatch The exact variable edits computed alongside the display diff
 * @returns The patch object to pass to `experimental_patchConfig` to revert the changes
 */
export function getConfigPatch(
	configDiff: ConfigDiff["diff"],
	targetEnvironment?: string,
	variablePatch?: VariablePatch
): RawConfig {
	const { vars, json_vars, ...otherDiff } = configDiff ?? {};
	const patchObj: RawConfig = {};
	populateConfigPatch(
		otherDiff,
		patchObj as Record<string, JsonLike>,
		targetEnvironment
	);
	if (variablePatch) {
		const envPatch = targetEnvironment
			? ((patchObj.env ??= {})[targetEnvironment] ??= {})
			: patchObj;
		Object.assign(envPatch, variablePatch);
	}

	return patchObj;
}

function populateConfigPatch(
	diff: JsonLike,
	patchObj: Record<string, JsonLike> | JsonLike[],
	targetEnvironment?: string
): void {
	if (!diff || typeof diff !== "object") {
		return;
	}

	if (Array.isArray(diff)) {
		assert(Array.isArray(patchObj));
		return populateConfigPatchArray(diff, patchObj);
	}

	assert(!Array.isArray(patchObj));
	return populateConfigPatchObject(diff, patchObj, targetEnvironment);
}

function populateConfigPatchArray(diff: JsonLike[], patchArray: JsonLike[]) {
	const elementsToAppend: JsonLike[] = [];

	Object.values(diff).forEach((element) => {
		if (!Array.isArray(element)) {
			return;
		}

		if (element.length === 1 && element[0] === " ") {
			patchArray.push({});
			return;
		}

		if (element.length === 2) {
			if (element[0] === "-") {
				elementsToAppend.push(element[1]);
				return;
			}

			if (element[0] === "~" && element[1]) {
				const patchEl = {};
				populateConfigPatch(element[1], patchEl);
				patchArray.push(patchEl);
				return;
			}
		}
	});
	elementsToAppend.forEach((el) => patchArray.push(el));
}

function populateConfigPatchObject(
	diff: { [id: string]: JsonLike },
	patchObj: Record<string, JsonLike>,
	targetEnvironment?: string
) {
	const getEnvObj = (targetEnv: string) => {
		patchObj.env ??= {};
		const patchObjEnv = patchObj.env as Record<string, Record<string, unknown>>;
		patchObjEnv[targetEnv] ??= {};
		return patchObjEnv[targetEnv];
	};
	Object.keys(diff)
		.filter((key) => diff[key] && typeof diff[key] === "object")
		.forEach((key) => {
			if (isModifiedDiffValue(diff[key])) {
				if (targetEnvironment) {
					getEnvObj(targetEnvironment)[key] = diff[key].__old;
				} else {
					patchObj[key] = diff[key].__old;
				}
				return;
			}

			if (targetEnvironment) {
				getEnvObj(targetEnvironment)[key] ??= Array.isArray(diff[key])
					? []
					: {};
			} else {
				patchObj[key] ??= Array.isArray(diff[key]) ? [] : {};
			}

			Object.entries(diff[key] as Record<string, JsonLike>).forEach(
				([entryKey, entryValue]) => {
					if (entryKey.endsWith("__deleted")) {
						let patchObjectToUpdate = patchObj[key] as Record<string, unknown>;
						if (targetEnvironment) {
							const envObj = getEnvObj(targetEnvironment);
							envObj[key] ??= {};
							patchObjectToUpdate = envObj[key] as Record<string, unknown>;
						}
						patchObjectToUpdate[entryKey.replace("__deleted", "")] = entryValue;
						return;
					}
				}
			);

			if (diff[key] && typeof diff[key] === "object") {
				populateConfigPatch(
					diff[key],
					(targetEnvironment
						? getEnvObj(targetEnvironment)[key]
						: patchObj[key]) as Record<string, JsonLike> | JsonLike[]
				);
				return;
			}
		});
}
