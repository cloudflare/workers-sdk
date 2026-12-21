---
"@cloudflare/containers-shared": patch
---

Honor `DOCKER_DEFAULT_PLATFORM` when preparing application container images for local development

Set `DOCKER_DEFAULT_PLATFORM=linux/arm64` to build Dockerfiles and pull prebuilt images for an Arm64 local runtime. The default remains `linux/amd64` when the variable is unset or empty.
