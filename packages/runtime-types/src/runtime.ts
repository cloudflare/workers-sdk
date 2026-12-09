import * as fsp from "node:fs/promises";
import { createRequire } from "node:module";
import { isNodejsCompatDefaultOn } from "@cloudflare/workers-utils/compatibility-date";
import {
	getRuntimeHeader,
	RUNTIME_HEADER_COMMENT_PREFIX,
	RUNTIME_TYPES_MARKER,
} from "./header";

// `require.resolve` is not available in native ESM, so reconstruct it from the
// current module URL. This resolves correctly both when this package is run
// directly (ESM) and when it is bundled into a consumer.
const require = createRequire(import.meta.url);

/** Options for {@link generateRuntimeTypes} and {@link appendRuntimeTypes}. */
export interface RuntimeTypesOptions {
	/** Compatibility date the runtime types are generated for. */
	compatibilityDate: string;
	/** Compatibility flags the runtime types are generated for. */
	compatibilityFlags?: string[];
	/**
	 * Current contents of the generated `.d.ts` file, if it exists. Runtime types
	 * are reused from it when its runtime header matches.
	 */
	existingContent?: string;
}

/**
 * Generates runtime types for a Workers project based on the provided compatibility settings.
 *
 * This function is designed to be isolated and portable, making it easy to integrate into various
 * build processes or development workflows. It handles the whole process of generating runtime
 * types, from spawning the workerd process (via Miniflare) to returning the generated types.
 *
 * If `existingContent` already contains runtime types generated for the same workerd version,
 * compatibility date and flags, the cached types are returned instead of regenerating them.
 * The caller is responsible for reading the existing `.d.ts` file (if any) and passing its
 * contents, so the file is read at most once per generation.
 *
 * @example
 * import { generateRuntimeTypes } from "@cloudflare/runtime-types";
 *
 * const { runtimeHeader, runtimeTypes, isCached } = await generateRuntimeTypes({
 *   compatibilityDate: "2024-11-06",
 *   compatibilityFlags: ["nodejs_compat"],
 *   existingContent: await readFile("worker-configuration.d.ts", "utf8"),
 * });
 *
 * @remarks
 * `nodejs_compat` flags are ignored as there is currently no mechanism to generate these
 * dynamically; consumers should instead prompt users to install `@types/node`.
 */
export async function generateRuntimeTypes({
	compatibilityDate,
	compatibilityFlags = [],
	existingContent,
}: RuntimeTypesOptions): Promise<{
	runtimeHeader: string;
	runtimeTypes: string;
	isCached: boolean;
}> {
	const { version } = await import("workerd");
	const header = getRuntimeHeader(
		version,
		compatibilityDate,
		compatibilityFlags
	);

	if (existingContent !== undefined) {
		const lines = existingContent.split(/\r?\n/);
		const existingHeaderIndex = lines.findIndex((line) =>
			line.startsWith(RUNTIME_HEADER_COMMENT_PREFIX)
		);
		// Only a marker after the header starts the runtime types. An earlier
		// marker line belongs to the content before them, and reading from it
		// would duplicate that content on every regeneration.
		const existingTypesStart =
			existingHeaderIndex === -1
				? -1
				: lines.indexOf(RUNTIME_TYPES_MARKER, existingHeaderIndex + 1);
		if (lines[existingHeaderIndex] === header && existingTypesStart !== -1) {
			return {
				runtimeHeader: header,
				runtimeTypes: lines.slice(existingTypesStart + 1).join("\n"),
				isCached: true,
			};
		}
	}

	const runtimeCompatibilityFlags = compatibilityFlags.filter(
		(flag) => !flag.includes("nodejs_compat")
	);
	if (isNodejsCompatDefaultOn(compatibilityDate)) {
		runtimeCompatibilityFlags.push("no_nodejs_compat", "no_nodejs_compat_v2");
	}

	const types = await generate({
		compatibilityDate,
		// Ignore Node.js compatibility as there is currently no mechanism to
		// generate these types dynamically. Explicit opt-outs are needed once the
		// compatibility date enables Node.js compatibility by default.
		compatibilityFlags: runtimeCompatibilityFlags,
	});

	return { runtimeHeader: header, runtimeTypes: types, isCached: false };
}

/**
 * Appends the Workers runtime types to the content of a generated `.d.ts` file.
 *
 * The runtime header, the {@link RUNTIME_TYPES_MARKER} line and the runtime
 * types are added after `content`. They must be the last thing in the file,
 * because {@link generateRuntimeTypes} reads everything after the marker as
 * the cached runtime types. Use this instead of assembling the section yourself.
 *
 * @example
 * import { appendRuntimeTypes } from "@cloudflare/runtime-types";
 *
 * let content = generateTypes({ configPath, outputPath, packageName: "cf/config" });
 * if (includeRuntime) {
 *   content = await appendRuntimeTypes(content, {
 *     compatibilityDate: "2024-11-06",
 *     compatibilityFlags: ["nodejs_compat"],
 *     existingContent,
 *   });
 * }
 *
 * @param content The generated types to append the runtime types to.
 * @param options The compatibility settings and existing file content.
 * @returns `content` followed by the runtime types section.
 */
export async function appendRuntimeTypes(
	content: string,
	options: RuntimeTypesOptions
): Promise<string> {
	const { runtimeHeader, runtimeTypes } = await generateRuntimeTypes(options);
	return `${content}\n${runtimeHeader}\n${RUNTIME_TYPES_MARKER}\n${runtimeTypes}`;
}

/**
 * Generates runtime types for Cloudflare Workers by spawning a workerd process with the type-generation
 * worker, and then making a request to that worker to fetch types.
 */
async function generate({
	compatibilityDate,
	compatibilityFlags = [],
}: {
	compatibilityDate: string;
	compatibilityFlags?: string[];
}) {
	const { convertV4MiniflareOptions, Miniflare } = await import("miniflare");
	const worker = (
		await fsp.readFile(require.resolve("workerd/worker.mjs"))
	).toString();
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			// Must stay before the 2024-09-23 nodejs_compat v1->v2 switchover: the
			// workerd RTTI worker only runs under nodejs_compat v1. This date is
			// internal to type generation and never appears in the output/header.
			compatibilityDate: "2024-01-01",
			compatibilityFlags: ["nodejs_compat", "rtti_api"],
			modules: true,
			script: worker,
		})
	);

	const flagsString = compatibilityFlags.length
		? `+${compatibilityFlags.join("+")}`
		: "";

	const path = `http://dummy.invalid/${compatibilityDate}${flagsString}`;

	try {
		const res = await mf.dispatchFetch(path);
		const text = await res.text();

		if (!res.ok) {
			throw new Error(text);
		}

		return text;
	} finally {
		await mf.dispose();
	}
}
