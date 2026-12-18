---
"wrangler": patch
---

Show the colours of pretty-printed `console.log` output in `wrangler dev`

Since the previous release, `wrangler dev` escaped every terminal control character in a Worker's logs, including the colour codes that the runtime adds when it pretty-prints an object. These appeared as literal `\u001b[32m` text. Text styles and foreground colours are now left intact, while background colours, reverse video, conceal and all other terminal control characters are still escaped.
