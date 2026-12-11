---
"miniflare": minor
---

Record local Browser Run sessions with `recording: true`

You can now record local Browser Run sessions by launching the browser with recording enabled:

```js
const browser = await puppeteer.launch(env.BROWSER, { recording: true });
```

Recordings are saved in your project's local state directory. You can fetch them through the Local Explorer HTTP API at `/cdn-cgi/local/explorer/api/browser-rendering/recording/{session_id}`.
