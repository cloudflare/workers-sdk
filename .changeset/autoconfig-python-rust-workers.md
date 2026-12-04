---
"@cloudflare/autoconfig": patch
"wrangler": patch
---

Explain that Python and Rust Workers can't be set up automatically yet

Automatic setup now recognises a project whose `Cargo.toml` depends on the `worker` crate, or whose `pyproject.toml` depends on `workers-py`, and refuses it with a pointer to Wrangler or pywrangler. Previously, these projects got "Could not detect a directory containing static files", or were set up as a static site when they had an `index.html` folder.
