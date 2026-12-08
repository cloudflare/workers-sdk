import { UserError } from "@cloudflare/workers-utils";
import { createCommand } from "../../core/create-command";
import { logger } from "../../logger";
import { toFlagInput } from "../client";
import { renderFlag } from "../render";
import {
	assertNoStaticCatchAll,
	assertVariationsExist,
	isPercentageRule,
	isStaticCatchAllRule,
} from "../shared";
import { flagStoreArgDefinitions, withFlagStore } from "../store";
import type { Rule } from "../client";

export const flagshipFlagsRolloutCommand = createCommand({
	metadata: {
		description:
			"Roll out one variation to a percentage of traffic. Updates the flag's existing rollout rule in place, or adds one after the existing rules",
		status: "open beta",
		owner: "Product: Flagship",
		examples: [
			{
				command:
					"wrangler flagship flags rollout <APP_ID> new-ui --to on --percentage 25 --by user_id",
				description: "Serve the on variation to 25% of traffic",
			},
		],
	},
	behaviour: {
		printBanner: (args) => !args.json,
	},
	args: {
		"app-id": {
			type: "string",
			demandOption: true,
			description: "The ID of the app",
		},
		key: {
			type: "string",
			demandOption: true,
			description: "The key of the flag",
		},
		to: {
			type: "string",
			demandOption: true,
			description: "Variation to roll out",
		},
		percentage: {
			type: "number",
			demandOption: true,
			description:
				"Percentage of traffic to serve the rollout variation (0-100). A new rollout runs after existing targeting rules; 0 removes the rollout",
		},
		by: {
			type: "string",
			description:
				"Context attribute used for sticky bucketing. When updating an existing rollout, omitting this keeps its current attribute; pass targetingKey to reset it",
		},
		"from-variation": {
			type: "string",
			alias: "from",
			description: "Fallback variation for the remaining traffic",
		},
		force: {
			type: "boolean",
			alias: "y",
			default: false,
			deprecated: true,
			description:
				"No longer needed, because rollouts no longer replace targeting rules",
		},
		json: {
			type: "boolean",
			default: false,
			description: "Return output as JSON",
		},
		...flagStoreArgDefinitions,
	},
	positionalArgs: ["app-id", "key"],
	async handler(args, { config }) {
		const { appId, key } = args;
		if (
			!Number.isFinite(args.percentage) ||
			args.percentage < 0 ||
			args.percentage > 100
		) {
			throw new UserError("--percentage must be between 0 and 100.", {
				telemetryMessage: "flagship rollout invalid percentage",
			});
		}
		const result = await withFlagStore(args, config, appId, async (store) => {
			const current = await store.getFlag(key);
			if (!(args.to in current.variations)) {
				throw new UserError(
					`Unknown variation "${args.to}". Available variations: ${Object.keys(current.variations).join(", ")}`,
					{ telemetryMessage: "flagship rollout unknown variation" }
				);
			}
			const clearing = args.percentage === 0;
			const fallback = args.fromVariation ?? current.default_variation;
			if (!clearing && !(fallback in current.variations)) {
				throw new UserError(
					`Unknown fallback variation "${fallback}". Available variations: ${Object.keys(current.variations).join(", ")}`,
					{ telemetryMessage: "flagship rollout unknown fallback variation" }
				);
			}
			if (clearing && !current.rules.some(isPercentageRule)) {
				return { flag: current, updated: false };
			}
			const rules = buildRolloutRules(current.rules, {
				to: args.to,
				percentage: args.percentage,
				by: args.by,
			});
			const defaultVariation = clearing ? current.default_variation : fallback;
			assertVariationsExist(current.variations, defaultVariation, rules);
			const updatedFlag = await store.updateFlag(key, {
				...toFlagInput(current),
				default_variation: defaultVariation,
				rules,
			});
			return { flag: updatedFlag, updated: true };
		});
		const { flag, updated } = result;
		if (args.json) {
			logger.json(flag);
			return;
		}
		if (!updated) {
			logger.log("No percentage rollout rule to remove; flag unchanged.");
			return;
		}
		logger.log(`✅ Updated rollout for flag\n`);
		logger.log(renderFlag(flag));
	},
});

/**
 * Computes the rules for a rollout without touching any targeting rules.
 *
 * An existing percentage rule is updated in place (keeping its priority and,
 * unless `by` is given, its bucketing attribute). Otherwise a new percentage
 * rule is appended after every existing rule. A percentage of 0 removes the
 * percentage rule.
 *
 * @param current The flag's current rules.
 * @param options The variation, percentage and optional bucketing attribute.
 * @returns The new rules for the flag.
 */
function buildRolloutRules(
	current: Rule[],
	options: { to: string; percentage: number; by?: string }
): Rule[] {
	const percentageRules = current.filter(isPercentageRule);
	if (percentageRules.length > 1) {
		throw new UserError(
			`This flag has multiple percentage rules (at priorities ${percentageRules.map((rule) => rule.priority).join(", ")}), likely from \`wrangler flagship flags split\`, so a single rollout is ambiguous. Use \`wrangler flagship flags split\` to replace them, or \`wrangler flagship flags rules update --priority <N>\` to change one.`,
			{ telemetryMessage: "flagship rollout multiple percentage rules" }
		);
	}
	const [existing] = percentageRules;

	if (options.percentage === 0) {
		return current.filter((rule) => rule !== existing);
	}

	if (existing === undefined) {
		assertNoStaticCatchAll(current, "rollout");
		const maxPriority = current.reduce(
			(max, rule) => Math.max(max, rule.priority),
			0
		);
		return [
			...current,
			{
				priority: maxPriority + 1,
				conditions: [],
				serve_variation: options.to,
				rollout: { percentage: options.percentage, attribute: options.by },
			},
		];
	}

	// A 100% percentage rule is itself a catch-all, so it can legitimately sit
	// behind a static catch-all, where it can never be reached.
	const earlierCatchAll = current.find(
		(rule) => isStaticCatchAllRule(rule) && rule.priority < existing.priority
	);
	if (earlierCatchAll !== undefined) {
		throw new UserError(
			`The rule at priority ${earlierCatchAll.priority} already serves "${earlierCatchAll.serve_variation}" to all traffic, so the rollout at priority ${existing.priority} can never be reached. Use \`wrangler flagship flags rules delete\` or \`wrangler flagship flags rules update\` to change that rule, or run this command with \`--percentage 0\` to remove the unreachable rollout.`,
			{ telemetryMessage: "flagship rollout blocked by earlier catch-all rule" }
		);
	}

	const laterRules = current.filter(
		(rule) => rule.priority > existing.priority
	);
	if (options.percentage === 100 && laterRules.length > 0) {
		const shadowed = `Rolling out to 100% would make the rule at priority ${existing.priority} match all traffic, so the rules after it would never be reached.`;
		// Moving the percentage rule after a static catch-all would itself be
		// rejected, so only suggest reordering when there is none.
		const catchAll = laterRules.find(isStaticCatchAllRule);
		const hint =
			catchAll === undefined
				? "Use `wrangler flagship flags rules reorder --order <priorities>` to move the percentage rule last, or `wrangler flagship flags rules update` or `wrangler flagship flags rules delete` to adjust those rules first."
				: `The rule at priority ${catchAll.priority} already serves "${catchAll.serve_variation}" to all remaining traffic. Use \`wrangler flagship flags rules delete\` or \`wrangler flagship flags rules update\` to remove or change that rule first.`;
		throw new UserError(`${shadowed} ${hint}`, {
			telemetryMessage: "flagship rollout full rollout shadows rules",
		});
	}
	return current.map((rule) =>
		rule === existing
			? {
					...rule,
					serve_variation: options.to,
					rollout: {
						...rule.rollout,
						percentage: options.percentage,
						attribute: options.by ?? rule.rollout?.attribute,
					},
				}
			: rule
	);
}
