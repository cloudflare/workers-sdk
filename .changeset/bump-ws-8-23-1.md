---
"@cloudflare/vite-plugin": patch
---

Bump `ws` to 8.23.1 to address GHSA-37g9-w4hg-h9qr

[GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) (high severity) reports a memory-exhaustion DoS in `ws@>=8.0.0 <8.23.0`: a malicious peer can flood the other side with ping frames while not reading, forcing it to buffer the automatic pong replies until the process runs out of memory. The plugin pins `ws` exactly, so this updates it to the patched 8.23.1.
