import type { CloudflareConfig, ContainerConfig, WorkerConfig } from "./types";

export interface ConfigContext {
	/** Whether the config is being evaluated for a Preview build. */
	isPreview: boolean;

	/**
	 * The mode the config is being evaluated in.
	 * Set via the `--mode` CLI flag.
	 * In Vite the mode defaults to `development` in `vite dev` and `production` in `vite build` ([more info](https://vite.dev/guide/env-and-mode.html#modes)).
	 * In Wrangler the mode defaults to `undefined`.
	 */
	mode: string | undefined;
}

/**
 * A configuration value, promise, or factory. Factories can be passed directly
 * for automatic resolution with the current context or called explicitly with
 * another context before they are used.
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

/**
 * Recursively apply declared config properties, and reject properties that the
 * config does not declare. Each entry of an open record, such as `env`, is
 * checked against the record's value type.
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
		? // Entries of an open record of `any`, such as a Worker's `entrypoint`,
			// accept anything. Mapping over them would resolve the type of each
			// entry, which can be circular, such as an export that reads `Env`.
			0 extends 1 & TConfig[keyof TConfig]
			? TConfig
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

export type ContainerDefinition<T extends ContainerConfig = ContainerConfig> =
	ConfigInput<T>;

export type WorkerDefinition<T extends WorkerConfig = WorkerConfig> =
	ConfigInput<T>;

/** A Worker name, value, promise, or context-aware factory. */
export type WorkerReference = string | WorkerDefinition;

/**
 * Used to define the default export in `cloudflare.config.ts`.
 *
 * @example
 * ```typescript
 * import { defineConfig } from "@cloudflare/config";
 *
 * export default defineConfig({
 *   worker: {
 *     name: "my-worker",
 *     compatibilityDate: "2026-09-17",
 *   },
 * });
 * ```
 */
export function defineConfig<
	const TInput extends ConfigInput<CloudflareConfig>,
>(config: TInput & CheckedConfig<TInput, CloudflareConfig>): TInput {
	return config;
}

/**
 * Define a Container.
 *
 * @example
 * ```typescript
 * import { defineContainer } from "@cloudflare/config";
 *
 * const container = defineContainer({
 *   name: "my-container",
 *   image: { dockerfile: "./Dockerfile" },
 * });
 * ```
 */
export function defineContainer<
	const TInput extends ConfigInput<ContainerConfig>,
>(config: TInput & CheckedConfig<TInput, ContainerConfig>): TInput {
	return config;
}

/**
 * Define a Worker.
 *
 * @example
 * ```typescript
 * import { defineWorker } from "@cloudflare/config";
 *
 * const worker = defineWorker({
 *   name: "my-worker",
 *   compatibilityDate: "2026-09-17",
 * });
 * ```
 */
export function defineWorker<const TInput extends ConfigInput<WorkerConfig>>(
	config: TInput & CheckedConfig<TInput, WorkerConfig>
): TInput {
	return config;
}
