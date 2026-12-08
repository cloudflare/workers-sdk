import type { C3Context } from "types";

/** The template ID that C3 assigns to templates downloaded with `--template`. */
export const REMOTE_TEMPLATE_ID = "remote-template";

/**
 * The repository path of the templates that C3 ships. The "Template from a
 * GitHub repo" prompt offers one of them as its default.
 */
const C3_TEMPLATES_REPOSITORY_PATH =
	"cloudflare/workers-sdk/packages/create-cloudflare/templates/";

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
	const source = ctx.args.template;
	const isC3Template =
		source !== undefined &&
		source.startsWith(C3_TEMPLATES_REPOSITORY_PATH) &&
		!source.includes("#");
	return isRemoteTemplate(ctx) && !isC3Template;
}
