---
"wrangler": patch
---

Stop agent-delegated Pages commands from deploying another Worker's configuration

When `wrangler pages project create` or `wrangler pages deploy` is delegated to a Workers deploy, a Wrangler configuration file that names a different Worker than the project is no longer deployed under the project's name. Previously its `main`, bindings and `routes` were reused, which could reassign that Worker's Custom Domains. `wrangler pages deploy <directory>` now deploys only the requested directory as static assets, to the account the Pages command selected, without editing the configuration file, and `wrangler pages project create` fails with an error suggesting another directory or `--force`.
