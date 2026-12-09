import { quoteShellArgs } from "@cloudflare/cli-shared-helpers/command";
import type { ProvisioningRecovery } from "@cloudflare/deploy-helpers";

export const provisioningRecovery: ProvisioningRecovery = {
	kv_namespace: {
		inspectCommand: () => "wrangler kv namespace list",
		setting: "id",
		createCommand: "wrangler kv namespace create <new-title>",
	},
	d1: {
		inspectCommand: () => "wrangler d1 list",
		setting: "database_name",
	},
	r2_bucket: {
		inspectCommand: (name, jurisdiction) =>
			quoteShellArgs([
				"wrangler",
				"r2",
				"bucket",
				"info",
				name,
				...(jurisdiction ? ["--jurisdiction", jurisdiction] : []),
			]),
		setting: "bucket_name",
	},
	ai_search_namespace: {
		inspectCommand: (name) =>
			`wrangler ai-search namespace get ${quoteShellArgs([name])}`,
		setting: "namespace",
	},
	agent_memory: {
		inspectCommand: (name) =>
			`wrangler agent-memory namespace get ${quoteShellArgs([name])}`,
		setting: "namespace",
	},
	queue: {
		inspectCommand: (name) => `wrangler queues info ${quoteShellArgs([name])}`,
		setting: "queue",
	},
	dispatch_namespace: {
		inspectCommand: (name) =>
			`wrangler dispatch-namespace get ${quoteShellArgs([name])}`,
		setting: "namespace",
	},
};
