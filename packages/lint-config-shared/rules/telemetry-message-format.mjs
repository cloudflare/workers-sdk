/**
 * Telemetry labels are grouped by exact string, so they stay lower-case and
 * never change with user-facing copy. Dynamic values are left alone: the rule
 * only sees what is written inline.
 */
const UPPER_CASE = /[A-Z]/;

/** An area, a sub-area and a failure need at least a word each. */
const MINIMUM_WORDS = 3;

/** Stands in for an interpolated value, which counts as one word. */
const PLACEHOLDER = "{}";

/**
 * @param {import("estree").Node} node
 * @returns {string | undefined} The static text of a string or template literal.
 */
function getStaticText(node) {
	if (node.type === "Literal" && typeof node.value === "string") {
		return node.value;
	}
	if (node.type === "TemplateLiteral") {
		return node.quasis
			.map((quasi) => quasi.value.cooked ?? "")
			.join(PLACEHOLDER);
	}
	return undefined;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
	meta: {
		type: "problem",
		docs: {
			description:
				"Require `telemetryMessage` labels to be lower-case phrases: `<area> <sub-area> <failure>`",
		},
		messages: {
			upperCase:
				'`telemetryMessage` labels are lower-case phrases of the form `<area> <sub-area> <failure>`, for example "kv namespace binding not found in config". Found "{{ label }}".',
			tooShort:
				'`telemetryMessage` labels name an area, a sub-area and a failure, for example "kv namespace binding not found in config". Found "{{ label }}".',
		},
		schema: [
			{
				type: "object",
				properties: {
					// Labels that predate the rule and cannot be renamed, matched
					// exactly. An interpolated value is written as `{}`.
					allow: { type: "array", items: { type: "string" } },
				},
				additionalProperties: false,
			},
		],
	},
	create(context) {
		const allowed = new Set(context.options[0]?.allow ?? []);
		return {
			Property(node) {
				const name =
					node.key.type === "Identifier" ? node.key.name : node.key.value;
				if (node.computed || name !== "telemetryMessage") {
					return;
				}
				const label = getStaticText(node.value);
				if (label === undefined || allowed.has(label)) {
					return;
				}
				const isTooShort =
					label.split(/\s+/).filter(Boolean).length < MINIMUM_WORDS;
				if (isTooShort || UPPER_CASE.test(label)) {
					context.report({
						node: node.value,
						messageId: isTooShort ? "tooShort" : "upperCase",
						data: { label },
					});
				}
			},
		};
	},
};
