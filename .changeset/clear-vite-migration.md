---
"@cloudflare/vite-plugin": patch
---

Fix the `cf migrate` command suggested for Wrangler configuration files

The plugin suggested `npx cf migrate --bundler vite`, which `cf` 1.1.0 rejects.

It now suggests `npx cf migrate --wrangler-config <file>` with the absolute path to the file it found, so the command migrates that file from any directory.
