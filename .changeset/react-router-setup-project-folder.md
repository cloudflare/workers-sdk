---
"@cloudflare/autoconfig": patch
---

Set up React Router projects in their own folder

When the project isn't the current directory, React Router's setup now writes `workers/app.ts` and `app/entry.server.tsx`, and installs `isbot`, in the project's folder instead of the current directory.
