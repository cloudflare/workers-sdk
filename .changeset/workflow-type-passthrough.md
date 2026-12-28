---
"wrangler": minor
"@cloudflare/workers-utils": minor
"@cloudflare/deploy-helpers": minor
"@cloudflare/autoconfig": patch
"@cloudflare/codemods": patch
"@cloudflare/vitest-plugin": patch
---

Add an optional `type` to Workflows in the Wrangler configuration, validated by the API

A `workflows` entry can set `type`, a non-empty string. Wrangler does not check its value: it sends it to the Workflows API when deploying the Workflow, and the API accepts or refuses it. When `type` is omitted, it is not sent and the Workflow keeps its type. If the API refuses the type, the deploy reports its message under the Workflow's name.

```jsonc
{
	"workflows": [
		{
			"binding": "MY_WORKFLOW",
			"name": "my-workflow",
			"class_name": "MyWorkflow",
			"type": "example",
		},
	],
}
```

Like the Workflow's other settings, `type` can only be set by the Worker that defines the Workflow. Preview deployments cannot apply it, so it is refused in `previews.workflows`. Deploys to a dispatch namespace do not deploy Workflows, so `wrangler deploy --dispatch-namespace` refuses it as well. `wrangler versions upload` does not deploy Workflows either: it warns that `type` is not applied until `wrangler triggers deploy` runs, and refuses `type` on a binding to another Worker's Workflow. It has no effect in local development. `cf migrate` reports it as a blocking follow-up, because the new configuration format cannot express it yet.
