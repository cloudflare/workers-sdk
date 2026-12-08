import { statSync } from "node:fs";
import * as path from "node:path";
import * as z from "zod";
import { ConfigConflictError, getConfigOrThrow } from "./errors";
import { isJsonConfigPath, loadConfig } from "./load";
import {
	CloudflareConfigSchema,
	JsonCloudflareConfigSchema,
	SettingsSchema,
} from "./schema";
import type { ConfigContext } from "./definition";
import type { ParsedCloudflareConfig, ParsedSettings } from "./schema";

const CROSS_WORKER_BINDING_TYPES = new Set([
	"durable-object",
	"worker",
	"workflow",
]);

type ResolveDefinition = (input: unknown) => Promise<unknown>;

interface NormalizeWorkerResult {
	value: unknown;
	issues: z.core.$ZodIssue[];
}

export type ConfigParseResult =
	| z.ZodSafeParseSuccess<ParsedCloudflareConfig>
	| z.ZodSafeParseError<unknown>;

export type ConfigSettingsParseResult =
	| z.ZodSafeParseSuccess<ParsedSettings>
	| z.ZodSafeParseError<unknown>;

export interface LoadAndParseConfigResult {
	/** The parsed configuration. */
	config: ParsedCloudflareConfig;
	/** Transitive deps imported while resolving the config (node_modules excluded). */
	dependencies: Set<string>;
}

export interface LoadAndParseConfigSettingsResult {
	/** The parsed account and compliance settings. */
	settings: ParsedSettings;
	/** Transitive deps imported while resolving the config (node_modules excluded). */
	dependencies: Set<string>;
}

/** Find a Cloudflare project config in the given directory. */
export function findConfigFile(directory: string): string | undefined {
	const root = path.resolve(directory);
	const configPaths = ["cloudflare.config.ts", "cloudflare.config.json"]
		.map((name) => path.join(root, name))
		.filter((candidate) =>
			statSync(candidate, { throwIfNoEntry: false })?.isFile()
		);
	if (configPaths.length > 1) {
		throw new ConfigConflictError(root);
	}
	return configPaths[0];
}

/** Validate a decoded JSON config and remove its editor metadata. */
export function parseJsonConfig(
	config: unknown,
	configPath: string
): ParsedCloudflareConfig {
	const { $schema: _schema, ...parsed } = getConfigOrThrow(
		JsonCloudflareConfigSchema.safeParse(config),
		configPath
	);
	return parsed;
}

function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
	return typeof value === "object" && value !== null;
}

function normalizeConfigReference(
	reference: unknown,
	resolved: unknown
): unknown {
	return isRecord(resolved) && typeof resolved.name === "string"
		? resolved.name
		: reference;
}

function createDefinitionResolver(ctx: ConfigContext): ResolveDefinition {
	const resolvedDefinitions = new Map<unknown, Promise<unknown>>();

	return (input) => {
		const cached = resolvedDefinitions.get(input);
		if (cached) {
			return cached;
		}

		const resolved = (async () => {
			const value =
				typeof input === "function"
					? (input as (ctx: ConfigContext) => unknown)(ctx)
					: input;
			return await value;
		})();
		resolvedDefinitions.set(input, resolved);
		return resolved;
	};
}

async function normalizeWorkerEnv(
	resolved: unknown,
	resolveDefinition: ResolveDefinition
): Promise<unknown> {
	if (!isRecord(resolved) || !isRecord(resolved.env)) {
		return resolved;
	}

	const env: Record<PropertyKey, unknown> = { ...resolved.env };
	for (const [bindingName, binding] of Object.entries(env)) {
		if (binding === false || binding === null || binding === undefined) {
			delete env[bindingName];
			continue;
		}

		if (
			!isRecord(binding) ||
			typeof binding.type !== "string" ||
			!CROSS_WORKER_BINDING_TYPES.has(binding.type) ||
			typeof binding.worker === "string"
		) {
			continue;
		}

		const target = await resolveDefinition(binding.worker);
		env[bindingName] = {
			...binding,
			worker: normalizeConfigReference(binding.worker, target),
		};
	}

	return { ...resolved, env };
}

function normalizeWorkerEntrypoint(resolved: unknown): unknown {
	if (
		!isRecord(resolved) ||
		!isRecord(resolved.entrypoint) ||
		!("default" in resolved.entrypoint)
	) {
		return resolved;
	}

	return { ...resolved, entrypoint: resolved.entrypoint.default };
}

async function normalizeContainerReferences(
	resolved: unknown,
	resolveDefinition: ResolveDefinition,
	containers: unknown[]
): Promise<NormalizeWorkerResult> {
	const issues: z.core.$ZodIssue[] = [];
	if (!isRecord(resolved) || !isRecord(resolved.exports)) {
		return { value: resolved, issues };
	}

	const workerExports = { ...resolved.exports };
	for (const [exportName, workerExport] of Object.entries(workerExports)) {
		if (
			!isRecord(workerExport) ||
			workerExport.type !== "durable-object" ||
			workerExport.container === undefined
		) {
			continue;
		}

		const reference = workerExport.container;
		if (typeof reference === "string") {
			issues.push({
				code: "custom",
				input: reference,
				path: ["exports", exportName, "container"],
				message:
					"Container provided as a string. Reference a Container definition instead, for example `container: myContainer`.",
			});
			workerExports[exportName] = { ...workerExport, container: undefined };
			continue;
		}

		const target = await resolveDefinition(reference);
		if (
			isRecord(target) &&
			typeof target.name === "string" &&
			!containers.includes(target)
		) {
			issues.push({
				code: "custom",
				input: reference,
				path: ["exports", exportName, "container"],
				message: `The referenced Container "${target.name}" is not included in the \`containers\` array.`,
			});
			workerExports[exportName] = { ...workerExport, container: undefined };
			continue;
		}

		workerExports[exportName] = {
			...workerExport,
			container: normalizeConfigReference(reference, target),
		};
	}

	return { value: { ...resolved, exports: workerExports }, issues };
}

async function normalizeWorkerConfig(
	resolved: unknown,
	resolveDefinition: ResolveDefinition,
	containers: unknown[]
): Promise<NormalizeWorkerResult> {
	const partiallyNormalizedConfig = await normalizeWorkerEnv(
		normalizeWorkerEntrypoint(resolved),
		resolveDefinition
	);
	return normalizeContainerReferences(
		partiallyNormalizedConfig,
		resolveDefinition,
		containers
	);
}

function prefixIssues(
	issues: z.core.$ZodIssue[],
	prefix: PropertyKey
): z.core.$ZodIssue[] {
	return issues.map((issue) => ({
		...issue,
		path: [prefix, ...issue.path],
	}));
}

/**
 * Resolve and validate a config value, such as the default export of
 * `cloudflare.config.ts`.
 *
 * Unlike {@link loadAndParseConfig}, this returns the validation result rather
 * than throwing, because the value is not necessarily read from a file that an
 * error could name.
 */
export async function resolveAndParseConfig(
	input: unknown,
	ctx: ConfigContext
): Promise<ConfigParseResult> {
	const resolveDefinition = createDefinitionResolver(ctx);
	const resolved = await resolveDefinition(input);
	if (!isRecord(resolved)) {
		return CloudflareConfigSchema.safeParse(resolved);
	}

	const containerInputs = Array.isArray(resolved.containers)
		? resolved.containers
		: [];
	const containers = await Promise.all(
		containerInputs.map((container) => resolveDefinition(container))
	);
	const normalizedWorker =
		resolved.worker === undefined
			? { value: undefined, issues: [] }
			: await normalizeWorkerConfig(
					await resolveDefinition(resolved.worker),
					resolveDefinition,
					containers
				);
	const candidate = {
		...resolved,
		...(resolved.worker === undefined
			? {}
			: { worker: normalizedWorker.value }),
		...(Array.isArray(resolved.containers) ? { containers } : {}),
	};
	const result = CloudflareConfigSchema.safeParse(candidate);
	const issues = [...prefixIssues(normalizedWorker.issues, "worker")];

	if (!result.success) {
		issues.push(...result.error.issues);
	}

	return issues.length > 0
		? { success: false, error: new z.ZodError(issues) }
		: result;
}

/**
 * Resolve and validate only the account settings in a config value.
 *
 * Like {@link resolveAndParseConfig}, this returns the validation result rather
 * than throwing.
 */
export async function resolveAndParseConfigSettings(
	input: unknown,
	ctx: ConfigContext
): Promise<ConfigSettingsParseResult> {
	const resolved = await createDefinitionResolver(ctx)(input);
	return SettingsSchema.safeParse(resolved);
}

/**
 * Load and validate a Cloudflare config. JSON already contains resolved values.
 *
 * @param configPath Path to the config file. Relative paths are resolved
 *   against `process.cwd()`.
 * @param ctx The context passed to config functions.
 * @returns The parsed config and the files read or imported while loading it.
 * @throws A `ConfigValidationError` if the loaded config is invalid.
 *   Errors loading the file, such as a missing default export, are thrown as
 *   they are.
 */
export async function loadAndParseConfig(
	configPath: string,
	ctx: ConfigContext
): Promise<LoadAndParseConfigResult> {
	// Resolve first, because config code may change the working directory
	const absoluteConfigPath = path.resolve(configPath);
	const { config, dependencies } = await loadConfig(configPath);
	const parsed = isJsonConfigPath(configPath)
		? parseJsonConfig(config, absoluteConfigPath)
		: getConfigOrThrow(
				await resolveAndParseConfig(config, ctx),
				absoluteConfigPath
			);
	return { config: parsed, dependencies };
}

/**
 * Load a Cloudflare config and validate only its account settings.
 *
 * @param configPath Path to the config file. Relative paths are resolved
 *   against `process.cwd()`.
 * @param ctx The context passed to config functions.
 * @returns The parsed settings and the files imported while loading the config.
 * @throws A `ConfigValidationError` if the settings are invalid. Errors loading
 *   the file, such as a missing default export, are thrown as they are.
 */
export async function loadAndParseConfigSettings(
	configPath: string,
	ctx: ConfigContext
): Promise<LoadAndParseConfigSettingsResult> {
	// Resolve first, because config code may change the working directory
	const absoluteConfigPath = path.resolve(configPath);
	const { config, dependencies } = await loadConfig(configPath);
	const result = isJsonConfigPath(configPath)
		? SettingsSchema.safeParse(config)
		: await resolveAndParseConfigSettings(config, ctx);
	return {
		settings: getConfigOrThrow(result, absoluteConfigPath),
		dependencies,
	};
}
