---
"miniflare": patch
---

Fix R2 uploads that end early logging `Uncaught (in promise)` errors

When a Worker's R2 `put()` or multipart `uploadPart()` stream ended before all its bytes were sent, such as a `FixedLengthStream` closed short, the local bucket logged `Uncaught (in promise)` errors although the Worker handled the rejected upload. It also kept the bytes it had received on disk, and never finished handling the upload. Now the local bucket discards the incomplete upload, and no longer reports those errors as uncaught. The rejection the Worker sees is unchanged.
