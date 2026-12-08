import { UserError } from "@cloudflare/workers-utils";
import { createCommand } from "../../core/create-command";
import { logger } from "../../logger";
import { toFlagInput } from "../client";
import { renderFlag } from "../render";
import {
	assertNoStaticCatchAll,
	assertVariationsExist,
	isPercentageRule,
	parseWeights,
} from "../shared";
import { flagStoreArgDefinitions, withFlagStore } from "../store";
import type { Rule } from "../client";

export const flagshipFlagsSplitCommand = createCommand({
	metadata: {
		description: "Split traffic across variations by percentage",
		status: "open beta",
		owner: "Product: Flagship",
		examples: [
			{
				command:
					"wrangler flagship flags split <APP_ID> model --by user_id -w stable=95 -w candidate=5",
				description: "Send 5% of traffic to the candidate variation",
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
		weight: {
			type: "string",
			array: true,
			alias: "w",
			description:
				'A variation weight, in the form "variation=weight" (repeatable)',
		},
		by: {
			type: "string",
			description: "Context attribute used for sticky bucketing",
		},
		"default-variation": {
			type: "string",
			alias: "default",
			description: "Fallback variation when bucketing cannot run",
		},
		force: {
			type: "boolean",
			alias: "y",
			default: false,
			deprecated: true,
			description:
				"No longer needed, because splits no longer replace targeting rules",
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
		const flag = await withFlagStore(args, config, appId, async (store) => {
			const current = await store.getFlag(key);
			const weights = parseWeights(args.weight);
			for (const variation of Object.keys(weights)) {
				if (!(variation in current.variations)) {
					throw new UserError(
						`Unknown variation "${variation}". Available variations: ${Object.keys(current.variations).join(", ")}`,
						{ telemetryMessage: "flagship split unknown variation" }
					);
				}
			}
			assertNoStaticCatchAll(current.rules, "split");
			const total = Object.values(weights).reduce(
				(sum, weight) => sum + weight,
				0
			);
			let cumulative = 0;
			const keptRules = current.rules.filter((rule) => !isPercentageRule(rule));
			let priority =
				keptRules.reduce((max, rule) => Math.max(max, rule.priority), 0) + 1;
			const splitRules: Rule[] = [];
			for (const [variation, weight] of Object.entries(weights)) {
				if (weight === 0) {
					continue;
				}
				cumulative += (weight / total) * 100;
				splitRules.push({
					priority: priority++,
					conditions: [],
					serve_variation: variation,
					rollout: {
						percentage: Math.min(100, Number(cumulative.toFixed(2))),
						attribute: args.by,
					},
				});
			}
			const rules = [...keptRules, ...splitRules];
			const defaultVariation =
				args.defaultVariation ?? current.default_variation;
			assertVariationsExist(current.variations, defaultVariation, rules);
			return store.updateFlag(key, {
				...toFlagInput(current),
				default_variation: defaultVariation,
				rules,
			});
		});
		if (args.json) {
			logger.json(flag);
			return;
		}
		logger.log(`✅ Updated split for flag\n`);
		logger.log(renderFlag(flag));
	},
});
