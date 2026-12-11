import type { WorkerOptions } from "./schema";
import type { ParsedWorkerConfig } from "@cloudflare/config";

type MiniflareEnv = NonNullable<WorkerOptions["config"]["env"]>;

export interface ResolveLocalBindingsOptions {
	/** Name of the Worker, used in the missing secrets warning. */
	workerName: string;
	/** Values resolved from `.env` files and the process environment. */
	localEnv: Record<string, string>;
	/**
	 * Values from the selected `.dev.vars` file, which are used exclusively when
	 * provided.
	 */
	devVars?: Record<string, string>;
	/**
	 * The mode, used to name mode-specific files in the missing secrets warning.
	 * When it's `undefined`, the warning names only the files that are read in
	 * every mode.
	 */
	mode: string | undefined;
	/** Whether remote binding sessions are enabled. Defaults to `true`. */
	remoteBindings?: boolean;
	/** Receives the warning about declared secrets without a local value. */
	logger: { warn(message: string): void };
}

/**
 * Resolves local binding values from the loaded local env. This replaces
 * declared secret placeholders with text bindings, applies Hyperdrive
 * connection-string overrides. Missing secrets are omitted, with a warning, so
 * Miniflare doesn't receive an unresolved deployment-only placeholder.
 *
 * @param configuredBindings The Worker's configured bindings.
 * @param options Where local values come from, and how to report missing ones.
 * @returns The complete bindings.
 */
export function resolveLocalBindings(
	configuredBindings: ParsedWorkerConfig["env"],
	options: ResolveLocalBindingsOptions
): NonNullable<WorkerOptions["config"]["env"]> {
	const { localEnv, devVars, mode, remoteBindings = true } = options;
	const bindings: MiniflareEnv = {};
	const missingSecrets: string[] = [];
	const localValues = devVars ?? localEnv;

	for (const [name, binding] of Object.entries(configuredBindings ?? {})) {
		if (binding.type === "hyperdrive") {
			if (binding.dev?.remote && remoteBindings) {
				bindings[name] = { ...binding, dev: binding.dev };
				continue;
			}
			const connectionString =
				localEnv[`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${name}`] ||
				binding.dev?.connectionString;
			if (connectionString === undefined) {
				throw new Error(
					`Hyperdrive binding "${name}" must define dev.connectionString for local development.`
				);
			}
			bindings[name] = {
				...binding,
				dev: { ...binding.dev, connectionString },
			};
			continue;
		}

		if (binding.type === "secret") {
			const localValue = localValues[name];
			if (localValue !== undefined) {
				bindings[name] = { type: "text", value: localValue };
			} else {
				missingSecrets.push(name);
			}
			continue;
		}

		bindings[name] = binding;
	}

	if (missingSecrets.length > 0) {
		const devVarsForMode = mode === undefined ? "" : `\`.dev.vars.${mode}\`, `;
		const envForMode =
			mode === undefined ? "" : `\`.env.${mode}.local\`, \`.env.${mode}\`, `;
		options.logger.warn(
			`Missing required secrets for Worker "${options.workerName}": ${missingSecrets.join(", ")}. ` +
				`Add them to one of ${devVarsForMode}\`.dev.vars\`, ` +
				`${envForMode}\`.env.local\`, or \`.env\`. ` +
				"Alternatively, set them as environment variables."
		);
	}

	return bindings;
}

/**
 * Warns about keys in the selected `.dev.vars` file that no Worker declares as
 * a secret. Only declared secrets read `.dev.vars`, so these keys would
 * otherwise be missing from `env` without any explanation.
 *
 * @param devVars Values from the selected `.dev.vars` file, if any.
 * @param configuredBindings The configured bindings of every Worker that reads
 * the file.
 * @param logger Receives the warning.
 */
export function warnForUndeclaredDevVars(
	devVars: Record<string, string> | undefined,
	configuredBindings: ParsedWorkerConfig["env"][],
	logger: { warn(message: string): void }
): void {
	if (devVars === undefined) {
		return;
	}
	const declaredSecrets = new Set(
		configuredBindings.flatMap((env) =>
			Object.entries(env ?? {}).flatMap(([name, binding]) =>
				binding.type === "secret" ? [name] : []
			)
		)
	);
	const undeclared = Object.keys(devVars).filter(
		(name) => !declaredSecrets.has(name)
	);
	if (undeclared.length > 0) {
		logger.warn(
			`\`.dev.vars\` contains keys that aren't declared as secrets, so they won't be available on \`env\`: ${undeclared.join(", ")}. ` +
				"Declare them with `bindings.secret()` in the Worker's `env` to use them."
		);
	}
}
