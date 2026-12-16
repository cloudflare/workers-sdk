---
"wrangler": minor
"@cloudflare/workers-utils": minor
"@cloudflare/deploy-helpers": patch
"@cloudflare/autoconfig": patch
"@cloudflare/codemods": patch
"@cloudflare/vitest-plugin": patch
---

Accept event trigger types that Wrangler does not list, and leave their validation to the API

Wrangler no longer rejects `triggers.events` entries whose `type` it does not list. It checks only their shape (a non-empty `type`, a `filter` of string, number or boolean values, and Workflow targets this Worker defines) and sends them to the API unchanged, which accepts or rejects them. Artifacts event types are still validated strictly, and a mistyped type in the `cf.artifacts.` namespace is still rejected before deploy. If the API rejects an event trigger, the deploy reports its message and that the event triggers were not updated.

```jsonc
{
	"triggers": {
		"events": [
			{
				"type": "example.widget.created",
				"filter": { "widget_id": "w-1" },
				"targets": [{ "type": "workflow", "workflow_name": "on-widget" }],
			},
		],
	},
}
```

Local development only simulates Artifacts events, so `wrangler dev` leaves other event types out and notes once that they are not simulated locally. `cf migrate` reports a subscription to such a type as a blocking follow-up instead of migrating it.
