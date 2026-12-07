---
"@cloudflare/cli-shared-helpers": patch
---

Update `cross-spawn` to 7.1.2 to fix command injection vulnerabilities on Windows while preserving package manager batch launchers

Commands launched through `cmd.exe` now always quote the executable. When using `runCommand`, pass one array with the executable first and each argument in its own element, for example `runCommand(["pnpm", "install"])`.
