import type { C3Context } from "types";

/** The template ID that C3 assigns to templates downloaded with `--template`. */
export const REMOTE_TEMPLATE_ID = "remote-template";

/**
 * Matches the degit sources of the templates that C3 ships, on the default
 * branch. The "Template from a GitHub repo" prompt offers one of them as its
 * default.
 */
const C3_TEMPLATE_SOURCE_REGEX =
	/^(?:github:)?cloudflare\/workers-sdk\/packages\/create-cloudflare\/templates\/[^#]+(?:#main)?$/i;

const GITHUB_URL_REGEX =
	/^https:\/\/github\.com\/(?<user>[\w-]+)\/(?<repo>[\w.-]+)(?:\/(?<path>.*))?$/;

/** Thrown when a GitHub URL names a branch other than `main`. */
export class UnsupportedTemplateBranchError extends Error {
	constructor() {
		super(
			"Use the format \"github:<owner>/<repo>/sub/directory[#<branch>]\" to clone a specific branch other than 'main'"
		);
	}
}

/**
 * Converts a template source to a source that degit understands. degit does
 * not support `https://github.com/<owner>/<repo>/tree/main/<sub/directory>`
 * URLs, so GitHub URLs are converted to the `github:` shorthand. Other sources
 * are returned unchanged.
 *
 * @param src - The template source passed to `--template`
 * @returns The equivalent degit source
 * @throws {UnsupportedTemplateBranchError} If a GitHub URL names a branch other than `main`
 */
export function toDegitSource(src: string): string {
	const match = src.match(GITHUB_URL_REGEX);
	if (!match?.groups) {
		return src;
	}
	const { user, repo, path } = match.groups;
	const pathSegments = (path ?? "").split("/").filter((s) => s !== "");

	let branch = "";
	if (pathSegments[0] === "tree" && pathSegments.length >= 2) {
		// Subdirectories are only supported for the 'main' branch.
		branch = pathSegments[1];
		if (branch !== "main") {
			throw new UnsupportedTemplateBranchError();
		}
		pathSegments.splice(0, 2);
	}

	return `github:${user}/${repo}${
		pathSegments.length > 0 ? `/${pathSegments.join("/")}` : ""
	}${branch ? `#${branch}` : ""}`;
}

/**
 * Checks whether the project is created from a remote template. Such a
 * template may pin dependency versions that differ from the built-in
 * templates, so checks tied to those versions must not be applied to it.
 *
 * @param ctx - The C3 context of the project being created
 * @returns Whether the template was downloaded with `--template`
 */
export function isRemoteTemplate(ctx: C3Context): boolean {
	return ctx.template.id === REMOTE_TEMPLATE_ID;
}

/**
 * Checks whether the project is created from a remote template that C3 does
 * not maintain. C3 does not control the contents of these templates, so it
 * must not run their code or rewrite their configuration. Templates from the
 * default branch of C3's own templates directory are excluded because they are
 * the same templates that C3 ships.
 *
 * @param ctx - The C3 context of the project being created
 * @returns Whether the template is a remote template outside C3's own templates
 */
export function isThirdPartyRemoteTemplate(ctx: C3Context): boolean {
	if (!isRemoteTemplate(ctx)) {
		return false;
	}
	try {
		return !C3_TEMPLATE_SOURCE_REGEX.test(
			toDegitSource(ctx.args.template ?? "")
		);
	} catch {
		return true;
	}
}
