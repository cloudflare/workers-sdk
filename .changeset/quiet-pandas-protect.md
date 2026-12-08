---
"wrangler": patch
---

Reject cross-origin browser requests to remote preview

Validate browser request provenance and the local hostname before adding preview or Cloudflare Access credentials to remote requests. This prevents websites from using a running remote preview session to invoke the Worker's endpoints with the developer's credentials.

Remote preview now rejects requests from other origins, including frontend dev servers on another localhost port. Wildcard listeners (`--ip 0.0.0.0`, `--ip ::`, or `--ip '*'`) accept IP addresses; DNS hostnames must match the configured `--ip` hostname. For browser access over a LAN, use HTTPS (`--local-protocol https`): plain HTTP requests to non-loopback hosts must include a matching `Origin` or same-origin Fetch Metadata. Programmatic `Worker.fetch()` calls continue to support arbitrary origins.
