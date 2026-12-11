import type { CloudflareConfig, ContainerConfig, WorkerConfig } from "./types";

/** The context passed to config functions. */
export interface ConfigContext {
	/**
	 * Whether the config is evaluated for a
	 * [Preview](https://developers.cloudflare.com/workers/previews/).
	 */
	isPreview: boolean;

	/**
	 * The [mode](https://developers.cloudflare.com/cf/projects/cloudflare-config/#select-a-mode)
	 * that the config is evaluated in, such as `"staging"`, set with the `--mode`
	 * flag. Without the flag, Vite defaults to `"development"` when developing
	 * and `"production"` when building, the Vitest integration defaults to
	 * `"test"`, and other tools leave it `undefined`.
	 */
	mode: string | undefined;
}

/**
 * A config as an object, a promise, or a function that receives the
 * `ConfigContext` and returns an object or a promise.
 */
export type ConfigInput<T> =
	| T
	| Promise<T>
	| ((ctx: ConfigContext) => T | Promise<T>);

/** Keys that typed binding helpers add to carry type parameters for inference. */
type InferenceOnlyKeys = "__typeParams";

/**
 * Optional keys that can only be `undefined`. When TypeScript combines object
 * literals into a union, such as the branches of a ternary, it adds the keys of
 * each literal to the others in this form, so they are not unknown properties.
 */
type AbsentKeys<T> = {
	[K in keyof T]-?: T extends Record<K, unknown>
		? never
		: [Exclude<T[K], undefined>] extends [never]
			? K
			: never;
}[keyof T];

type UnknownKeys<TInput, TConfig> = Exclude<
	keyof TInput,
	keyof TConfig | InferenceOnlyKeys | AbsentKeys<TInput>
>;

/**
 * Map each property of `TInput` that `TConfig` does not declare to `never`, so
 * that passing one is a type error at that property. This is `unknown` when
 * there are none, because intersecting with `{}` would stop TypeScript from
 * rejecting values that share no properties with an all-optional config.
 */
type UnknownProperties<TInput, TConfig> = [
	UnknownKeys<TInput, TConfig>,
] extends [never]
	? unknown
	: { [K in UnknownKeys<TInput, TConfig>]: never };

/** Keys a type declares, excluding those that only come from an index signature. */
type DeclaredKeys<T> = keyof {
	[
		K in keyof T as string extends K
			? never
			: number extends K
				? never
				: symbol extends K
					? never
					: K
	]: T[K];
};

/** Whether `T` is an open record that accepts any value and declares no fields. */
type AcceptsAnyRecord<T> = unknown extends T[string & keyof T]
	? [DeclaredKeys<T>] extends [never]
		? true
		: false
	: false;

/**
 * Recursively apply declared config properties, and reject properties that the
 * config does not declare. Each entry of an open record, such as `env`, is
 * checked against the record's value type. A record that accepts any value and
 * declares no fields, such as a Worker's `entrypoint` module, is left
 * unchecked: mapping over it would read the type of every export, and those
 * can depend on the `Env` inferred from this config, which makes the config
 * circular.
 */
type ContextualProperties<
	TInput extends object,
	TConfig,
> = TInput extends readonly unknown[]
	? TConfig extends readonly (infer TElement)[]
		? {
				[K in keyof TInput]: ContextualConfig<TInput[K], TElement>;
			}
		: TConfig
	: string extends keyof TConfig
		? AcceptsAnyRecord<TConfig> extends true
			? unknown
			: {
					[K in keyof TInput]: ContextualConfig<
						TInput[K],
						TConfig[K & keyof TConfig]
					>;
				}
		: {
				[K in keyof TConfig]: K extends keyof TInput
					? ContextualConfig<TInput[K], TConfig[K]>
					: TConfig[K];
			} & UnknownProperties<TInput, TConfig>;

/**
 * Whether two types are identical. Being assignable to each other is not
 * enough: an input with only a config's required properties, such as an async
 * factory's widened result, is assignable both ways but still needs the
 * config's documentation.
 */
type Identical<A, B> =
	(<T>() => T extends A ? 1 : 0) extends <T>() => T extends B ? 1 : 0
		? true
		: false;

type ContextualConfig<TInput, TConfig> =
	// An input that is identical to its config, such as a declared `Json` value
	// or `WorkerConfig`, has nothing left to check. Stopping here also ends the
	// recursion for recursive types, so it runs before unions are distributed.
	Identical<TInput, TConfig> extends true
		? TInput
		: TInput extends Promise<infer TValue>
			? Promise<ContextualConfig<TValue, TConfig>>
			: TInput extends (ctx: ConfigContext) => infer TResult
				? (ctx: ConfigContext) => ContextualConfig<TResult, TConfig>
				: // `unknown` and `any` accept any value, so there is nothing to check.
					// Without `strictNullChecks`, this also skips configs whose
					// properties are all optional.
					unknown extends TConfig
					? TInput
					: TConfig extends unknown
						? TInput extends TConfig
							? TInput &
									(TInput extends object
										? ContextualProperties<TInput, TConfig>
										: TConfig)
							: never
						: never;

/**
 * Check a `define*` helper's input against its config. TypeScript infers an
 * input that is not a valid config as the helper's constraint, so that input
 * is checked against the constraint alone. Intersecting it with
 * `ContextualConfig` would stop TypeScript from rejecting values that share no
 * properties with an all-optional config, such as an async factory's promise.
 * The input is always assignable to the constraint, so it is the constraint
 * when the reverse also holds.
 */
type CheckedConfig<TInput, TConfig> = [ConfigInput<TConfig>] extends [TInput]
	? unknown
	: ContextualConfig<TInput, TConfig>;

/** A Container definition, as accepted by `defineContainer`. */
export type ContainerDefinition<T extends ContainerConfig = ContainerConfig> =
	ConfigInput<T>;

/** A Worker definition, as accepted by `defineWorker`. */
export type WorkerDefinition<T extends WorkerConfig = WorkerConfig> =
	ConfigInput<T>;

/** A Worker name or definition. */
export type WorkerReference = string | WorkerDefinition;

/**
 * Defines the default export of `cloudflare.config.ts`. Accepts the config as
 * an object, a promise, or a function that receives the `ConfigContext`.
 * Refer to
 * [Programmatic configuration](https://developers.cloudflare.com/cf/projects/cloudflare-config/).
 *
 * @example
 * ```ts
 * import { defineConfig } from "cf/config";
 * import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
 *
 * export default defineConfig({
 *   worker: {
 *     name: "my-worker",
 *     compatibilityDate: "2026-12-01",
 *     entrypoint,
 *   },
 * });
 * ```
 *
 * @example
 * ```ts
 * import { defineConfig } from "cf/config";
 * import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
 *
 * export default defineConfig(({ mode }) => ({
 *   worker: {
 *     name: mode === "staging" ? "my-worker-staging" : "my-worker",
 *     compatibilityDate: "2026-12-01",
 *     entrypoint,
 *   },
 * }));
 * ```
 */
export function defineConfig<
	const TInput extends ConfigInput<CloudflareConfig>,
>(config: TInput & CheckedConfig<TInput, CloudflareConfig>): TInput {
	return config;
}

/**
 * Defines a Container that can be referenced from a Durable Object export.
 *
 * @example
 * ```ts
 * import { defineConfig, defineContainer, exports } from "cf/config";
 * import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
 *
 * const sandbox = defineContainer({
 *   name: "sandbox",
 *   schedulingPolicy: "durable-object",
 *   images: { base: { dockerfile: "./Dockerfile" } },
 * });
 *
 * export default defineConfig({
 *   worker: {
 *     name: "my-worker",
 *     compatibilityDate: "2026-12-01",
 *     entrypoint,
 *     exports: {
 *       Sandbox: exports.durableObject({
 *         storage: "sqlite",
 *         container: sandbox,
 *       }),
 *     },
 *   },
 *   containers: [sandbox],
 * });
 * ```
 */
export function defineContainer<
	const TInput extends ConfigInput<ContainerConfig>,
>(config: TInput & CheckedConfig<TInput, ContainerConfig>): TInput {
	return config;
}

/**
 * Defines a Worker. Bindings that reference the definition are checked against
 * the Worker's exports.
 *
 * @example
 * ```ts
 * // api/cloudflare.config.ts
 * import { defineConfig, defineWorker } from "cf/config";
 * import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
 *
 * export const api = defineWorker({
 *   name: "api",
 *   entrypoint,
 *   compatibilityDate: "2026-12-01",
 * });
 *
 * export default defineConfig({ worker: api });
 * ```
 *
 * ```ts
 * // web/cloudflare.config.ts
 * import { bindings, defineConfig } from "cf/config";
 * import { api } from "../api/cloudflare.config.ts";
 *
 * export default defineConfig({
 *   worker: {
 *     name: "web",
 *     compatibilityDate: "2026-12-01",
 *     env: { API: bindings.worker({ worker: api, exportName: "Admin" }) },
 *   },
 * });
 * ```
 */
export function defineWorker<const TInput extends ConfigInput<WorkerConfig>>(
	config: TInput & CheckedConfig<TInput, WorkerConfig>
): TInput {
	return config;
}
