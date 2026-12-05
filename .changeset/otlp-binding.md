---
"@cloudflare/autoconfig": minor
"@cloudflare/codemods": minor
"@cloudflare/config": minor
"@cloudflare/deploy-helpers": minor
"@cloudflare/vite-plugin": minor
"@cloudflare/vitest-plugin": minor
"@cloudflare/workers-utils": minor
"miniflare": minor
"wrangler": minor
---

Add the `otlp` binding

An OTLP binding sends OpenTelemetry traces from a Worker to Workers Observability without an API token or endpoint. Configure it in your Wrangler config:

```jsonc
"otlp": { "binding": "OTLP" }
```

or in `cloudflare.config.ts`:

```ts
export default defineWorker({
	// ...
	env: { OTLP: bindings.otlp() },
});
```

`env.OTLP.ingest(payload, options?)` takes an OTLP traces export request as protobuf bytes, OTLP/JSON text or an OTLP/JSON object, and returns the same empty-body status as OTLP/HTTP `POST /v1/traces`. There is no local simulator, so set `"remote": true` (`dev: { remote: true }` in `cloudflare.config.ts`) to send traces to Workers Observability during local development.
