import { C3_DEFAULTS } from "helpers/cli";
import {
	isRemoteTemplate,
	isThirdPartyRemoteTemplate,
} from "helpers/remoteTemplate";
import { describe, test } from "vitest";
import { createTestArgs, createTestContext } from "../../__tests__/helpers";

function createRemoteContext(template: string | undefined) {
	const ctx = createTestContext("my-project", createTestArgs({ template }));
	return { ...ctx, template: { ...ctx.template, id: "remote-template" } };
}

describe("isThirdPartyRemoteTemplate", () => {
	test("is false for built-in templates", ({ expect }) => {
		const ctx = createTestContext();

		expect(isRemoteTemplate(ctx)).toBe(false);
		expect(isThirdPartyRemoteTemplate(ctx)).toBe(false);
	});

	test.for([
		C3_DEFAULTS.template,
		"cloudflare/workers-sdk/packages/create-cloudflare/templates/hello-world",
		"github:cloudflare/workers-sdk/packages/create-cloudflare/templates/hello-world",
		"https://github.com/cloudflare/workers-sdk/packages/create-cloudflare/templates/hello-world",
		"https://github.com/cloudflare/workers-sdk/tree/main/packages/create-cloudflare/templates/hello-world",
	])("is false for C3's own template %s", (template, { expect }) => {
		const ctx = createRemoteContext(template);

		expect(isRemoteTemplate(ctx)).toBe(true);
		expect(isThirdPartyRemoteTemplate(ctx)).toBe(false);
	});

	test.for([
		"someone/some-template",
		"someone/workers-sdk/packages/create-cloudflare/templates/hello-world",
		`${C3_DEFAULTS.template}#some-branch`,
		"github:someone/workers-sdk/packages/create-cloudflare/templates/hello-world",
		"https://github.com/cloudflare/workers-sdk/tree/some-branch/packages/create-cloudflare/templates/hello-world",
	])("is true for %s", (template, { expect }) => {
		expect(isThirdPartyRemoteTemplate(createRemoteContext(template))).toBe(
			true
		);
	});
});
