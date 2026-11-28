---
"@cloudflare/vite-plugin": patch
---

Handle asset directory symlinks safely in Vite preview

Upgrade Miniflare so preview skips ignored directories, serves directory aliases using their URL paths, and stops following symlinks back to an ancestor instead of failing with too many symbolic links.
