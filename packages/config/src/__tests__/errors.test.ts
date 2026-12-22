import * as util from "node:util";
import { describe, it } from "vitest";
import { ZodError } from "zod";
import { ConfigValidationError } from "../errors";
import type * as z from "zod";

const issues: z.core.$ZodIssue[] = [
	{
		code: "invalid_type",
		expected: "string",
		input: 42,
		path: ["worker", "compatibilityDate"],
		message: "Invalid input: expected string, received number",
	},
	{
		code: "custom",
		input: undefined,
		path: [],
		message: "Something is wrong with the whole config",
	},
];

describe("ConfigValidationError", () => {
	it("formats a heading naming the file, followed by each issue", ({
		expect,
	}) => {
		const error = new ConfigValidationError({
			configPath: "/project/cloudflare.config.ts",
			issues,
		});

		expect(error.message).toMatchInlineSnapshot(`
			"Invalid \`cloudflare.config.ts\`:
			✖ Something is wrong with the whole config
			✖ Invalid input: expected string, received number
			  → at worker.compatibilityDate"
		`);
	});

	it("names only the file's basename in the heading", ({ expect }) => {
		const error = new ConfigValidationError({
			configPath: "/project/configs/staging.config.ts",
			issues,
		});

		expect(error.message.split("\n")[0]).toBe("Invalid `staging.config.ts`:");
	});

	it("exposes the config path and the plain issue list", ({ expect }) => {
		const error = new ConfigValidationError({
			configPath: "/project/cloudflare.config.ts",
			issues,
		});

		expect(error).toBeInstanceOf(ConfigValidationError);
		expect(error).toBeInstanceOf(Error);
		expect(error.name).toBe("ConfigValidationError");
		expect(error.configPath).toBe("/project/cloudflare.config.ts");
		expect(error.issues).toEqual(issues);
		expect(Array.isArray(error.issues)).toBe(true);
		expect(error.issues).not.toBeInstanceOf(ZodError);
	});

	it("shows only its message and stack when logged", ({ expect }) => {
		const error = new ConfigValidationError({
			configPath: "/project/cloudflare.config.ts",
			issues,
		});
		error.stack = `${error.name}: ${error.message}\n    at <stack>`;

		// Vite and Node.js print errors with `util.inspect()`
		expect(util.inspect(error)).toBe(error.stack);
	});
});
