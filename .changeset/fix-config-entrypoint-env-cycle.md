---
"@cloudflare/config": patch
---

Fix a circular `Env` type when a Worker's entry module reads `env`

`defineConfig()` and `defineWorker()` resolved the type of every export of the `entrypoint` module while checking the config. When an export's type depended on `Env`, which is inferred from that same config, TypeScript reported a circular reference and `Env` lost its bindings. The check now leaves the `entrypoint` module's exports alone, as it did before `1.0.0-rc.6`.
