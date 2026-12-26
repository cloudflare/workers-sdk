---
"miniflare": minor
---

Support `case_sensitive` on conditions in the local Flagship implementation

Flagship conditions can now carry an optional `case_sensitive` boolean. When it is `false`, that condition compares string operands case-insensitively for the `equals`, `not_equals`, `contains`, `starts_with`, `ends_with`, `in`, `not_in`, `has` and `not_has` operators. When it is absent or `true`, the comparison stays case-sensitive. Only string-to-string comparisons ignore case; numbers, booleans and other non-string values compare exactly. Ordering operators and percentage rollout bucketing are not affected.

```json
{
	"priority": 1,
	"conditions": [
		{
			"attribute": "plan",
			"operator": "equals",
			"value": "Pro",
			"case_sensitive": false
		}
	],
	"serve_variation": "on"
}
```

The field is read from each condition, so conditions inside nested `AND` and `OR` groups are independent. `AND` and `OR` groups themselves do not take the field, and a `case_sensitive` set on a rule is ignored. Local flags keep the field when they are created, replaced or read through the Flagship binding or the Local Explorer API, and a non-boolean value is rejected. Editing a flag in the Local Explorer no longer drops it from existing conditions.
