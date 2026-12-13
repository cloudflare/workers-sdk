import type { types } from "recast";

type ObjectExpression = types.namedTypes.ObjectExpression;

function getProperty(options: ObjectExpression | undefined, name: string) {
	const match = options?.properties.findLast(
		(property) =>
			property.type === "ObjectProperty" &&
			((property.key.type === "Identifier" &&
				!property.computed &&
				property.key.name === name) ||
				(property.key.type === "StringLiteral" && property.key.value === name))
	);
	return match?.type === "ObjectProperty" ? match.value : undefined;
}

/** Detects a literal static build using the Analog 3 Nitro plugin's option precedence. */
export function isAnalogStaticSite(
	platformOptions: ObjectExpression | undefined,
	nitroOptions: ObjectExpression | undefined
): boolean {
	const nestedAnalog = getProperty(nitroOptions, "analog");
	const staticOption =
		getProperty(
			nestedAnalog?.type === "ObjectExpression" ? nestedAnalog : undefined,
			"static"
		) ??
		getProperty(nitroOptions, "static") ??
		getProperty(platformOptions, "static");
	return staticOption?.type === "BooleanLiteral" && staticOption.value;
}
