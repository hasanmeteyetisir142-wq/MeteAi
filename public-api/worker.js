const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Content-Type": "application/json; charset=utf-8"
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: cors });
const enc = new TextEncoder();

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(value));
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function randomKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return "mta_live_" + btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);

    if (request.method !== "POST") return json({ error: { message: "Method not allowed" } }, 405);

    // Admin-only key issuance. The plaintext key is returned once and never stored.
    if (url.pathname === "/admin/keys") {
      const admin = request.headers.get("Authorization") || "";
      if (!env.PUBLIC_API_ADMIN_SECRET || !safeEqual(admin, "Bearer " + env.PUBLIC_API_ADMIN_SECRET)) {
        return json({ error: { message: "Unauthorized" } }, 401);
      }
      if (!env.API_KEYS) return json({ error: { message: "API_KEYS KV binding is missing" } }, 503);
      try {
        const body = await request.json();
        const label = String(body.label || "developer").trim().slice(0, 60);
        const key = randomKey();
        const hash = await sha256(key);
        await env.API_KEYS.put(hash, JSON.stringify({
          label, createdAt: new Date().toISOString(), status: "active"
        }));
        return json({ key, label, warning: "Copy this key now. It cannot be shown again." }, 201);
      } catch {
        return json({ error: { message: "Invalid request" } }, 400);
      }
    }

    if (url.pathname === "/admin/keys/revoke") {
      const admin = request.headers.get("Authorization") || "";
      if (!env.PUBLIC_API_ADMIN_SECRET || !safeEqual(admin, "Bearer " + env.PUBLIC_API_ADMIN_SECRET)) {
        return json({ error: { message: "Unauthorized" } }, 401);
      }
      if (!env.API_KEYS) return json({ error: { message: "API_KEYS KV binding is missing" } }, 503);
      try {
        const body = await request.json();
        const hash = await sha256(String(body.key || ""));
        const record = await env.API_KEYS.get(hash);
        if (!record) return json({ error: { message: "Key not found" } }, 404);
        await env.API_KEYS.delete(hash);
        return json({ revoked: true });
      } catch {
        return json({ error: { message: "Invalid request" } }, 400);
      }
    }

    if (url.pathname !== "/v1/chat/completions") return json({ error: { message: "Endpoint not found" } }, 404);
    if (!env.API_KEYS || !env.PUBLIC_API_LIMITER) return json({ error: { message: "Public API is not configured" } }, 503);
    if (!env.GROQ_API_KEY) return json({ error: { message: "Chat provider is not configured" } }, 503);

    const auth = request.headers.get("Authorization") || "";
    const match = auth.match(/^Bearer (mta_live_[A-Za-z0-9_-]{30,})$/);
    if (!match) return json({ error: { message: "A valid MeteAI API key is required" } }, 401);

    const keyHash = await sha256(match[1]);
    const recordText = await env.API_KEYS.get(keyHash);
    if (!recordText) return json({ error: { message: "Invalid or revoked API key" } }, 401);

    const rate = await env.PUBLIC_API_LIMITER.limit({ key: keyHash });
    if (!rate.success) return json({ error: { message: "Rate limit exceeded. Try again shortly." } }, 429);

    const length = Number(request.headers.get("Content-Length") || 0);
    if (length > 16000) return json({ error: { message: "Request body is too large (16 KB max)" } }, 413);

    try {
      const body = await request.json();
      if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 20) {
        return json({ error: { message: "messages must contain 1–20 items" } }, 400);
      }
      const messages = [];
      for (const item of body.messages) {
        if (!item || !["system", "user", "assistant"].includes(item.role) || typeof item.content !== "string") {
          return json({ error: { message: "Only text messages with system, user, or assistant roles are supported" } }, 400);
        }
        if (item.content.length > 6000) return json({ error: { message: "Each message is limited to 6000 characters" } }, 413);
        messages.push({ role: item.role, content: item.content });
      }
      if (!messages.some(m => m.role === "user")) return json({ error: { message: "At least one user message is required" } }, 400);

      const upstream = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + env.GROQ_API_KEY,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: "openai/gpt-oss-20b",
          messages,
          max_completion_tokens: 800,
          reasoning_effort: "low",
          stream: false
        })
      });
      const text = await upstream.text();
      return new Response(text, {
        status: upstream.status,
        headers: { ...cors, "Content-Type": upstream.headers.get("content-type") || "application/json" }
      });
    } catch {
      return json({ error: { message: "Invalid JSON or upstream request failed" } }, 400);
    }
  }
};
