---
"wrangler": minor
---

Add `--jurisdiction` and `--token` to `wrangler basin catalog enable`

You can now enable Basin Catalog on a bucket in a jurisdiction, such as FedRAMP Moderate. A jurisdiction requires an API token with access to the bucket, which the catalog stores for maintenance jobs:

`wrangler basin catalog enable my-bucket --jurisdiction fedramp --token <API_TOKEN>`

`wrangler basin catalog enable` and `wrangler basin catalog get` now print the catalog URI returned by the API, so catalogs outside the default jurisdiction show their own hostname. `get` also shows the catalog's jurisdiction.
