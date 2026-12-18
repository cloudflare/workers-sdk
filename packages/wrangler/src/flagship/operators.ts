export const OPERATORS = [
	"equals",
	"not_equals",
	"greater_than",
	"less_than",
	"greater_than_or_equals",
	"less_than_or_equals",
	"contains",
	"starts_with",
	"ends_with",
	"in",
	"not_in",
	"has",
	"not_has",
] as const;

export type Operator = (typeof OPERATORS)[number];
