---
"wrangler": minor
---

Stop `wrangler flagship flags rollout` and `wrangler flagship flags split` from deleting a flag's other rules

These are open beta commands. Previously, both commands replaced the flag's entire `rules` array. `rollout --percentage 0` sent an empty list, and `--force` skipped the only warning, so targeting rules were silently deleted. These commands now only change the percentage rules they own and never modify, remove, or re-prioritise rules that have conditions.

- `flags rollout` updates the flag's single percentage rule in place (keeping its priority, and its bucketing attribute unless `--by` is passed). Because the existing rule keeps its priority, it still runs before any targeting rules that have a higher priority number. If there is no percentage rule, it appends one after all existing rules. `--percentage 0` removes only the percentage rule, and leaves the flag unchanged if there is none. Because an existing rule's bucketing attribute is now kept when `--by` is omitted, pass `--by targetingKey` to reset it to the default targeting key.
- `flags split` replaces all existing percentage rules with the new split, placed after all kept targeting rules. Targeting rules that used to sit after the old percentage rules therefore now take precedence over the split. This is unavoidable because the split's final rule matches 100% of traffic and must come last.
- Both commands now fail with an explanatory error if they would need to add percentage rules after an unconditional rule with no rollout, which would make the new rules unreachable. `rollout` also fails if the existing rollout sits behind such a rule (use `--percentage 0` to remove it), if the flag has multiple percentage rules, or if updating to 100% would shadow later rules.
- The confirmation prompt is gone, so `--json` no longer requires `--force`. The `--force` and `-y` options have been removed from both commands, since these commands are in open beta.
