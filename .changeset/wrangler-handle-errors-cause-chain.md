---
"wrangler": patch
---

Walk nested error cause chains in `handleError()` for network, TLS certificate, DNS, and timeout diagnostics

- Traverse full `cause` and `AggregateError` chains (with cycle and depth guards) in Wrangler's top-level error classifier so wrapped network failures (such as `ErrorAuthServerUnreachable` and `ErrorEvent`) surface corporate proxy certificate warnings, Cloudflare DNS guidance, and timeout messages consistently.
- Recognize `AbortSignal.timeout()` `TimeoutError` and standard Node TLS CA/chain error codes (`UNABLE_TO_GET_ISSUER_CERT_LOCALLY`, `SELF_SIGNED_CERT_IN_CHAIN`, `CERT_UNTRUSTED`, etc.), and avoid stacking generic `"A fetch request failed"` warnings on top of corporate proxy certificate warnings.
- Preserve outer `UserError` and `ErrorAuthServerUnreachable` details in DNS and timeout error output, avoid hijacking composite `UserError` / `AggregateError` summaries, and avoid blaming Cloudflare DNS when `ENOTFOUND` names a non-Cloudflare proxy host.
