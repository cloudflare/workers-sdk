import * as z from "zod";
import { ConfigSyntaxError, getConfigOrThrow } from "./errors";
import {
	JsonCloudflareConfigSchema,
	KnownBindingSchema,
	UnsafeBindingSchema,
} from "./schema";
import type { ParsedCloudflareConfig } from "./schema";

/** Decode a JSON config file, accepting a UTF-8 BOM. */
export function readJsonConfig(text: string, configPath: string): unknown {
	try {
		return JSON.parse(text.replace(/^\uFEFF/, ""));
	} catch (error) {
		if (error instanceof SyntaxError) {
			throw new ConfigSyntaxError(configPath, error);
		}
		throw error;
	}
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

/** Generate the editor schema for `cloudflare.config.json`. */
export function generateConfigJsonSchema(): z.core.JSONSchema.BaseSchema {
	// Runtime binding validation dispatches to the appropriate schema to give
	// precise errors. JSON Schema describes the same alternatives as a union.
	const worker = JsonCloudflareConfigSchema.shape.worker.unwrap().safeExtend({
		env: z
			.record(z.string(), z.union([KnownBindingSchema, UnsafeBindingSchema]))
			.optional(),
	});
	return z.toJSONSchema(
		JsonCloudflareConfigSchema.safeExtend({ worker: worker.optional() }),
		{ target: "draft-07", io: "input" }
	);
}
