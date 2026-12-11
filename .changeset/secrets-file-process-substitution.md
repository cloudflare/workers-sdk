---
"wrangler": patch
---

Pass `/dev/fd/<n>` paths, such as `--secrets-file <(...)`, through to Wrangler on macOS

Wrangler runs its CLI in a child Node.js process, which on macOS only received standard input, output and error. A `/dev/fd/<n>` path, such as the one Bash process substitution passes, therefore named a closed file descriptor, and reading it failed with `EBADF`. Wrangler now passes on each open file descriptor, from 4 up, named by a `/dev/fd/<n>` argument. Descriptor 3 is Wrangler's own channel to the CLI process, so it still can't be passed on.

This applies when the shell that creates the path starts Wrangler itself, as with a globally installed `wrangler`, `node_modules/.bin/wrangler`, or a `package.json` script that runs `bash -c 'wrangler ... <(...)'`. Launchers that start Wrangler from their own Node.js process, such as `npx` and `pnpm dlx`, close the descriptor on macOS before Wrangler runs, so they still can't pass it on; Wrangler now explains this when it happens.
