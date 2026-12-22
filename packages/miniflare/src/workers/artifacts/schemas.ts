import { z } from "miniflare:zod";

export const DEFAULT_LIST_REFS_LIMIT = 100;
export const MAX_LIST_REFS_LIMIT = 100;
export const MAX_REF_PREFIX_LENGTH = 256;
export const MAX_REF_CURSOR_LENGTH = 16384;

export const DEFAULT_TREE_LIMIT = 1000;
export const MAX_TREE_LIMIT = 1000;
export const MAX_TREE_DEPTH = 64;
export const MAX_TREE_CURSOR_LENGTH = 8192;

const textEncoder = new TextEncoder();

/**
 * Normalizes a repository-relative tree path by collapsing empty and `.`
 * segments, rejecting `..` traversal and ill-formed Unicode.
 */
export function normalizeTreePath(rawPath: string | undefined): string | null {
	if (rawPath !== undefined && !rawPath.isWellFormed()) {
		return null;
	}
	const parts = (rawPath ?? "")
		.split("/")
		.filter((part) => part !== "" && part !== ".");
	if (parts.some((part) => part === "..")) {
		return null;
	}
	return parts.join("/");
}

/**
 * Checks whether a ref prefix is a valid Git ref prefix starting with `refs/`.
 */
export function isValidRefPrefix(prefix: string): boolean {
	if (
		typeof prefix !== "string" ||
		!prefix.startsWith("refs/") ||
		!prefix.isWellFormed()
	) {
		return false;
	}
	const bytes = textEncoder.encode(prefix);
	if (bytes.byteLength > MAX_REF_PREFIX_LENGTH) {
		return false;
	}
	if (
		prefix.includes("..") ||
		prefix.includes("//") ||
		prefix.includes("@{") ||
		prefix.includes(".lock/") ||
		/[~^:?*[\\\s]/.test(prefix)
	) {
		return false;
	}
	for (const byte of bytes) {
		if (byte < 0x20 || byte === 0x7f) {
			return false;
		}
	}
	const segments = prefix.split("/");
	for (const segment of segments) {
		if (segment.startsWith(".")) {
			return false;
		}
	}
	return true;
}

const TREE_LIMIT_ERROR = `Invalid limit: must be an integer between 1 and ${MAX_TREE_LIMIT}.`;
const TREE_MAX_DEPTH_ERROR = `Invalid maxDepth: must be an integer between 1 and ${MAX_TREE_DEPTH}.`;
const LIST_REFS_LIMIT_ERROR = `Invalid limit: must be an integer between 1 and ${MAX_LIST_REFS_LIMIT}.`;

/** Input options for `repo.readTree(options)` and `GitClient.readTreeAtPath()`. */
export const TreeLookupSchema = z.object(
	{
		ref: z
			.string({ error: "Invalid ref: must be a non-empty string." })
			.min(1, { error: "Invalid ref: must be a non-empty string." })
			.optional(),
		path: z
			.string({ error: "Invalid path: must be a string." })
			.refine((value) => normalizeTreePath(value) !== null, {
				error: 'Invalid path: must not contain ".." or invalid Unicode.',
			})
			.optional(),
		recursive: z
			.boolean({ error: "Invalid recursive: must be a boolean." })
			.optional(),
		limit: z
			.int({ error: TREE_LIMIT_ERROR })
			.min(1, { error: TREE_LIMIT_ERROR })
			.max(MAX_TREE_LIMIT, { error: TREE_LIMIT_ERROR })
			.optional(),
		maxDepth: z
			.int({ error: TREE_MAX_DEPTH_ERROR })
			.min(1, { error: TREE_MAX_DEPTH_ERROR })
			.max(MAX_TREE_DEPTH, { error: TREE_MAX_DEPTH_ERROR })
			.optional(),
		cursor: z
			.string({ error: "Invalid cursor." })
			.min(1, { error: "Invalid cursor." })
			.max(MAX_TREE_CURSOR_LENGTH, { error: "Invalid cursor." })
			.optional(),
	},
	{ error: "Artifacts readTree options must be an object." }
);

export type TreeLookup = z.infer<typeof TreeLookupSchema>;

/** Input options for `repo.listRefs(options)` and `GitClient.listRefs()`. */
export const ListRefsOptionsSchema = z.object(
	{
		prefix: z
			.string({ error: "Invalid prefix: must be a string." })
			.refine(isValidRefPrefix, {
				error:
					'Invalid prefix: must be a valid git ref prefix starting with "refs/".',
			})
			.optional(),
		limit: z
			.int({ error: LIST_REFS_LIMIT_ERROR })
			.min(1, { error: LIST_REFS_LIMIT_ERROR })
			.max(MAX_LIST_REFS_LIMIT, { error: LIST_REFS_LIMIT_ERROR })
			.optional(),
		cursor: z
			.string({ error: "Invalid cursor." })
			.min(1, { error: "Invalid cursor." })
			.max(MAX_REF_CURSOR_LENGTH, { error: "Invalid cursor." })
			.optional(),
	},
	{ error: "Artifacts listRefs options must be an object." }
);

export type ListRefsOptions = z.infer<typeof ListRefsOptionsSchema>;
