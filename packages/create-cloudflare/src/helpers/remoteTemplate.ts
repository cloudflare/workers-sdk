import type { C3Context } from "types";

/** The template ID that C3 assigns to templates downloaded with `--template`. */
export const REMOTE_TEMPLATE_ID = "remote-template";

/**
 * Checks whether the project is created from a remote template. C3 does not
 * control the contents of these templates, so it must not run their code or
 * apply assumptions that only hold for the built-in templates.
 *
 * @param ctx - The C3 context of the project being created
 * @returns Whether the template was downloaded with `--template`
 */
export function isRemoteTemplate(ctx: C3Context): boolean {
	return ctx.template.id === REMOTE_TEMPLATE_ID;
}
