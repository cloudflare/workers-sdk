---
"miniflare": minor
---

Support `clip()` and `generateToken()` options in the local Stream binding

The local Stream binding now supports `env.STREAM.clip()`, the options accepted by `video(id).generateToken()`, and BCP 47 language validation in `video(id).captions.get()`, `captions.list(language)`, and `captions.delete()`.
