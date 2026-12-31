---
"@cloudflare/workers-shared": patch
"@cloudflare/pages-shared": patch
---

Insert redirect placeholder values literally and don't match targets that resolve to `.` or `..` segments

`_redirects` placeholder values that contain `$` patterns such as `$&` are now inserted as written. A dynamic rule no longer matches when its relative target has a `.` or `..` path segment (including `%2e` forms), and a same-origin redirect path keeps a single leading slash.
