---
"miniflare": patch
"wrangler": patch
---

Report `waiting` for local Workflow instances that are sleeping or waiting for an event

In local development, `instance.status()` stayed `running` for the whole of a `step.sleep()`, `step.sleepUntil()` or `step.waitForEvent()`, so code and tests that poll for `waiting` never saw it. An instance now reports `waiting` while it has a pending sleep or event and no step is running, and goes back to `running` when it wakes or a step starts. Retry delays between step attempts still report `running`.
