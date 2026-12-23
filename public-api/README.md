# MeteAI Public API

This is a separate, restricted Cloudflare Worker. It does not modify or expose the private MeteAI worker.

## Endpoints

All public endpoints require `Authorization: Bearer mta_live_...`.

### Text chat
`POST /v1/chat/completions`

JSON body:
```json
{
  "messages": [
    { "role": "user", "content": "Merhaba" }
  ],
  "web_search": false
}
```

Set `web_search: true` to search the web for the latest user message and add the returned snippets/links as context before generating the answer.

### Web search
`POST /v1/search`

JSON body:
```json
{ "query": "Türkiye güncel teknoloji haberleri" }
```

Returns up to five web results with title, URL, and snippet.

### File analysis
`POST /v1/files/analyze`

Send `multipart/form-data` with:
- `file`: the uploaded file
- `question` (optional): what MeteAI should do with the file

Supported text formats: TXT, MD, CSV, JSON, HTML, HTM, XML, LOG. Maximum file size is 1 MB; at most 50,000 characters are passed to the model. PDF and DOCX are not supported yet.

## Limits and safety
- 10 requests per minute per API key.
- Chat: 1–20 messages, maximum 6,000 characters per message.
- Search query: maximum 400 characters.
- File upload: maximum 1 MB.
- Only the fixed Groq model `openai/gpt-oss-20b` is used.
- Image generation/editing, voice, arbitrary model selection, and admin controls are not exposed to developers.
- KV stores only SHA-256 hashes of API keys. Never put API keys in browser code; use your site's backend.

## Cloudflare setup
1. KV binding `API_KEYS` is configured in `wrangler.public-api.jsonc`.
2. Set Worker secrets `GROQ_API_KEY` and `PUBLIC_API_ADMIN_SECRET`.
3. Deploy separately:
   `npx wrangler deploy --config wrangler.public-api.jsonc`

## Create and revoke keys
Create: `POST /admin/keys` with the admin secret and JSON `{"label":"Developer name"}`.
Revoke: `POST /admin/keys/revoke` with the admin secret and JSON `{"key":"mta_live_..."}`.
The API key is returned once. Store it securely.
