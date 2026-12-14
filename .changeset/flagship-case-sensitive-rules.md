---
"wrangler": minor
---

Accept, preserve and display `case_sensitive` on Flagship rules in `wrangler flagship`

Flagship rules can carry an optional `case_sensitive` boolean. Wrangler now accepts it in rules passed with `--rule-json` or `--add-rule-json`, preserves it, and shows it when it is `false`:

```sh
wrangler flagship flags update <APP_ID> my-flag --add-rule-json '{"serve_variation":"on","case_sensitive":false,"conditions":[{"attribute":"plan","operator":"equals","value":"Pro"}]}'
```

An existing `case_sensitive` value on a rule is preserved when you change a flag with commands such as `rules update`, `rollout` and `split`. Rules with `case_sensitive: false` are marked as case-insensitive in `flags get` and `flags rules list` output, and the field appears in `--json` output.
