---
"miniflare": minor
---

Support `case_sensitive` on rules in the local Flagship implementation

Flagship rules can now carry an optional `case_sensitive` boolean. When it is `false`, every condition in the rule, including nested `AND` and `OR` clauses, compares case-insensitively for the `equals`, `not_equals`, `contains`, `starts_with`, `ends_with`, `in`, `not_in`, `has` and `not_has` operators. When it is absent or `true`, comparisons stay case-sensitive. Ordering operators and percentage rollout bucketing are not affected.

```json
{
	"priority": 1,
	"case_sensitive": false,
	"conditions": [{ "attribute": "plan", "operator": "equals", "value": "Pro" }],
	"serve_variation": "on"
}
```

Local flags keep the field when they are created, replaced or read through the Flagship binding or the Local Explorer API, and a non-boolean value is rejected. Editing a flag in the Local Explorer no longer drops it from existing rules.
