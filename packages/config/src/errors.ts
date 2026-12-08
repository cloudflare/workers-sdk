import * as path from "node:path";
import * as z from "zod";

/** Options for creating a {@link ConfigValidationError}. */
export interface ConfigValidationErrorOptions {
	/** Path to the config file that failed validation. */
	configPath: string;
	/** The validation issues, with paths relative to the config's root. */
	issues: z.core.$ZodIssue[];
}

/**
 * Thrown by `loadAndParseConfig` and `loadAndParseConfigSettings` when the
 * loaded config does not match the schema.
 *
 * Its `message` is ready to show to users: a heading naming the file followed
 * by one entry per issue. Tools that produce structured output can read
 * `issues` instead.
 */
export class ConfigValidationError extends Error {
	override readonly name = "ConfigValidationError";
	/** Path to the config file that failed validation. */
	declare readonly configPath: string;
	/**
	 * The validation issues, with paths relative to the config's root. This is
	 * the plain issue list rather than a `ZodError`, so reading it does not
	 * depend on a particular copy of Zod.
	 */
	declare readonly issues: z.core.$ZodIssue[];

	/**
	 * @param options The config file's path and its validation issues.
	 */
	constructor(options: ConfigValidationErrorOptions) {
		super(
			`Invalid \`${path.basename(options.configPath)}\`:\n${z.prettifyError({ issues: options.issues })}`
		);
		// Not enumerable, like `ZodError#issues`, because tools such as Vite and
		// Node.js print an error's enumerable properties after its stack, which
		// would repeat the message's issues in raw form.
		Object.defineProperties(this, {
			configPath: { value: options.configPath },
			issues: { value: options.issues },
		});
	}
}

/** Extract validated data or report the issues against the config file. */
export function getConfigOrThrow<T>(
	result: z.ZodSafeParseSuccess<T> | z.ZodSafeParseError<unknown>,
	configPath: string
): T {
	if (!result.success) {
		throw new ConfigValidationError({
			configPath,
			issues: result.error.issues,
		});
	}
	return result.data;
}

/** Thrown when a JSON config cannot be parsed. */
export class ConfigSyntaxError extends SyntaxError {
	override readonly name = "ConfigSyntaxError";
	declare readonly configPath: string;

	constructor(configPath: string, cause: SyntaxError) {
		super(
			`Invalid JSON in \`${path.basename(configPath)}\`: ${cause.message}`,
			{ cause }
		);
		Object.defineProperty(this, "configPath", { value: configPath });
	}
}

/** Thrown when both supported config filenames exist in the same directory. */
export class ConfigConflictError extends Error {
	override readonly name = "ConfigConflictError";

	constructor(directory: string) {
		super(
			`Found both \`cloudflare.config.ts\` and \`cloudflare.config.json\` in ${JSON.stringify(directory)}. Keep only one Cloudflare configuration file.`
		);
	}
}
