/**
 * Telemetry labels are grouped by exact string, so they stay lower-case and
 * never change with user-facing copy. Dynamic values are left alone: the rule
 * only sees what is written inline.
 */
const UPPER_CASE = /[A-Z]/;

/**
 * @param {import("estree").Node} node
 * @returns {string | undefined} The static text of a string or template literal.
 */
function getStaticText(node) {
	if (node.type === "Literal" && typeof node.value === "string") {
		return node.value;
	}
	if (node.type === "TemplateLiteral") {
		return node.quasis.map((quasi) => quasi.value.cooked ?? "").join("");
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
		},
		schema: [],
	},
	create(context) {
		return {
			Property(node) {
				const name =
					node.key.type === "Identifier" ? node.key.name : node.key.value;
				if (node.computed || name !== "telemetryMessage") {
					return;
				}
				const label = getStaticText(node.value);
				if (label !== undefined && UPPER_CASE.test(label)) {
					context.report({
						node: node.value,
						messageId: "upperCase",
						data: { label },
					});
				}
			},
		};
	},
};
