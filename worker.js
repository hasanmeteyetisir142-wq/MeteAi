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
    const imageResponse = (base64) => {
      const binary = atob(base64);
      const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
      return new Response(bytes, {
        status: 200,
        headers: { ...cors, "Content-Type": "image/jpeg", "Cache-Control": "no-store" }
      });
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return json({ name: "MeteAI API", status: "online", image_generation: Boolean(env.AI), image_editing: Boolean(env.AI) });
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
        const result = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", { prompt, steps: 8 });
        if (!result?.image) return json({ error: "Görsel modeli boş yanıt döndürdü." }, 502);
        return imageResponse(result.image);
      } catch (error) {
        return json({ error: error?.message || "Görsel üretimi başarısız." }, 502);
      }
    }

    // Düzenleme: tarayıcıdan gelen önceki resmi referans alır ve aynı görsel üzerinde değişiklik yapar.
    if (url.pathname === "/v1/images/edits") {
      if (!env.AI) return json({ error: "Cloudflare Workers AI binding (AI) ayarlanmamış." }, 503);
      try {
        const body = await request.json();
        const prompt = String(body.prompt || "").trim();
        const imageBase64 = String(body.image || "").replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "");
        const mimeType = String(body.mimeType || "image/jpeg").toLowerCase();
        if (!prompt) return json({ error: "Düzenleme açıklaması gerekli." }, 400);
        if (!imageBase64) return json({ error: "Düzenlenecek önceki görsel gönderilmedi." }, 400);
        if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
          return json({ error: "Desteklenmeyen görsel biçimi. JPEG, PNG veya WebP kullan." }, 415);
        }
        if (imageBase64.length > 1_500_000) return json({ error: "Görsel çok büyük. Daha küçük bir görsel dene." }, 413);
        const binary = atob(imageBase64);
        const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
        const form = new FormData();
        form.append("prompt", prompt);
        form.append("input_image_0", new Blob([bytes], { type: mimeType }), "previous-image.jpg");
        form.append("width", "1024");
        form.append("height", "1024");
        const serialized = new Response(form);
        const result = await env.AI.run("@cf/black-forest-labs/flux-2-klein-4b", {
          multipart: {
            body: serialized.body,
            contentType: serialized.headers.get("content-type")
          }
        });
        if (!result?.image) return json({ error: "Görsel düzenleme modeli boş yanıt döndürdü." }, 502);
        return imageResponse(result.image);
      } catch (error) {
        return json({ error: error?.message || "Görsel düzenleme başarısız." }, 502);
      }
    }

    if (url.pathname === "/v1/chat/completions") {
      try {
        const body = await request.json();
        if (!env.GROQ_API_KEY) return json({ error: "GROQ_API_KEY Worker secret ayarlanmamış." }, 503);
        // Günlük model kotası dolarsa aynı Groq hesabındaki ayrı model kotasına geç.
        const requestedModel = body.model || "openai/gpt-oss-20b";
        const models = [...new Set([
          requestedModel,
          "openai/gpt-oss-120b",
          "qwen/qwen3.8-27b"
        ])];
        let upstream = null;
        let lastRateLimit = null;
        for (const model of models) {
          upstream = await fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: {
              "Authorization": "Bearer " + env.GROQ_API_KEY,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              model,
              messages: body.messages || [],
              temperature: body.temperature ?? 0.7,
              max_completion_tokens: body.max_completion_tokens || 1200
            })
          });
          if (upstream.status !== 429) break;
          lastRateLimit = upstream;
        }
        if (upstream?.status === 429) {
          const errorText = await upstream.text();
          return new Response(errorText || JSON.stringify({ error: "Groq modellerinin günlük istek sınırı doldu." }), {
            status: 429,
            headers: {
              ...cors,
              "Content-Type": "application/json; charset=utf-8",
              ...(upstream.headers.get("retry-after") ? { "Retry-After": upstream.headers.get("retry-after") } : {})
            }
          });
        }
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
