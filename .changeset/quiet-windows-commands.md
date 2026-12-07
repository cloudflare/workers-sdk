---
"@cloudflare/cli-shared-helpers": patch
---

Update `cross-spawn` to 7.1.1 to fix command injection vulnerabilities on Windows

Commands launched through `cmd.exe` now always quote the executable. Pass the executable and its arguments separately when using the command helpers.
