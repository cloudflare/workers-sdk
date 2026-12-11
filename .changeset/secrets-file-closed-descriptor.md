---
"@cloudflare/deploy-helpers": patch
"wrangler": patch
---

Explain a closed `/dev/fd/<n>` secrets file, and suggest piping the secrets into `/dev/stdin`

Package-manager launchers such as `npx` and `pnpm dlx` close the descriptor that Bash process substitution passes, so `npx wrangler deploy --secrets-file <(...)` failed on macOS with `EBADF: bad file descriptor`. Wrangler now says the descriptor was closed before it could read it, and suggests piping the secrets in and passing `/dev/stdin` as the path, for example `... | npx wrangler deploy --secrets-file /dev/stdin`, or using a file.
