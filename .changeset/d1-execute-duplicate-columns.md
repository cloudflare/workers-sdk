---
"wrangler": patch
---

Keep columns that share a name in local `wrangler d1 execute` results

Selecting columns that share a name, such as `users.id` and `posts.id` in a JOIN, used to show only one of them, with the last one's value. Local `wrangler d1 execute` now keeps every column: the first keeps its name, and later ones are numbered, as `id` and `id:1`.
