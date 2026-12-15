---
"wrangler": minor
---

Accept the `has` and `not_has` condition operators in `wrangler flagship` rules

`--rule`, `--add-rule`, `--rule-json` and `--add-rule-json` now accept the `has` and `not_has` operators, which check whether an array-valued context attribute does or does not contain a single value. Previously these were rejected even though Flagship supports them.

```sh
wrangler flagship flags update <APP_ID> new-ui --add-rule "serve=on; when=tags has beta AND tags not_has internal"
```

Unlike `in` and `not_in`, which take a list, these operators take one string, number or boolean value. `null`, lists and objects are rejected, and the "unknown operator" errors now list the new operators.
