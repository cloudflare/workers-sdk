# Edge Preview Authenticated Proxy

Run `pnpm exec cf dev` from this package to start the local proxy on port 8787.
The proxy selects routes using the request hostname. To exercise the token
exchange route, send the preview hostname in the `Host` header.

```sh
curl -i -X POST -H 'Host: preview.cloudflarepreviews.com' http://localhost:8787/exchange
```

This request reaches the exchange handler and returns `400` because it has no
`exchange_url`. For raw HTTP preview routes, use a hostname under
`rawhttp.cloudflarepreviews.com`.
