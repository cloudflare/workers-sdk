---
"wrangler": minor
"@cloudflare/containers-shared": minor
---

Open a shell in a Container with `wrangler containers ssh` without SSH keys or OpenSSH

For Containers that use the `durable_object` scheduling policy, `wrangler containers ssh <ID>` now connects over the Containers shell connection. It no longer needs `authorized_keys` in the Container configuration or a local OpenSSH install. Pass a command after `--` to run it. Wrangler allocates a terminal when stdin and stdout are terminals. Pass `--no-tty` to turn it off:

`wrangler containers ssh <ID> -- ls /`

Wrangler runs the command directly, not through a remote shell. To use shell syntax, run `sh -c`:

`wrangler containers ssh <ID> -- sh -c 'ls / | head'`

Pass `--legacy-openssh` to use the previous connection with OpenSSH and the Container's authorized keys. `--legacy-openssh` is deprecated and will be removed in a future release. The hidden OpenSSH options also select this connection. Wrangler now exits with the remote command's exit code on this connection too.

Wrangler still connects with OpenSSH to Containers that cannot use the shell connection yet: Containers that use the `default` scheduling policy, Containers in a jurisdiction, and Containers that started before the shell connection was available.

OpenSSH `ProxyCommand` setups keep working for port forwarding, SFTP and IDE tools such as VS Code Remote-SSH. With `--stdio`, or when stdin and stdout are both redirected and no command is given, Wrangler proxies SSH traffic to the Container as before. A command after `--` now runs in the Container, even when both streams are redirected. A `ProxyCommand` that passes arguments after `--` must add `--stdio`.
