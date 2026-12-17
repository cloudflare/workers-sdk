import { z } from "miniflare:zod";

export const DEFAULT_TREE_LIMIT = 1000;
export const MAX_TREE_LIMIT = 1000;
export const MAX_TREE_DEPTH = 64;
export const MAX_TREE_CURSOR_LENGTH = 8192;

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

const TREE_LIMIT_ERROR = `Invalid limit: must be an integer between 1 and ${MAX_TREE_LIMIT}.`;
const TREE_MAX_DEPTH_ERROR = `Invalid maxDepth: must be an integer between 1 and ${MAX_TREE_DEPTH}.`;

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
