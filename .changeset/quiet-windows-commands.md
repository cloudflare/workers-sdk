---
"@cloudflare/cli-shared-helpers": patch
---

Update `cross-spawn` to 7.1.1 to fix command injection vulnerabilities on Windows

Commands launched through `cmd.exe` now always quote the executable. When using `runCommand`, pass one array with the executable first and each argument in its own element, for example `runCommand(["pnpm", "install"])`.
