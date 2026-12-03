---
"miniflare": minor
---

Support `clip()` and `generateToken()` options in the local Stream binding

The local Stream binding now supports `env.STREAM.clip()`, the options accepted by `video(id).generateToken()`, and BCP 47 language validation in `video(id).captions.get()`. Validation follows the production Stream binding, so invalid time ranges, language tags, and token options throw the same errors locally.

Local mode cannot trim video, so a clip serves a copy of its source's full file. Generated captions return a placeholder WebVTT file. Signed tokens have the same header and claims as production tokens, but are not cryptographically signed.
