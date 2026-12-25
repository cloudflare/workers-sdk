---
"@cloudflare/deploy-helpers": patch
---

Ignore API-defaulted `environment: "production"` on remote service bindings when the matching local binding leaves `environment` unset

Cloudflare's API populates `environment: "production"` on service bindings even when the local configuration omits `environment`, causing remote config comparison (for example during strict deploys after a dashboard secret edit) to report `environment__deleted: "production"` as a destructive change. `getRemoteConfigDiff` now ignores `environment: "production"` only when the matching local service binding omits `environment` and keeps the same `service` and `entrypoint`. Explicit environments (local or non-default remote) and changed targets remain destructive.
