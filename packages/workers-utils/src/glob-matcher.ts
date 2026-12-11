import globToRegexp from "glob-to-regexp";

/**
 * Compiles glob patterns into reusable inclusion and exclusion expressions.
 *
 * @param globs Glob patterns; prefix a pattern with `!` to exclude matches.
 * @param options Set `endAnchor` to require matches to reach the end of the path.
 * @returns Expressions grouped by inclusion or exclusion.
 */
export function globsToRegExps(
	globs: string[] = [],
	{ endAnchor }: { endAnchor?: boolean } = {}
) {
	const include: RegExp[] = [];
	const exclude: RegExp[] = [];
	// Setting `flags: "g"` removes "^" and "$" from the generated regexp,
	// allowing matches anywhere in the path...
	// (https://github.com/fitzgen/glob-to-regexp/blob/2abf65a834259c6504ed3b80e85f893f8cd99127/index.js#L123-L127)
	const opts: globToRegexp.Options = { globstar: true, flags: "g" };
	// When `endAnchor` is true, we re-add the trailing "$" that was stripped.
	// Without it, a pattern like `**/*.wasm` incorrectly matches `foo.wasm.js`
	// since the regex matches `foo.wasm` anywhere inside the string. The leading
	// "^" is kept absent by default so the pattern can match anywhere within an
	// absolute path (e.g. `foo.txt` still matches `/abs/path/to/foo.txt`). It's
	// only added back where that can't change what matches (see `compile`).
	const suffix = endAnchor ? "$" : "";
	// ...however, we don't actually want to include the "g" flag, since it will
	// change `lastIndex` as paths are matched, and we want to reuse `RegExp`s.
	// So, reconstruct each `RegExp` without any flags.
	const compile = (glob: string) => {
		// A glob starting with `**/*` (e.g. `**/*.wasm`) already matches any
		// prefix, as the globstar consumes whole directories and the `*` the start
		// of the file name. So anchoring it at the start doesn't change what it
		// matches. It does stop the engine retrying the match from every position
		// in the path, which backtracks through the globstar and costs time
		// quadratic in the path's length whenever the path doesn't match.
		// Globs whose first segment starts with a literal (e.g. `**/foo.txt`) are
		// left unanchored, as they also match in the middle of a segment.
		const prefix = /^\*\*\/\*(?!\*)/.test(glob) ? "^" : "";
		return new RegExp(prefix + globToRegexp(glob, opts).source + suffix);
	};
	for (const glob of globs) {
		if (glob.startsWith("!")) {
			exclude.push(compile(glob.slice(1)));
		} else {
			include.push(compile(glob));
		}
	}
	return { include, exclude };
}
