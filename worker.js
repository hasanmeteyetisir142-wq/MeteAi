export default {
  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization"
    };
    const json = (data, status = 200) => new Response(JSON.stringify(data), {
      status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" }
    });
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return json({ name: "MeteAI API", status: "online", image_generation: Boolean(env.AI) });
    }
    const auth = request.headers.get("Authorization") || "";
    if (!env.METEAI_API_KEY || auth !== "Bearer " + env.METEAI_API_KEY) {
      return json({ error: "Yetkisiz. API anahtarını kontrol et." }, 401);
    }
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

    if (url.pathname === "/v1/images/generations") {
      if (!env.AI) return json({ error: "Cloudflare Workers AI binding (AI) ayarlanmamış." }, 503);
      try {
        const body = await request.json();
        const prompt = String(body.prompt || "").trim();
        if (!prompt) return json({ error: "Görsel açıklaması gerekli." }, 400);
        const result = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", { prompt });
        if (!result?.image) return json({ error: "Görsel modeli boş yanıt döndürdü." }, 502);
        const binary = atob(result.image);
        const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
        return new Response(bytes, {
          status: 200,
          headers: { ...cors, "Content-Type": "image/jpeg", "Cache-Control": "no-store" }
        });
      } catch (error) {
        return json({ error: error?.message || "Görsel üretimi başarısız." }, 502);
      }
    }

    if (url.pathname === "/v1/chat/completions") {
      try {
        const body = await request.json();
        const upstream = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Authorization": "Bearer " + env.GROQ_API_KEY,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: body.model || "openai/gpt-oss-20b",
            messages: body.messages || [],
            temperature: body.temperature ?? 0.7,
            max_completion_tokens: body.max_completion_tokens || 1200
          })
        });
        return new Response(upstream.body, {
          status: upstream.status,
          headers: { ...cors, "Content-Type": "application/json; charset=utf-8" }
        });
      } catch (error) {
        return json({ error: error?.message || "Sohbet isteği başarısız." }, 502);
      }
    }
    return json({ error: "Endpoint bulunamadı." }, 404);
  }
};