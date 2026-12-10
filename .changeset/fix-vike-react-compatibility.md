---
"create-cloudflare": patch
---

Fix Vike React project creation and preview by pinning a compatible `vike-react` version for starters using Vike 0.4.

Newer `vike-react` releases require Vike 0.5, while the upstream generator still scaffolds Vike 0.4 projects. Apply the pin before installing dependencies in both normal and experimental scaffolding so npm installs and preview builds succeed.
