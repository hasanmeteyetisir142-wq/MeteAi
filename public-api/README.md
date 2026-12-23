# MeteAI Public API

This is a separate, restricted Cloudflare Worker. It does not modify or expose the private MeteAI worker.

## Public endpoint
- `POST /v1/chat/completions`
- Header: `Authorization: Bearer mta_live_...`
- JSON body: `{ "model": "meteai", "messages": [{ "role": "user", "content": "Merhaba" }] }`

Only text chat is enabled. Image generation/editing, search, test mode, admin controls, and arbitrary model selection are not exposed. Requests are limited to 20 messages, 6,000 characters per message, 16 KB body size, and 10 requests per minute per API key.

## Cloudflare setup
1. Create a KV namespace named `METEAI_PUBLIC_KEYS`.
2. The rate-limit binding is configured in `wrangler.public-api.jsonc` with a unique account-level numeric namespace ID; you do not need to create a separate dashboard resource for it.
3. The KV namespace ID is already filled in `wrangler.public-api.jsonc`.
4. Set secrets on this Worker:
   - `GROQ_API_KEY`: a dedicated Groq key (do not reuse or publish it).
   - `PUBLIC_API_ADMIN_SECRET`: a long random admin secret.
5. Deploy this Worker separately using:
   `npx wrangler deploy --config wrangler.public-api.jsonc`

## Create and revoke keys
Create (admin secret stays server-side):
`POST /admin/keys` with `Authorization: Bearer ADMIN_SECRET` and JSON `{"label":"Developer name"}`.
The API key is returned once. Store it securely.

Revoke:
`POST /admin/keys/revoke` with the same admin header and JSON `{"key":"mta_live_..." }`.

Never put the admin secret or Groq key in browser code. KV stores only SHA-256 hashes of API keys.
