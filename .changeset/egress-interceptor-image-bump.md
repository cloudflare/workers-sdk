---
"@cloudflare/containers-shared": patch
---

Update the default local container egress interceptor image to `cloudflare/proxy-everything:a21df5b`

The previously pinned image (`3cb1195`, built 2026-03) stops answering external connections on newer Linux kernels: the ingress listener replies to the initial SYN with SYN-ACK but never ACKs any subsequent payload, so the client retransmits until the caller times out. workerd reads the egress CA certificate from this sidecar while starting a container, so the sandbox container's create call is never reached and local container startup fails (see cloudflare/containers#231).

The pinned image was missing the `--transparent` flag on its `xt_socket` match rule, which the new image (built 2026-11-18) adds. With the old rule, packets get diverted before reaching the listener's accept queue on kernel 7.0; adding `--transparent` to the old rule (or removing it from the new one) flips the behaviour accordingly. Updating the default image fixes local container development on affected kernels.
