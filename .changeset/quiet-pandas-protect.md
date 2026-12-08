---
"wrangler": patch
---

Reject cross-origin browser requests to remote preview

Validate browser request provenance and the local hostname before adding preview or Cloudflare Access credentials to remote requests. This prevents websites from using a running remote preview session to invoke the Worker's endpoints with the developer's credentials.

Remote preview now rejects requests from other origins, including frontend dev servers on another localhost port. Wildcard listeners (`--ip 0.0.0.0`, `--ip ::`, or `--ip '*'`) accept IP addresses. `localhost`, `127.0.0.1`, and `[::1]` are always allowed Host values; other DNS hostnames must match the configured `--ip` hostname. For browser access over a LAN, use HTTPS (`--local-protocol https`): plain HTTP requests to non-loopback hosts must include a matching `Origin` or `Sec-Fetch-Site: same-origin` or `none`. Programmatic `Worker.fetch()` calls continue to support arbitrary origins.

Requests without an `Origin` or accepted Fetch Metadata are also rejected on loopback and HTTPS when they carry browser indicators: a browser User-Agent, Referer, other Fetch Metadata, or HTML or image Accept headers. CLI clients such as curl and Node's `fetch()` remain supported: `Sec-Fetch-Mode: cors` alone is not treated as a browser indicator. Clients that send browser indicators must include a matching `Origin` or accepted Fetch Metadata.
