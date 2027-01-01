export type FlagType = "boolean" | "string" | "number" | "json";

export type FlagValue =
	| boolean
	| string
	| number
	| Record<string, unknown>
	| unknown[];

export type Operator =
	| "equals"
	| "not_equals"
	| "greater_than"
	| "less_than"
	| "greater_than_or_equals"
	| "less_than_or_equals"
	| "contains"
	| "starts_with"
	| "ends_with"
	| "in"
	| "not_in"
	| "has"
	| "not_has";

export interface BaseCondition {
	attribute: string;
	operator: Operator;
	value: unknown;
	/**
	 * When `false`, this condition compares string operands case-insensitively.
	 * Absent or `true` is case-sensitive. Logical groups do not carry it.
	 */
	case_sensitive?: boolean;
}

export interface LogicalCondition {
	logical_operator: "AND" | "OR";
	clauses: Condition[];
}

export type Condition = BaseCondition | LogicalCondition;

export interface Rollout {
	percentage: number;
	attribute?: string;
}

export interface Rule {
	priority: number;
	conditions: Condition[];
	serve_variation: string;
	rollout?: Rollout;
}

export type FlagMetadata = Record<string, boolean | string | number>;

export interface FlagInput {
	key: string;
	description?: string | null;
	enabled: boolean;
	public?: boolean;
	default_variation: string;
	variations: Record<string, unknown>;
	rules: Rule[];
	/** `null` or an empty object clears the metadata. */
	metadata?: FlagMetadata | null;
}

export interface Flag extends FlagInput {
	type: FlagType;
	updated_at: string;
	/** Omitted when the flag has no metadata. */
	metadata?: FlagMetadata;
}

export interface FlagChanges {
	description?: string | null;
	enabled?: boolean;
	public?: boolean;
	default_variation?: string;
	variations?: Record<string, unknown>;
	rules?: Rule[];
	/** Omit to keep the current metadata; `null` or an empty object clears it. */
	metadata?: FlagMetadata | null;
}

const FLAG_KEY_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

const MAX_METADATA_ENTRIES = 32;
const MAX_METADATA_KEY_LENGTH = 64;
const MAX_METADATA_BYTES = 2 * 1024;
const RESERVED_METADATA_KEYS = new Set([
	"__proto__",
	"constructor",
	"prototype",
]);

export function flagNotFoundMessage(flagKey: string): string {
	return `Flag '${flagKey}' not found`;
}

export function flagConflictMessage(flagKey: string): string {
	return `Flag '${flagKey}' already exists`;
}

const OPERATORS = new Set<Operator>([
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
]);

const LIST_OPERATORS = new Set<Operator>(["in", "not_in"]);

const MAX_CONDITION_DEPTH = 5;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonValue(value: unknown, seen = new Set<object>()): boolean {
	if (
		value === null ||
		typeof value === "boolean" ||
		typeof value === "string"
	) {
		return true;
	}
	if (typeof value === "number") {
		return Number.isFinite(value);
	}
	if (typeof value !== "object" || seen.has(value)) {
		return false;
	}
	if (
		!Array.isArray(value) &&
		Object.getPrototypeOf(value) !== Object.prototype &&
		Object.getPrototypeOf(value) !== null
	) {
		return false;
	}

	seen.add(value);
	const values = Array.isArray(value) ? value : Object.values(value);
	const valid = values.every((entry) => isJsonValue(entry, seen));
	seen.delete(value);
	return valid;
}

export function getFlagType(variations: Record<string, unknown>): FlagType {
	const [first] = Object.values(variations);
	switch (typeof first) {
		case "boolean":
			return "boolean";
		case "string":
			return "string";
		case "number":
			return "number";
		default:
			return "json";
	}
}

function validateCondition(
	key: string,
	condition: unknown,
	depth: number,
	allowLegacyRules: boolean
): void {
	if (
		typeof condition !== "object" ||
		condition === null ||
		Array.isArray(condition)
	) {
		throw new Error(`Flag '${key}' has a condition that is not an object`);
	}

	if ("logical_operator" in condition) {
		const { logical_operator: operator, clauses } = condition as {
			logical_operator: unknown;
			clauses?: unknown;
		};
		if (operator !== "AND" && operator !== "OR") {
			throw new Error(
				`Flag '${key}' has a condition with an unknown logical operator '${String(operator)}'`
			);
		}
		if (!Array.isArray(clauses)) {
			throw new Error(
				`Flag '${key}' has a '${operator}' condition without a list of clauses`
			);
		}
		if (clauses.length === 0 && !allowLegacyRules) {
			throw new Error(
				`Flag '${key}' has an '${operator}' condition without any clauses`
			);
		}
		if (depth === 0) {
			throw new Error(`Flag '${key}' has conditions nested too deeply`);
		}
		for (const clause of clauses) {
			validateCondition(key, clause, depth - 1, allowLegacyRules);
		}
		return;
	}

	const {
		attribute,
		operator,
		value,
		case_sensitive: caseSensitive,
	} = condition as {
		attribute?: unknown;
		operator?: unknown;
		value?: unknown;
		case_sensitive?: unknown;
	};
	if (typeof attribute !== "string" || attribute === "") {
		throw new Error(
			`Flag '${key}' has a condition without an attribute to match on`
		);
	}
	if (typeof operator !== "string" || !OPERATORS.has(operator as Operator)) {
		throw new Error(
			`Flag '${key}' has a condition with an unknown operator '${String(operator)}'`
		);
	}
	if (LIST_OPERATORS.has(operator as Operator) && !Array.isArray(value)) {
		throw new Error(
			`Flag '${key}' has a '${operator}' condition whose value is not a list`
		);
	}
	if (
		(operator === "has" || operator === "not_has") &&
		value !== null &&
		typeof value === "object"
	) {
		throw new Error(
			`Flag '${key}' '${operator}' condition value must be a scalar`
		);
	}
	if (value === undefined) {
		throw new Error(`Flag '${key}' has a condition without a value`);
	}
	// Evaluation only honours a literal `false`, so flags stored with another
	// value may be kept by unrelated patches.
	if (
		caseSensitive !== undefined &&
		typeof caseSensitive !== "boolean" &&
		!allowLegacyRules
	) {
		throw new Error(`Flag '${key}' condition case_sensitive must be a boolean`);
	}
	if (!isJsonValue(value)) {
		throw new Error(
			`Flag '${key}' has a condition with a value that cannot be stored as JSON`
		);
	}
}

/**
 * Production only accepts rollouts in steps of 0.01%. The tolerance absorbs
 * floating-point error, e.g. `33.33 * 100` is `3332.9999999999995`.
 */
function hasAtMostTwoDecimals(value: number): boolean {
	return Math.abs(value * 100 - Math.round(value * 100)) <= 1e-9;
}

/**
 * Validates a flag before it is written to the local store.
 *
 * @param input The flag to validate.
 * @param allowLegacyRules Accept rules that were stored before the store
 * matched production's stricter validation, so unrelated patches still apply.
 */
export function validateFlagInput(
	input: unknown,
	allowLegacyRules = false
): asserts input is FlagInput {
	if (!isRecord(input)) {
		throw new Error("Flag input must be an object");
	}

	const { key } = input;
	if (typeof key !== "string") {
		throw new Error("Flag key must be a string");
	}
	if (!FLAG_KEY_REGEX.test(key)) {
		throw new Error(
			`Flag key '${key}' must be 1-64 alphanumeric, hyphen or underscore characters`
		);
	}
	if (
		input.description !== undefined &&
		input.description !== null &&
		typeof input.description !== "string"
	) {
		throw new Error(`Flag '${key}' description must be a string or null`);
	}
	if (typeof input.enabled !== "boolean") {
		throw new Error(`Flag '${key}' enabled must be a boolean`);
	}
	if (input.public !== undefined && typeof input.public !== "boolean") {
		throw new Error(`Flag '${key}' public must be a boolean`);
	}
	if (!isRecord(input.variations)) {
		throw new Error(`Flag '${key}' variations must be an object`);
	}
	if (typeof input.default_variation !== "string") {
		throw new Error(`Flag '${key}' default variation must be a string`);
	}
	if (!Array.isArray(input.rules)) {
		throw new Error(`Flag '${key}' rules must be a list`);
	}

	const variationNames = Object.keys(input.variations);
	if (variationNames.length === 0) {
		throw new Error(`Flag '${key}' must define at least one variation`);
	}

	const types = new Set(
		Object.values(input.variations).map((value) =>
			typeof value === "boolean" ||
			typeof value === "string" ||
			typeof value === "number"
				? typeof value
				: "object"
		)
	);
	if (types.size > 1) {
		throw new Error(`Flag '${key}' variations must all share the same type`);
	}
	if (Object.values(input.variations).some((value) => value === null)) {
		throw new Error(`Flag '${key}' variations cannot be null`);
	}
	if (Object.values(input.variations).some((value) => !isJsonValue(value))) {
		throw new Error(
			`Flag '${key}' variations must contain values that can be stored as JSON`
		);
	}

	if (!variationNames.includes(input.default_variation)) {
		throw new Error(
			`Flag '${key}' default variation '${input.default_variation}' is not defined`
		);
	}

	if (input.metadata !== undefined && input.metadata !== null) {
		validateMetadata(key, input.metadata);
	}

	const priorities = new Set<number>();
	for (const rule of input.rules) {
		if (!isRecord(rule)) {
			throw new Error(`Flag '${key}' rules must contain objects`);
		}
		if (!Array.isArray(rule.conditions)) {
			throw new Error(`Flag '${key}' rule conditions must be a list`);
		}
		for (const condition of rule.conditions) {
			validateCondition(key, condition, MAX_CONDITION_DEPTH, allowLegacyRules);
		}
		if (typeof rule.serve_variation !== "string") {
			throw new Error(`Flag '${key}' rule served variation must be a string`);
		}
		if (!variationNames.includes(rule.serve_variation)) {
			throw new Error(
				`Flag '${key}' rule serves undefined variation '${rule.serve_variation}'`
			);
		}
		if (
			typeof rule.priority !== "number" ||
			!Number.isInteger(rule.priority) ||
			rule.priority < 1
		) {
			throw new Error(
				`Flag '${key}' rule priorities must be integers greater than or equal to 1`
			);
		}
		if (priorities.has(rule.priority)) {
			throw new Error(
				`Flag '${key}' has duplicate rule priority ${rule.priority}`
			);
		}
		priorities.add(rule.priority);

		if (rule.rollout !== undefined) {
			if (!isRecord(rule.rollout)) {
				throw new Error(`Flag '${key}' rollout must be an object`);
			}
			const { percentage, attribute } = rule.rollout;
			if (
				typeof percentage !== "number" ||
				!Number.isFinite(percentage) ||
				percentage < 0 ||
				percentage > 100 ||
				(!allowLegacyRules && !hasAtMostTwoDecimals(percentage))
			) {
				throw new Error(
					`Flag '${key}' rollout percentage must be a number between 0 and 100`
				);
			}
			if (attribute !== undefined && typeof attribute !== "string") {
				throw new Error(`Flag '${key}' rollout attribute must be a string`);
			}
		}
	}

	let seenCatchAll = false;
	for (const rule of [...input.rules].sort((a, b) => a.priority - b.priority)) {
		if (
			rule.conditions.length === 0 &&
			(rule.rollout === undefined || rule.rollout.percentage === 100)
		) {
			seenCatchAll = true;
		} else if (seenCatchAll) {
			throw new Error(
				`Flag '${key}' has targeting rules after a rule with no conditions`
			);
		}
	}
}

/** Applies production's limits on flag metadata. */
function validateMetadata(key: string, metadata: unknown): void {
	if (!isRecord(metadata)) {
		throw new Error(`Flag '${key}' metadata must be an object`);
	}
	const entries = Object.entries(metadata);
	if (entries.length > MAX_METADATA_ENTRIES) {
		throw new Error(
			`Flag '${key}' metadata must have ${MAX_METADATA_ENTRIES} or fewer entries`
		);
	}
	for (const [name, value] of entries) {
		if (
			name === "" ||
			name.length > MAX_METADATA_KEY_LENGTH ||
			RESERVED_METADATA_KEYS.has(name)
		) {
			throw new Error(`Flag '${key}' has an invalid metadata key '${name}'`);
		}
		if (
			typeof value !== "boolean" &&
			typeof value !== "string" &&
			(typeof value !== "number" || !Number.isFinite(value))
		) {
			throw new Error(
				`Flag '${key}' metadata '${name}' must be a boolean, string, or number`
			);
		}
	}
	if (
		new TextEncoder().encode(JSON.stringify(metadata)).byteLength >
		MAX_METADATA_BYTES
	) {
		throw new Error(
			`Flag '${key}' metadata exceeds the ${MAX_METADATA_BYTES} byte limit`
		);
	}
}

export function toStoredFlag(input: FlagInput): Flag {
	const { metadata } = input;
	return {
		key: input.key,
		description: input.description ?? null,
		enabled: input.enabled,
		...(input.public !== undefined ? { public: input.public } : {}),
		default_variation: input.default_variation,
		variations: input.variations,
		// Evaluation order is defined by priority, not input array order.
		rules: [...input.rules].sort((a, b) => a.priority - b.priority),
		type: getFlagType(input.variations),
		updated_at: new Date().toISOString(),
		...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
	};
}
