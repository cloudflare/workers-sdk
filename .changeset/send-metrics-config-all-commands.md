---
"wrangler": patch
---

Respect `send_metrics = false` in the Wrangler configuration file for every command

Commands that read their configuration themselves, such as `wrangler dev`, `wrangler types`, `wrangler build` and the `wrangler pages` commands, ignored `send_metrics = false` and still sent telemetry, as did some events sent during a command, such as those from `wrangler pages dev`, `wrangler pages functions build` and automatic project configuration. Wrangler now reads the project's `send_metrics` setting for every command and applies it to all telemetry the command sends.
