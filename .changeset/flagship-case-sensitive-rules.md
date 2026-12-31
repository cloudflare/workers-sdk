---
"wrangler": minor
---

Accept, preserve and display `case_sensitive` on Flagship conditions in `wrangler flagship`

Flagship conditions can carry an optional `case_sensitive` boolean. When it is `false`, that condition compares string operands case-insensitively. Wrangler now accepts the field on conditions in rules passed with `--rule-json` or `--add-rule-json`, preserves it, and shows it when it is `false`:

```sh
wrangler flagship flags update <APP_ID> my-flag --add-rule-json '{"serve_variation":"on","conditions":[{"attribute":"plan","operator":"equals","value":"Pro","case_sensitive":false}]}'
```

The field is set per condition, including conditions inside `AND` and `OR` groups; the groups themselves and the rule do not take it. A condition's `case_sensitive` value is preserved when you change a flag with commands such as `rules update`, `rollout` and `split`, unless you replace the conditions with `--when`. Conditions with `case_sensitive: false` are marked `(case-insensitive)` in `flags get` and `flags rules list` output, and the field appears in `--json` output.
