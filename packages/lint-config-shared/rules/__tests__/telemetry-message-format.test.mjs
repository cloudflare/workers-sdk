import { RuleTester } from "eslint";
import rule from "../telemetry-message-format.mjs";

const ruleTester = new RuleTester({
	languageOptions: { ecmaVersion: 2022, sourceType: "module" },
});

ruleTester.run("telemetry-message-format", rule, {
	valid: [
		{
			code: 'throw new UserError("Not found", { telemetryMessage: "kv namespace binding not found in config" });',
		},
		{
			code: 'throw new UserError("Not found", { "telemetryMessage": "r2 object put file not found" });',
		},
		// The interpolated value is not visible to the rule, only the static text.
		{
			code: "throw new UserError(message, { telemetryMessage: `vpc tls invalid ${flag}` });",
		},
		// Booleans and references are not labels written inline.
		{ code: "throw new UserError(message, { telemetryMessage: true });" },
		{ code: "throw new UserError(message, { telemetryMessage: false });" },
		{ code: "throw new UserError(message, { telemetryMessage: label });" },
		// An interpolated value counts as a word.
		{
			code: "throw new UserError(message, { telemetryMessage: `${base} missing table` });",
		},
		// Labels that predate the rule are allowed by exact match only.
		{
			code: 'throw new UserError(message, { telemetryMessage: "TOML parse error" });',
			options: [{ allow: ["TOML parse error"] }],
		},
		{
			code: "throw new UserError(message, { telemetryMessage: `${encoding} BOM detected` });",
			options: [{ allow: ["{} BOM detected"] }],
		},
		// Other properties may use any casing.
		{ code: 'const options = { message: "KV namespace not found" };' },
	],

	invalid: [
		{
			code: 'throw new UserError(message, { telemetryMessage: "Asset too large" });',
			errors: [{ messageId: "upperCase" }],
		},
		{
			code: 'throw new UserError(message, { "telemetryMessage": "KV namespace missing" });',
			errors: [{ messageId: "upperCase" }],
		},
		{
			code: "throw new UserError(message, { telemetryMessage: `Deploy failed for ${name}` });",
			errors: [{ messageId: "upperCase" }],
		},
		{
			code: 'throw new UserError(message, { telemetryMessage: "TOML parse failure" });',
			options: [{ allow: ["TOML parse error"] }],
			errors: [{ messageId: "upperCase" }],
		},
		{
			code: 'throw new UserError(message, { telemetryMessage: "" });',
			errors: [{ messageId: "tooShort" }],
		},
		{
			code: 'throw new UserError(message, { telemetryMessage: "deploy failed" });',
			errors: [{ messageId: "tooShort" }],
		},
		{
			code: "throw new UserError(message, { telemetryMessage: `kv ${reason}` });",
			errors: [{ messageId: "tooShort" }],
		},
	],
});

console.log("telemetry-message-format: all tests passed");
