---
"wrangler": minor
---

Add `--jurisdiction` to `wrangler pipelines streams create`, `wrangler pipelines sinks create`, and `wrangler pipelines setup`

Pipelines can now run in the FedRAMP Moderate jurisdiction. Pass `--jurisdiction fedramp` to create a stream in FedRAMP, or a sink that writes to an R2 bucket in FedRAMP. For example:

`wrangler pipelines sinks create my_sink --type r2 --bucket my-bucket --jurisdiction fedramp`

For `sinks create`, Wrangler sets the sink's jurisdiction and, when it generates R2 credentials, checks that the bucket exists in that jurisdiction and scopes the credentials to it. `wrangler pipelines setup --jurisdiction fedramp` puts both the stream and the bucket in FedRAMP, creating the bucket if it doesn't exist and enabling Basin Catalog on it for catalog sinks, because a pipeline's streams and sinks must share a jurisdiction. Omitting the option behaves as before.
