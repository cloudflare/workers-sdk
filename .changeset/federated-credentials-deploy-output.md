---
"wrangler": minor
"@cloudflare/deploy-helpers": minor
---

Print the trust setup for federated credential bindings after deploy

`wrangler deploy` now prints the federated issuer (`https://oidc.cloudflare.com/accounts/<ACCOUNT_ID>/federated`) and the Worker's subject when the Worker has `federated_credentials` bindings. For each binding, it also prints the values that the provider's trust setup needs: the audience (the provider default unless `audience` is set), the AWS role trust policy conditions, the Google Cloud attribute condition, and the Anthropic or OpenAI federation rule match.
